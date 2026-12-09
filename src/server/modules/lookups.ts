/**
 * 查找字段（#85）的记录解析：按当前用户的可见范围（含共享、区域只读范围）把记录 ID 解析为名称；联系人随所属客户。
 * 看不到或已删除的记录不返回名称（不泄露是否存在）。写入查找字段时用同一范围检查所选记录。相关列表（#87）列出哪些可见记录
 * 关联了某条记录。
 * Lookup fields (#85): resolve record ids to names within the user's visibility (sharing and territory scope included;
 * contacts follow their account). Invisible or deleted records return nothing (no existence leak). Writes check the
 * chosen record with the same scope. Related lists (#87) show which visible records link a record.
 */
import { z } from 'zod';
import type { Prisma } from '@/generated/prisma/client';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { notFound } from '../errors';
import { hiddenCustomKeys } from '../field-security';
import { visible } from '../permissions';
import { readableAccounts, readableDeals, territoryReadScope } from './territory-rules';

/** 查找字段可关联的对象 / entities a lookup can link */
export const LOOKUP_ENTITIES = ['LEAD', 'ACCOUNT', 'CONTACT', 'DEAL'] as const;
export type LookupEntity = (typeof LOOKUP_ENTITIES)[number];

/** 名称查询（最多 100 个 ID）/ name query (up to 100 ids) */
export const lookupNamesSchema = z.strictObject({
  entity: z.enum(LOOKUP_ENTITIES),
  ids: z
    .string()
    .transform((v) => [...new Set(v.split(',').filter(Boolean))])
    .pipe(z.array(z.uuid()).min(1).max(100)),
});

/**
 * 可见记录的名称（ID → 名称）；没有身份时（系统写入）只按组织范围。
 * Names of visible records (id → name); without an identity (system writes) only the organization scope applies.
 * @param db 在事务中按写入后的数据判断时传入事务 / pass the transaction to judge by the data as written
 */
export async function lookupNames(ctx: AuthContext | { organizationId: string }, entity: LookupEntity, ids: readonly string[], db: Prisma.TransactionClient | typeof prisma = prisma): Promise<Record<string, string>> {
  if (!ids.length) return {};
  const org = ctx.organizationId;
  const user = 'userId' in ctx ? ctx : null;
  const territories = user && entity !== 'LEAD' ? await territoryReadScope(user) : [];
  const sel = { id: true, name: true } as const;
  const idIn = { id: { in: [...ids] } };
  let rows: { id: string; name: string }[];
  switch (entity) {
    case 'LEAD':
      rows = await db.lead.findMany({ where: { ...idIn, ...(user ? visible(user, 'LEAD') : { organizationId: org }) }, select: sel });
      break;
    case 'ACCOUNT':
      rows = await db.account.findMany({ where: { AND: [idIn, user ? readableAccounts(user, territories) : { organizationId: org }] }, select: sel });
      break;
    case 'CONTACT':
      rows = await db.contact.findMany({ where: { ...idIn, organizationId: org, ...(user ? { account: readableAccounts(user, territories) } : {}) }, select: sel });
      break;
    case 'DEAL':
      rows = await db.deal.findMany({ where: { AND: [idIn, user ? readableDeals(user, territories) : { organizationId: org }] }, select: sel });
      break;
  }
  return Object.fromEntries(rows.map((r) => [r.id, r.name]));
}

/** 相关列表查询 / related list query */
export const lookupRelatedSchema = z.strictObject({ entity: z.enum(LOOKUP_ENTITIES), id: z.uuid() });

/** 每组最多返回的记录数 / max records per group */
export const RELATED_LIMIT = 20;

/**
 * 查找字段的相关列表（#87）：哪些记录通过启用的查找字段关联了这条记录；按字段分组，只含当前用户可见的记录，查找字段对
 * 当前用户隐藏时不返回该组；每组最多 20 条并给出总数（按可见范围计）。被关联的记录本身须可见，否则 404。
 * Lookup related lists (#87): records linking this one through active lookup fields, grouped by field; only records
 * visible to the user, groups whose lookup is hidden from the user are left out; up to 20 per group with the total
 * (within visibility). The linked record itself must be visible, else 404.
 */
export async function lookupRelated(ctx: AuthContext, entity: LookupEntity, id: string) {
  if (!(await lookupNames(ctx, entity, [id]))[id]) throw notFound();
  const defs = await prisma.customField.findMany({
    where: { organizationId: ctx.organizationId, type: 'LOOKUP', lookupEntity: entity, isActive: true },
    select: { key: true, label: true, entity: true },
    orderBy: [{ entity: 'asc' }, { position: 'asc' }],
  });
  const territories = await territoryReadScope(ctx);
  const groups: { field: { key: string; label: string; entity: LookupEntity }; items: { id: string; name: string }[]; total: number }[] = [];
  for (const d of defs) {
    const owner = d.entity as LookupEntity;
    if (hiddenCustomKeys(ctx, owner).has(d.key)) continue;
    const linked = { custom: { path: [d.key], equals: id } };
    const sel = { id: true, name: true } as const;
    const order = [{ createdAt: 'desc' as const }, { id: 'asc' as const }];
    let items: { id: string; name: string }[];
    let total: number;
    switch (owner) {
      case 'LEAD': {
        const where = { ...linked, ...visible(ctx, 'LEAD') };
        [items, total] = await Promise.all([prisma.lead.findMany({ where, select: sel, orderBy: order, take: RELATED_LIMIT }), prisma.lead.count({ where })]);
        break;
      }
      case 'ACCOUNT': {
        const where = { AND: [linked, readableAccounts(ctx, territories)] };
        [items, total] = await Promise.all([prisma.account.findMany({ where, select: sel, orderBy: order, take: RELATED_LIMIT }), prisma.account.count({ where })]);
        break;
      }
      case 'CONTACT': {
        const where = { ...linked, organizationId: ctx.organizationId, account: readableAccounts(ctx, territories) };
        [items, total] = await Promise.all([prisma.contact.findMany({ where, select: sel, orderBy: order, take: RELATED_LIMIT }), prisma.contact.count({ where })]);
        break;
      }
      case 'DEAL': {
        const where = { AND: [linked, readableDeals(ctx, territories)] };
        [items, total] = await Promise.all([prisma.deal.findMany({ where, select: sel, orderBy: order, take: RELATED_LIMIT }), prisma.deal.count({ where })]);
        break;
      }
    }
    if (total) groups.push({ field: { key: d.key, label: d.label, entity: owner }, items, total });
  }
  return { groups, limit: RELATED_LIMIT };
}
