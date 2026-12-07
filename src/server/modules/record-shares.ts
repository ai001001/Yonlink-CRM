/**
 * 单条记录手动共享（#82，对标 Zoho 的 Share Records）：把一条线索、客户或商机共享给本组织的某个用户，只读或读写。
 * - 能编辑该记录的人可以共享、修改权限与取消；被共享人也可以取消自己的共享。
 * - 能看到记录的人可以查看共享名单。
 * - 不能共享给自己、记录负责人或停用的用户；每条记录最多共享给 50 人；同一用户只能有一条共享。
 * - 共享后通知对方；新建、修改、取消都写审计。
 * - 读取范围在每个请求认证时从数据库加载，修改后立即生效。共享只放宽这条记录的访问，统计报表仍按汇报关系；
 *   联系人随客户。记录删除时由数据库触发器删除其共享（从回收站恢复后不恢复共享）。
 * Manual sharing of one record (#82, cf. Zoho Share Records): share a lead, account or deal with one user of the
 * organization, read-only or read/write.
 * - Whoever can edit the record may share it, change the access or remove a share; recipients may remove their own.
 * - Whoever can see the record may list its shares.
 * - Not with oneself, the record owner or inactive users; at most 50 shares per record; one share per user.
 * - The recipient is notified; creating, changing and removing are audited.
 * - Access is loaded from the database on every request, so changes apply at once. Shares widen access to that record
 *   only (aggregate reports still follow reporting lines); contacts follow accounts. A database trigger removes the
 *   shares with the record (restoring from the recycle bin does not restore them).
 */
import { z } from 'zod';
import { Prisma } from '@/generated/prisma/client';
import { NotificationType, SharingAccess } from '@/generated/prisma/enums';
import { audit, by, type AuditEntity } from '../audit';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import { assertCanUpdate, visible } from '../permissions';
import type { SharedEntity } from '../record-access';
import { readableAccounts, readableDeals, territoryReadScope } from './territory-rules';

/** 每条记录最多共享人数 / max shares per record */
export const MAX_SHARES_PER_RECORD = 50;

const entitySchema = z.enum(['LEAD', 'ACCOUNT', 'DEAL']);
/** 共享名单查询 / list query */
export const recordShareListSchema = z.strictObject({ entity: entitySchema, recordId: z.uuid() });
/** 新建共享 / create a share */
export const recordShareCreateSchema = z.strictObject({ entity: entitySchema, recordId: z.uuid(), userId: z.uuid(), access: z.enum(SharingAccess).default(SharingAccess.READ) });
/** 修改权限 / change the access */
export const recordShareUpdateSchema = z.strictObject({ access: z.enum(SharingAccess) });

/** 对象 → 审计与通知中的名称 / entity → audit and notification name */
const NAME: Record<SharedEntity, 'lead' | 'account' | 'deal'> = { LEAD: 'lead', ACCOUNT: 'account', DEAL: 'deal' };
/** 对象 → 通知的关联字段 / entity → notification link field */
const NOTIFY_FIELD: Record<SharedEntity, 'leadId' | 'accountId' | 'dealId'> = { LEAD: 'leadId', ACCOUNT: 'accountId', DEAL: 'dealId' };

const select = {
  id: true,
  entity: true,
  recordId: true,
  access: true,
  createdAt: true,
  updatedAt: true,
  user: { select: { id: true, name: true, email: true, isActive: true } },
  sharedBy: { select: { id: true, name: true } },
} satisfies Prisma.RecordShareSelect;

/**
 * 读取当前用户可见的记录（含区域只读范围），不可见时 404。
 * Load a record visible to the user (territory read scope included); 404 otherwise.
 */
async function requireRecord(ctx: AuthContext, entity: SharedEntity, id: string): Promise<{ id: string; name: string; ownerId: string | null }> {
  const sel = { id: true, name: true, ownerId: true } as const;
  const territories = entity === 'LEAD' ? [] : await territoryReadScope(ctx);
  const record =
    entity === 'LEAD'
      ? await prisma.lead.findFirst({ where: { id, ...visible(ctx, 'LEAD') }, select: sel })
      : entity === 'ACCOUNT'
        ? await prisma.account.findFirst({ where: { AND: [{ id }, readableAccounts(ctx, territories)] }, select: sel })
        : await prisma.deal.findFirst({ where: { AND: [{ id }, readableDeals(ctx, territories)] }, select: sel });
  if (!record) throw notFound();
  return record;
}

/**
 * 记录的共享名单（能看到记录即可查看）。canManage 表示当前用户能否共享或修改。
 * A record's shares (anyone who can see the record); canManage tells whether the user may share or change them.
 */
export async function listRecordShares(ctx: AuthContext, query: z.infer<typeof recordShareListSchema>) {
  const record = await requireRecord(ctx, query.entity, query.recordId);
  const items = await prisma.recordShare.findMany({ where: { organizationId: ctx.organizationId, entity: query.entity, recordId: record.id }, select, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  let canManage = true;
  try {
    assertCanUpdate(ctx, record, query.entity);
  } catch {
    canManage = false;
  }
  return { items, canManage, ownerId: record.ownerId, max: MAX_SHARES_PER_RECORD };
}

/**
 * 共享一条记录给某用户。
 * Share a record with a user.
 * @throws 400 userId self / owner / not_found；409 already_shared / limit_reached；403 不能编辑该记录 / cannot edit the record
 */
export async function createRecordShare(ctx: AuthContext, input: z.infer<typeof recordShareCreateSchema>) {
  const record = await requireRecord(ctx, input.entity, input.recordId);
  assertCanUpdate(ctx, record, input.entity);
  if (input.userId === ctx.userId) throw new ApiError(400, 'VALIDATION_ERROR', 'Cannot share with yourself', { userId: ['self'] });
  if (input.userId === record.ownerId) throw new ApiError(400, 'VALIDATION_ERROR', 'The owner already has access', { userId: ['owner'] });
  const target = await prisma.user.findFirst({ where: { id: input.userId, organizationId: ctx.organizationId, isActive: true }, select: { id: true, name: true } });
  if (!target) throw new ApiError(400, 'VALIDATION_ERROR', 'Unknown user', { userId: ['not_found'] });
  try {
    return await prisma.$transaction(async (tx) => {
      // 同一记录串行判断上限 / the cap is checked under a per-record lock
      await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtextextended(${`record-share:${ctx.organizationId}:${input.entity}:${record.id}`}, 0))`;
      const count = await tx.recordShare.count({ where: { organizationId: ctx.organizationId, entity: input.entity, recordId: record.id } });
      if (count >= MAX_SHARES_PER_RECORD) throw new ApiError(409, 'CONFLICT', 'Too many shares', { userId: ['limit_reached'] });
      const share = await tx.recordShare.create({
        data: { organizationId: ctx.organizationId, entity: input.entity, recordId: record.id, userId: target.id, access: input.access, sharedById: ctx.userId },
        select,
      });
      await audit(tx, { ...by(ctx), action: `${NAME[input.entity]}.share`, entityType: NAME[input.entity] as AuditEntity, entityId: record.id, changes: { userId: target.id, user: target.name, access: input.access } });
      await tx.notification.create({
        data: { organizationId: ctx.organizationId, userId: target.id, type: NotificationType.RECORD_SHARED, actorId: ctx.userId, [NOTIFY_FIELD[input.entity]]: record.id, title: record.name.slice(0, 200) },
      });
      return share;
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ApiError(409, 'CONFLICT', 'Already shared with this user', { userId: ['already_shared'] });
    throw err;
  }
}

/**
 * 读取共享及其记录（记录须对当前用户可见）。
 * Load a share and its record (the record must be visible to the user).
 */
async function requireShare(ctx: AuthContext, id: string) {
  const share = await prisma.recordShare.findFirst({ where: { id, organizationId: ctx.organizationId }, select });
  if (!share) throw notFound();
  const record = await requireRecord(ctx, share.entity as SharedEntity, share.recordId);
  return { share, record, entity: share.entity as SharedEntity };
}

/**
 * 修改共享的权限（只读 ↔ 读写）。
 * Change a share's access (read ↔ read/write).
 */
export async function updateRecordShare(ctx: AuthContext, id: string, input: z.infer<typeof recordShareUpdateSchema>) {
  const { share, record, entity } = await requireShare(ctx, id);
  assertCanUpdate(ctx, record, entity);
  if (share.access === input.access) return share;
  return prisma.$transaction(async (tx) => {
    const updated = await tx.recordShare.update({ where: { id }, data: { access: input.access }, select });
    await audit(tx, { ...by(ctx), action: `${NAME[entity]}.share_update`, entityType: NAME[entity] as AuditEntity, entityId: record.id, changes: { userId: share.user.id, user: share.user.name, access: [share.access, input.access] } });
    return updated;
  });
}

/**
 * 取消共享：能编辑记录的人，或被共享人本人。
 * Remove a share: whoever can edit the record, or the recipient.
 */
export async function deleteRecordShare(ctx: AuthContext, id: string): Promise<void> {
  const { share, record, entity } = await requireShare(ctx, id);
  if (share.user.id !== ctx.userId) assertCanUpdate(ctx, record, entity);
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.recordShare.deleteMany({ where: { id, organizationId: ctx.organizationId } });
    if (count === 0) throw notFound();
    await audit(tx, { ...by(ctx), action: `${NAME[entity]}.unshare`, entityType: NAME[entity] as AuditEntity, entityId: record.id, changes: { userId: share.user.id, user: share.user.name, access: share.access } });
  });
}
