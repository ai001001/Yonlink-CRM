/**
 * 查找字段（#85）的记录解析：按当前用户的可见范围（含共享、区域只读范围）把记录 ID 解析为名称；联系人随所属客户。
 * 看不到或已删除的记录不返回名称（不泄露是否存在）。写入查找字段时用同一范围检查所选记录。
 * Lookup fields (#85): resolve record ids to names within the user's visibility (sharing and territory scope included;
 * contacts follow their account). Invisible or deleted records return nothing (no existence leak). Writes check the
 * chosen record with the same scope.
 */
import { z } from 'zod';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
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
 */
export async function lookupNames(ctx: AuthContext | { organizationId: string }, entity: LookupEntity, ids: readonly string[]): Promise<Record<string, string>> {
  if (!ids.length) return {};
  const org = ctx.organizationId;
  const user = 'userId' in ctx ? ctx : null;
  const territories = user && entity !== 'LEAD' ? await territoryReadScope(user) : [];
  const sel = { id: true, name: true } as const;
  const idIn = { id: { in: [...ids] } };
  let rows: { id: string; name: string }[];
  switch (entity) {
    case 'LEAD':
      rows = await prisma.lead.findMany({ where: { ...idIn, ...(user ? visible(user, 'LEAD') : { organizationId: org }) }, select: sel });
      break;
    case 'ACCOUNT':
      rows = await prisma.account.findMany({ where: { AND: [idIn, user ? readableAccounts(user, territories) : { organizationId: org }] }, select: sel });
      break;
    case 'CONTACT':
      rows = await prisma.contact.findMany({ where: { ...idIn, organizationId: org, ...(user ? { account: readableAccounts(user, territories) } : {}) }, select: sel });
      break;
    case 'DEAL':
      rows = await prisma.deal.findMany({ where: { AND: [idIn, user ? readableDeals(user, territories) : { organizationId: org }] }, select: sel });
      break;
  }
  return Object.fromEntries(rows.map((r) => [r.id, r.name]));
}
