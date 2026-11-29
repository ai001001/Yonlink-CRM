/**
 * 共享规则（设置 › 共享规则，需 user.manage）：把某用户（含下属）或某系统角色负责的线索、客户或商机共享给某用户或某系统角色，
 * 只读或读写（读写还需要编辑自己记录的权限）。联系人随客户。每组织最多 100 条；可停用；维护写审计。
 * 规则在每个请求认证时读取，修改后立即生效（见 record-access）。
 * Sharing rules (Setup › Sharing rules, user.manage): leads, accounts or deals owned by a user (and their reports) or a
 * system role are shared with a user or a system role, read-only or read/write (read/write also needs update-own).
 * Contacts follow accounts. At most 100 per organization; rules can be deactivated; changes are audited and apply on
 * the next request (see record-access).
 */
import { z } from 'zod';
import type { Prisma } from '@/generated/prisma/client';
import { SharingAccess, UserRole } from '@/generated/prisma/enums';
import { audit, by, diff, snapshot } from '../audit';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import { requirePermission } from '../permissions';
import { requiredText } from '../validation';

/** 每组织最多规则数 / max rules per organization */
export const MAX_SHARING_RULES = 100;

const fields = {
  name: requiredText(100),
  entity: z.enum(['LEAD', 'ACCOUNT', 'DEAL']),
  sourceUserId: z.uuid().nullish(),
  sourceRole: z.enum(UserRole).nullish(),
  targetUserId: z.uuid().nullish(),
  // 目标不能是系统管理员（本来就能看到全部）/ the target is never ADMIN (admins see everything)
  targetRole: z.enum(UserRole).exclude([UserRole.ADMIN]).nullish(),
  access: z.enum(SharingAccess).default(SharingAccess.READ),
  isActive: z.boolean().default(true),
};

/** 来源、目标各二选一，且不能是同一个用户 / exactly one source and one target, never the same user */
function checkRule(v: { sourceUserId?: string | null; sourceRole?: string | null; targetUserId?: string | null; targetRole?: string | null }, ctx: z.RefinementCtx): void {
  if (!v.sourceUserId === !v.sourceRole) ctx.addIssue({ code: 'custom', path: ['sourceUserId'], message: 'one_source' });
  if (!v.targetUserId === !v.targetRole) ctx.addIssue({ code: 'custom', path: ['targetUserId'], message: 'one_target' });
  if (v.sourceUserId && v.sourceUserId === v.targetUserId) ctx.addIssue({ code: 'custom', path: ['targetUserId'], message: 'same_user' });
}

/** 新建 / create */
export const sharingCreateSchema = z.strictObject(fields).superRefine(checkRule);
/** 修改（整体替换）/ update (replaces the rule) */
export const sharingUpdateSchema = z.strictObject({ ...fields, access: z.enum(SharingAccess), isActive: z.boolean() }).superRefine(checkRule);

const select = {
  id: true,
  name: true,
  entity: true,
  sourceUserId: true,
  sourceRole: true,
  targetUserId: true,
  targetRole: true,
  access: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
  sourceUser: { select: { id: true, name: true } },
  targetUser: { select: { id: true, name: true } },
} satisfies Prisma.SharingRuleSelect;

/** 规范化：未用的一侧为 null / normalise: the unused side is null */
const normalise = (v: z.infer<typeof sharingCreateSchema>) => ({
  name: v.name,
  entity: v.entity,
  sourceUserId: v.sourceUserId ?? null,
  sourceRole: v.sourceUserId ? null : (v.sourceRole ?? null),
  targetUserId: v.targetUserId ?? null,
  targetRole: v.targetUserId ? null : (v.targetRole ?? null),
  access: v.access,
  isActive: v.isActive,
});

/** 指定的用户须属于本组织 / referenced users must belong to the organization */
async function assertUsers(ctx: AuthContext, ids: (string | null)[]): Promise<void> {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (!wanted.length) return;
  const found = await prisma.user.findMany({ where: { organizationId: ctx.organizationId, id: { in: wanted } }, select: { id: true } });
  const known = new Set(found.map((u) => u.id));
  const errors: Record<string, string[]> = {};
  ids.forEach((id, i) => {
    if (id && !known.has(id)) errors[i === 0 ? 'sourceUserId' : 'targetUserId'] = ['not_found'];
  });
  if (Object.keys(errors).length) throw new ApiError(400, 'VALIDATION_ERROR', 'Unknown user', errors);
}

/**
 * 本组织的共享规则（需 user.manage）。
 * The organization's sharing rules (user.manage).
 */
export async function listSharingRules(ctx: AuthContext) {
  requirePermission(ctx, 'user.manage');
  return { items: await prisma.sharingRule.findMany({ where: { organizationId: ctx.organizationId }, select, orderBy: [{ entity: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] }) };
}

/**
 * 新建共享规则（组织内串行判断上限）。
 * Create a sharing rule (the cap is checked under a per-organization lock).
 */
export async function createSharingRule(ctx: AuthContext, input: z.infer<typeof sharingCreateSchema>) {
  requirePermission(ctx, 'user.manage');
  const data = normalise(input);
  await assertUsers(ctx, [data.sourceUserId, data.targetUserId]);
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtextextended(${`sharing:${ctx.organizationId}`}, 0))`;
    if ((await tx.sharingRule.count({ where: { organizationId: ctx.organizationId } })) >= MAX_SHARING_RULES) throw new ApiError(409, 'CONFLICT', 'Too many sharing rules', { name: ['limit_reached'] });
    const rule = await tx.sharingRule.create({ data: { ...data, organizationId: ctx.organizationId }, select });
    await audit(tx, { ...by(ctx), action: 'sharing.create', entityType: 'sharing', entityId: rule.id, changes: { after: snapshot('sharing', rule) } });
    return rule;
  });
}

/**
 * 修改共享规则（整体替换）；受影响的用户在下一个请求按新规则生效。
 * Update a sharing rule (replaced as a whole); affected users get it on their next request.
 */
export async function updateSharingRule(ctx: AuthContext, id: string, input: z.infer<typeof sharingUpdateSchema>) {
  requirePermission(ctx, 'user.manage');
  const current = await prisma.sharingRule.findFirst({ where: { id, organizationId: ctx.organizationId }, select });
  if (!current) throw notFound();
  const data = normalise(input);
  await assertUsers(ctx, [data.sourceUserId, data.targetUserId]);
  return prisma.$transaction(async (tx) => {
    const rule = await tx.sharingRule.update({ where: { id }, data, select });
    const fields = diff('sharing', current, rule);
    if (Object.keys(fields).length) await audit(tx, { ...by(ctx), action: 'sharing.update', entityType: 'sharing', entityId: id, changes: { name: rule.name, fields } });
    return rule;
  });
}

/**
 * 删除共享规则。
 * Delete a sharing rule.
 */
export async function deleteSharingRule(ctx: AuthContext, id: string): Promise<void> {
  requirePermission(ctx, 'user.manage');
  const current = await prisma.sharingRule.findFirst({ where: { id, organizationId: ctx.organizationId }, select });
  if (!current) throw notFound();
  await prisma.$transaction(async (tx) => {
    await tx.sharingRule.delete({ where: { id } });
    await audit(tx, { ...by(ctx), action: 'sharing.delete', entityType: 'sharing', entityId: id, changes: { before: snapshot('sharing', current) } });
  });
}
