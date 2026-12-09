/**
 * 关注记录与 @提及（#89，对标 Zoho 的 Follow Records 与 @Mentions）。
 * - 关注：能看到线索、客户或商机的用户可以关注它；他人修改记录或新增备注时收到通知。同一条记录有未读的关注通知时
 *   不再重复通知；通知前按关注者当前的权限重新判断可见性，看不到的不通知。每人最多关注 500 条记录。
 *   关注与取消属于个人设置，不写审计（触发通知的业务写操作本身已审计）。记录删除时由数据库触发器删除关注。
 * - @提及：备注可以提到本组织启用、且能看到所属记录的用户（最多 20 人），被提到的人（作者本人除外）收到通知；
 *   修改备注时只通知新增提到的人。
 * Followed records and mentions (#89, cf. Zoho Follow Records and @Mentions).
 * - Follow: users who can see a lead, account or deal may follow it and are notified when others change it or add a
 *   note. No repeat while an unread follow notification for the record exists; each follower's visibility is checked
 *   with their current access first. At most 500 follows per user. Following is a personal setting and not audited
 *   (the business writes that notify are). A database trigger removes follows with the record.
 * - Mentions: a note may mention active users of the organization who can see its record (up to 20); they are
 *   notified (not the author); editing a note notifies newly mentioned users only.
 */
import { z } from 'zod';
import type { Prisma } from '@/generated/prisma/client';
import { NotificationType } from '@/generated/prisma/enums';
import { contextForUser, type AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import type { SharedEntity } from '../record-access';
import { lookupNames } from './lookups';

/** 每人最多关注的记录数 / max follows per user */
export const MAX_FOLLOWS = 500;
/** 每条备注最多提到的人数 / max mentions per note */
export const MAX_MENTIONS = 20;
/** 每次最多通知的关注者 / max followers notified per change */
const NOTIFY_LIMIT = 50;

const entitySchema = z.enum(['LEAD', 'ACCOUNT', 'DEAL']);
/** 关注、取消与状态 / follow, unfollow and status */
export const followSchema = z.strictObject({ entity: entitySchema, recordId: z.uuid() });
/** 我关注的记录 / my followed records */
export const followListSchema = z.strictObject({ entity: entitySchema.optional() });
/** 备注提到的用户 / users mentioned by a note */
export const mentionsSchema = z.array(z.uuid()).max(MAX_MENTIONS);

/** 对象 → 通知的关联字段 / entity → notification link field */
const NOTIFY_FIELD: Record<SharedEntity, 'leadId' | 'accountId' | 'dealId'> = { LEAD: 'leadId', ACCOUNT: 'accountId', DEAL: 'dealId' };

/**
 * 当前用户可见的记录名称，不可见时 404。
 * The record's name if visible to the user; 404 otherwise.
 */
async function visibleName(ctx: AuthContext, entity: SharedEntity, recordId: string): Promise<string> {
  const name = (await lookupNames(ctx, entity, [recordId]))[recordId];
  if (!name) throw notFound();
  return name;
}

/**
 * 关注状态与关注人数。
 * Whether the user follows the record, and its follower count.
 */
export async function followStatus(ctx: AuthContext, input: z.infer<typeof followSchema>) {
  await visibleName(ctx, input.entity, input.recordId);
  const where = { organizationId: ctx.organizationId, entity: input.entity, recordId: input.recordId };
  const [mine, followers] = await Promise.all([prisma.recordFollow.count({ where: { ...where, userId: ctx.userId } }), prisma.recordFollow.count({ where })]);
  return { following: mine > 0, followers };
}

/**
 * 关注记录（已关注时不变）。
 * Follow a record (no change when already following).
 * @throws ApiError 404 记录不可见 / record not visible；409 超过上限 / over the limit
 */
export async function followRecord(ctx: AuthContext, input: z.infer<typeof followSchema>) {
  await visibleName(ctx, input.entity, input.recordId);
  const key = { organizationId: ctx.organizationId, entity: input.entity, recordId: input.recordId, userId: ctx.userId };
  if (!(await prisma.recordFollow.findFirst({ where: key, select: { id: true } }))) {
    if ((await prisma.recordFollow.count({ where: { organizationId: ctx.organizationId, userId: ctx.userId } })) >= MAX_FOLLOWS) {
      throw new ApiError(409, 'CONFLICT', 'Too many followed records', { follow: ['limit'] });
    }
    // 并发重复关注由唯一约束挡住，视为已关注 / concurrent duplicates hit the unique key and count as following
    await prisma.recordFollow.createMany({ data: [key], skipDuplicates: true });
  }
  return followStatus(ctx, input);
}

/**
 * 取消关注（未关注时不变）；记录看不到后也可以取消。
 * Unfollow (no change when not following); allowed even once the record is no longer visible.
 */
export async function unfollowRecord(ctx: AuthContext, input: z.infer<typeof followSchema>): Promise<void> {
  await prisma.recordFollow.deleteMany({ where: { organizationId: ctx.organizationId, entity: input.entity, recordId: input.recordId, userId: ctx.userId } });
}

/**
 * 我关注的记录（最新关注在前）；当前看不到的记录不列出。
 * My followed records, newest first; records no longer visible are left out.
 */
export async function listFollows(ctx: AuthContext, query: z.infer<typeof followListSchema>) {
  const rows = await prisma.recordFollow.findMany({
    where: { organizationId: ctx.organizationId, userId: ctx.userId, ...(query.entity ? { entity: query.entity } : {}) },
    select: { entity: true, recordId: true, createdAt: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    take: MAX_FOLLOWS,
  });
  const names: Record<string, string> = {};
  for (const entity of ['LEAD', 'ACCOUNT', 'DEAL'] as const) {
    const ids = rows.filter((r) => r.entity === entity).map((r) => r.recordId);
    for (let i = 0; i < ids.length; i += 100) Object.assign(names, await lookupNames(ctx, entity, ids.slice(i, i + 100)));
  }
  return { items: rows.filter((r) => names[r.recordId]).map((r) => ({ entity: r.entity as SharedEntity, recordId: r.recordId, name: names[r.recordId]!, followedAt: r.createdAt })) };
}

/**
 * 通知关注者（在业务事务内调用）：排除操作者本人；每位关注者按其当前权限判断可见性；已有该记录未读的关注通知时跳过。
 * Notify followers (call inside the business transaction): never the actor; each follower's visibility is checked with
 * their current access; skipped while an unread follow notification for the record exists.
 * @param skip 不通知的用户（如已收到提及通知）/ users not to notify (e.g. already notified of a mention)
 */
export async function notifyFollowers(tx: Prisma.TransactionClient, ctx: AuthContext, entity: SharedEntity, recordId: string, title: string, skip: readonly string[] = []): Promise<void> {
  const followers = await tx.recordFollow.findMany({
    where: { organizationId: ctx.organizationId, entity, recordId, userId: { notIn: [ctx.userId, ...skip] } },
    select: { userId: true },
    orderBy: { createdAt: 'asc' },
    take: NOTIFY_LIMIT,
  });
  const field = NOTIFY_FIELD[entity];
  for (const { userId } of followers) {
    const pending = await tx.notification.findFirst({ where: { organizationId: ctx.organizationId, userId, type: NotificationType.FOLLOWED_UPDATE, [field]: recordId, readAt: null }, select: { id: true } });
    if (pending) continue;
    const other = await contextForUser(ctx.organizationId, userId);
    // 按本事务中写入后的数据判断 / judged by the data as written in this transaction
    if (!other || !(await lookupNames(other, entity, [recordId], tx))[recordId]) continue;
    await tx.notification.create({ data: { organizationId: ctx.organizationId, userId, type: NotificationType.FOLLOWED_UPDATE, actorId: ctx.userId, [field]: recordId, title: title.slice(0, 200) } });
  }
}

/**
 * 检查提到的用户：去重；须为本组织启用的用户，且能看到所属记录。错误键为 mentions.序号。
 * Check mentioned users: deduped; each must be an active user of the organization who can see the record. Error keys
 * are mentions.<index>.
 * @throws ApiError 400 user_not_found / no_access
 */
export async function assertMentions(organizationId: string, entity: SharedEntity, recordId: string, ids: readonly string[]): Promise<string[]> {
  const unique = [...new Set(ids.map((id) => id.toLowerCase()))];
  const errors: Record<string, string[]> = {};
  for (const [i, id] of unique.entries()) {
    const other = await contextForUser(organizationId, id);
    if (!other) errors[`mentions.${i}`] = ['user_not_found'];
    else if (!(await lookupNames(other, entity, [recordId]))[recordId]) errors[`mentions.${i}`] = ['no_access'];
  }
  if (Object.keys(errors).length) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid mentions', errors);
  return unique;
}

/**
 * 通知被提到的人（在业务事务内调用），作者本人不通知。
 * Notify mentioned users (call inside the business transaction), never the author.
 */
export async function notifyMentions(tx: Prisma.TransactionClient, ctx: AuthContext, entity: SharedEntity, recordId: string, title: string, userIds: readonly string[]): Promise<void> {
  const field = NOTIFY_FIELD[entity];
  const data = userIds.filter((id) => id !== ctx.userId).map((userId) => ({ organizationId: ctx.organizationId, userId, type: NotificationType.MENTIONED, actorId: ctx.userId, [field]: recordId, title: title.slice(0, 200) }));
  if (data.length) await tx.notification.createMany({ data });
}
