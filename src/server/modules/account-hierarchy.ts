/**
 * 客户层级（#99，参考 Zoho CRM Account Hierarchy / Parent Account）：客户可指定上级客户（母公司）。
 * - 上级客户必须是当前用户可见的同组织客户；不能是自身或自己的下级（成环），整棵树最多 10 级。
 * - 检查在事务内按组织加咨询锁后进行；数据库触发器以同样的规则兜底（见迁移 20270109090000_parent_accounts）。
 * - 删除上级客户时，下级客户的上级被置空；合并客户时，被合并客户的下级转到主客户。
 * - 层级视图只列出当前用户可见的客户；上级不可见的客户作为顶层显示，不泄露不可见客户的名称或数量。
 * Account hierarchy (#99, cf. Zoho CRM Account Hierarchy / Parent Account): an account may have a parent account.
 * - The parent must be a same-organization account visible to the user, neither the account itself nor one of its
 *   descendants (a cycle); the whole tree has at most 10 levels.
 * - Checked in the transaction under a per-organization advisory lock; a database trigger enforces the same rules.
 * - Deleting a parent clears its children's parent; merging accounts moves the merged accounts' children to the master.
 * - The hierarchy view lists only accounts visible to the user; one whose parent is hidden shows at the top, so hidden
 *   accounts' names and counts are not revealed.
 */
import type { Prisma } from '@/generated/prisma/client';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import { readableAccounts, territoryReadScope } from './territory-rules';

/** 整棵树的最大层数 / maximum levels in a tree */
export const MAX_LEVELS = 10;
/** 层级视图最多返回的客户数 / most accounts returned by the hierarchy view */
export const MAX_NODES = 500;

type Db = Prisma.TransactionClient;

function invalid(code: 'not_found' | 'cycle' | 'too_deep'): never {
  throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid parent account', { parentId: [code] });
}

/**
 * 检查并锁定上级客户的设置（在写入事务中调用）。
 * Check a parent account assignment (call inside the write transaction).
 * @param accountId 被设置的客户；新建时为 null / the account being changed; null on create
 * @param parentId 新的上级客户 / the new parent account
 * @throws ApiError 400 parentId: not_found（不存在或不可见）/ cycle / too_deep
 */
export async function assertParent(tx: Db, ctx: AuthContext, accountId: string | null, parentId: string | null): Promise<void> {
  if (!parentId) return;
  const org = ctx.organizationId;
  if (parentId === accountId) invalid('cycle');
  const scope = await territoryReadScope(ctx);
  if ((await tx.account.count({ where: { AND: [{ id: parentId }, readableAccounts(ctx, scope)] } })) === 0) invalid('not_found');
  // 与触发器使用同一把锁 / the same lock as the trigger
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('account_hierarchy:' || ${org}::text))`;
  // 上级链（不按可见范围过滤，层数与成环按真实结构判断）/ the ancestor chain (unfiltered: depth and cycles use the real tree)
  let above = 0;
  for (let cur: string | null = parentId; cur && above <= MAX_LEVELS; above++) {
    if (cur === accountId) invalid('cycle');
    cur = (await tx.account.findFirst({ where: { id: cur, organizationId: org }, select: { parentId: true } }))?.parentId ?? null;
  }
  const below = accountId ? await subtreeHeight(tx, org, accountId) : 1;
  if (above + below > MAX_LEVELS) invalid('too_deep');
}

/** 子树高度（含自身）/ subtree height including the account */
async function subtreeHeight(db: Db | typeof prisma, org: string, id: string): Promise<number> {
  let level = [id];
  let height = 0;
  while (level.length && height <= MAX_LEVELS) {
    height++;
    level = (await db.account.findMany({ where: { organizationId: org, parentId: { in: level } }, select: { id: true } })).map((a) => a.id);
  }
  return height;
}

/** 层级视图中的一个客户 / one account in the hierarchy view */
export interface HierarchyNode {
  id: string;
  name: string;
  /** 可见的上级；上级不可见时为 null / the visible parent; null when the parent is hidden */
  parentId: string | null;
  industry: string | null;
  owner: { id: string; name: string } | null;
}

/**
 * 客户所在的整棵层级树（只含可见客户）。
 * The whole hierarchy tree containing an account (visible accounts only).
 * @throws ApiError 404 客户不存在或不可见 / account missing or not visible
 */
export async function accountHierarchy(ctx: AuthContext, id: string): Promise<{ rootId: string; nodes: HierarchyNode[]; truncated: boolean }> {
  const org = ctx.organizationId;
  const scope = await territoryReadScope(ctx);
  const readable = readableAccounts(ctx, scope);
  if ((await prisma.account.count({ where: { AND: [{ id }, readable] } })) === 0) throw notFound();
  // 找到根（真实结构）/ find the root in the real tree
  let rootId = id;
  for (let i = 0; i < MAX_LEVELS; i++) {
    const parent = (await prisma.account.findFirst({ where: { id: rootId, organizationId: org }, select: { parentId: true } }))?.parentId;
    if (!parent) break;
    rootId = parent;
  }
  // 自上而下收集整棵树 / collect the tree top-down
  const ids: string[] = [rootId];
  let level = [rootId];
  let truncated = false;
  for (let depth = 1; level.length && depth < MAX_LEVELS; depth++) {
    level = (await prisma.account.findMany({ where: { organizationId: org, parentId: { in: level } }, select: { id: true }, orderBy: { name: 'asc' } })).map((a) => a.id);
    if (ids.length + level.length > MAX_NODES) {
      level = level.slice(0, MAX_NODES - ids.length);
      truncated = true;
    }
    ids.push(...level);
  }
  const rows = await prisma.account.findMany({
    where: { AND: [{ id: { in: ids } }, readable] },
    select: { id: true, name: true, parentId: true, industry: true, owner: { select: { id: true, name: true } } },
    orderBy: { name: 'asc' },
  });
  const shown = new Set(rows.map((r) => r.id));
  const nodes = rows.map((r) => ({ ...r, parentId: r.parentId && shown.has(r.parentId) ? r.parentId : null }));
  // 根不可见时，以当前客户最上方的可见上级为根 / when the root is hidden, the topmost visible ancestor is the root
  if (!shown.has(rootId)) {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    let top = id;
    while (byId.get(top)?.parentId) top = byId.get(top)!.parentId!;
    rootId = top;
  }
  return { rootId, nodes, truncated };
}

/**
 * 合并客户时转移下级：被合并客户的下级转到主客户；主客户自身的上级链中的客户不转移（否则成环），随被合并客户删除而置空。
 * Move children when merging accounts: the merged accounts' children move to the master, except the master's own
 * ancestors (that would form a cycle); their parent is cleared when the merged account is deleted.
 * @returns 转移的下级数 / how many children moved
 */
export async function moveChildren(tx: Db, org: string, masterId: string, dupIds: string[]): Promise<number> {
  const ancestors = new Set<string>([masterId]);
  for (let cur: string | null = masterId, i = 0; cur && i <= MAX_LEVELS; i++) {
    cur = (await tx.account.findFirst({ where: { id: cur, organizationId: org }, select: { parentId: true } }))?.parentId ?? null;
    if (cur) ancestors.add(cur);
  }
  const children = await tx.account.findMany({ where: { organizationId: org, parentId: { in: dupIds }, id: { notIn: [...ancestors, ...dupIds] } }, select: { id: true } });
  let moved = 0;
  for (const c of children) {
    // 逐条更新，超过层数限制时保留原状（随被合并客户删除而置空）/ one by one; too deep ones stay (cleared with the merged account)
    const height = await subtreeHeight(tx, org, c.id);
    let above = 0;
    for (let cur: string | null = masterId; cur && above <= MAX_LEVELS; above++) cur = (await tx.account.findFirst({ where: { id: cur, organizationId: org }, select: { parentId: true } }))?.parentId ?? null;
    if (above + height > MAX_LEVELS) continue;
    await tx.account.update({ where: { id: c.id }, data: { parentId: masterId } });
    moved++;
  }
  return moved;
}
