/**
 * 最近访问与收藏（#95，对标 Zoho 的 Recent Items 与 Favorites）：线索、客户、联系人、商机。
 * - 最近访问：打开详情时记录（同一记录只更新访问时间），每人保留最近 50 条，超出的旧记录删除。
 * - 收藏：在详情中加星，每人最多 200 条；重复收藏不变，取消收藏未收藏时也不报错。
 * - 只能记录、收藏当前能看到的记录；列表只返回当前仍能看到的记录（附名称），看不到的不列出但保留。
 *   记录删除时由数据库触发器一并删除。属于个人使用习惯，不写审计。
 * Recently viewed and favorites (#95, cf. Zoho Recent Items and Favorites) for leads, accounts, contacts and deals.
 * - Recent: recorded when a detail opens (repeat views only refresh the time); the latest 50 per user are kept.
 * - Favorites: starred from the detail, at most 200 per user; repeats change nothing, removing a missing one is fine.
 * - Only visible records can be recorded or starred; lists return only records still visible (with names). A trigger
 *   removes entries with their record. Personal habits, not audited.
 */
import { z } from 'zod';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import { lookupNames, type LookupEntity } from './lookups';

/** 每人保留的最近访问数 / recent views kept per user */
export const MAX_RECENT = 50;
/** 每人最多收藏数 / max favorites per user */
export const MAX_FAVORITES = 200;

const entitySchema = z.enum(['LEAD', 'ACCOUNT', 'CONTACT', 'DEAL']);
/** 一条记录 / a record */
export const quickRecordSchema = z.strictObject({ entity: entitySchema, recordId: z.uuid() });
/** 列表 / list */
export const quickListSchema = z.strictObject({ limit: z.coerce.number().int().min(1).max(MAX_FAVORITES).default(20) });

const mine = (ctx: AuthContext) => ({ organizationId: ctx.organizationId, userId: ctx.userId });

/** 记录须可见，否则 404 / the record must be visible; 404 otherwise */
async function assertVisible(ctx: AuthContext, entity: LookupEntity, recordId: string): Promise<void> {
  if (!(await lookupNames(ctx, entity, [recordId]))[recordId]) throw notFound();
}

/**
 * 附上名称并去掉当前看不到的记录。
 * Attach names and drop records the user can no longer see.
 */
async function withNames<T extends { entity: string; recordId: string }>(ctx: AuthContext, rows: T[]) {
  const names: Record<string, string> = {};
  for (const entity of entitySchema.options) {
    const ids = rows.filter((r) => r.entity === entity).map((r) => r.recordId);
    if (ids.length) for (let i = 0; i < ids.length; i += 100) Object.assign(names, await lookupNames(ctx, entity, ids.slice(i, i + 100)));
  }
  return rows.filter((r) => names[r.recordId]).map((r) => ({ ...r, name: names[r.recordId]! }));
}

/**
 * 记录一次访问；超出 50 条时删除最旧的。
 * Record a view; the oldest beyond 50 are removed.
 */
export async function recordView(ctx: AuthContext, input: z.infer<typeof quickRecordSchema>): Promise<void> {
  await assertVisible(ctx, input.entity, input.recordId);
  const key = { ...mine(ctx), entity: input.entity, recordId: input.recordId };
  await prisma.recentView.upsert({ where: { organizationId_userId_entity_recordId: key }, create: key, update: { viewedAt: new Date() } });
  const stale = await prisma.recentView.findMany({ where: mine(ctx), select: { id: true }, orderBy: [{ viewedAt: 'desc' }, { id: 'asc' }], skip: MAX_RECENT });
  if (stale.length) await prisma.recentView.deleteMany({ where: { id: { in: stale.map((s) => s.id) } } });
}

/**
 * 最近访问（最新在前）。
 * Recently viewed, newest first.
 */
export async function listRecent(ctx: AuthContext, query: z.infer<typeof quickListSchema>) {
  const rows = await prisma.recentView.findMany({ where: mine(ctx), select: { entity: true, recordId: true, viewedAt: true }, orderBy: [{ viewedAt: 'desc' }, { id: 'asc' }], take: MAX_RECENT });
  return { items: (await withNames(ctx, rows)).slice(0, query.limit) };
}

/**
 * 收藏列表（最新收藏在前）。
 * Favorites, newest first.
 */
export async function listFavorites(ctx: AuthContext, query: z.infer<typeof quickListSchema>) {
  const rows = await prisma.favorite.findMany({ where: mine(ctx), select: { entity: true, recordId: true, createdAt: true }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: MAX_FAVORITES });
  return { items: (await withNames(ctx, rows)).slice(0, query.limit), max: MAX_FAVORITES };
}

/**
 * 是否已收藏。
 * Whether the record is a favorite.
 */
export async function favoriteStatus(ctx: AuthContext, input: z.infer<typeof quickRecordSchema>) {
  await assertVisible(ctx, input.entity, input.recordId);
  return { favorite: (await prisma.favorite.count({ where: { ...mine(ctx), entity: input.entity, recordId: input.recordId } })) > 0 };
}

/**
 * 收藏（已收藏时不变）。
 * Star a record (no change when already starred).
 * @throws ApiError 409 超过上限 / over the limit
 */
export async function addFavorite(ctx: AuthContext, input: z.infer<typeof quickRecordSchema>) {
  await assertVisible(ctx, input.entity, input.recordId);
  const key = { ...mine(ctx), entity: input.entity, recordId: input.recordId };
  if (!(await prisma.favorite.count({ where: key }))) {
    if ((await prisma.favorite.count({ where: mine(ctx) })) >= MAX_FAVORITES) throw new ApiError(409, 'CONFLICT', 'Too many favorites', { favorites: ['limit'] });
    await prisma.favorite.createMany({ data: [key], skipDuplicates: true });
  }
  return { favorite: true };
}

/**
 * 取消收藏（未收藏时不变；记录看不到后也可以取消）。
 * Unstar (no change when not starred; allowed even once the record is invisible).
 */
export async function removeFavorite(ctx: AuthContext, input: z.infer<typeof quickRecordSchema>): Promise<void> {
  await prisma.favorite.deleteMany({ where: { ...mine(ctx), entity: input.entity, recordId: input.recordId } });
}
