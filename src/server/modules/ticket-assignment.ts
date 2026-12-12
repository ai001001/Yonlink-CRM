/**
 * 工单分配规则（#94，对标 Zoho Desk 的 Assignment Rules）：按顺序逐条匹配，第一条条件全部满足的规则在其负责人中分配。
 * - 条件最多 5 条（全部满足）：优先级、类型、渠道、客户为“等于”；主题、描述支持等于、包含、开头是、结尾是
 *   （不区分大小写，去首尾空格）；没有条件的规则匹配全部（适合放在最后兜底）。
 * - 分配方式：轮流（ROUND_ROBIN，轮转指针在事务内原子递增）或未解决工单最少（LEAST_OPEN，按当前未解决工单数取最少，
 *   相同时按负责人顺序）。停用的负责人跳过；全部停用时尝试下一条规则。
 * - 应用场景：新建工单未指定负责人时（未命中规则时仍由创建人负责）；客户门户提交的工单（未命中时为客户负责人）；
 *   工单详情“按规则重新分配”。与线索规则使用同一张表（entity = TICKET），互不影响。
 * - 查看：所有用户；保存：需 assignment.manage（管理员、经理），整体替换并写审计；保存后轮转指针从头开始。
 * Ticket assignment rules (#94, cf. Zoho Desk Assignment Rules): tried in order; the first rule whose conditions all
 * hold assigns among its users.
 * - Up to 5 conditions (all must hold): priority, type, channel and account use "equals"; subject and description
 *   support equals, contains, starts with and ends with (case-insensitive, trimmed); no conditions match everything.
 * - Strategies: round robin (pointer incremented atomically) or fewest open tickets (ties go by user order). Inactive
 *   users are skipped; when all are inactive the next rule is tried.
 * - Used for new tickets without an owner (the creator otherwise), portal tickets (the account owner otherwise) and
 *   "reassign by rules" in the ticket detail. Shares the lead rules' table (entity = TICKET) without interfering.
 * - Everyone reads; saving needs assignment.manage (admins, managers), replaces the rules, is audited and restarts the
 *   pointers.
 */
import { z } from 'zod';
import type { Prisma } from '@/generated/prisma/client';
import { AssignmentEntity, TicketChannel, TicketPriority, TicketStatus, TicketType } from '@/generated/prisma/enums';
import { audit, by } from '../audit';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError } from '../errors';
import { assertCanUpdate, requirePermission } from '../permissions';
import { requiredText } from '../validation';
import { MAX_RULES, MAX_RULE_USERS, TEXT_OPS } from './assignment-rules';
import { notifyAssigned } from './notifications';

/** 未解决状态 / open statuses */
const OPEN: TicketStatus[] = [TicketStatus.OPEN, TicketStatus.IN_PROGRESS, TicketStatus.WAITING_CUSTOMER];

/** 工单分配条件 / a ticket assignment condition */
export const ticketConditionSchema = z.union([
  z.strictObject({ field: z.literal('priority'), op: z.literal('EQUALS'), value: z.enum(TicketPriority) }),
  z.strictObject({ field: z.literal('type'), op: z.literal('EQUALS'), value: z.enum(TicketType) }),
  z.strictObject({ field: z.literal('channel'), op: z.literal('EQUALS'), value: z.enum(TicketChannel) }),
  z.strictObject({ field: z.literal('account'), op: z.literal('EQUALS'), value: z.uuid() }),
  z.strictObject({ field: z.enum(['subject', 'description']), op: z.enum(TEXT_OPS), value: requiredText(200) }),
]);
export type TicketCondition = z.infer<typeof ticketConditionSchema>;

const ruleSchema = z.strictObject({
  name: requiredText(100),
  isActive: z.boolean().default(true),
  strategy: z.enum(['ROUND_ROBIN', 'LEAST_OPEN']).default('ROUND_ROBIN'),
  conditions: z.array(ticketConditionSchema).max(5).default([]),
  userIds: z
    .array(z.uuid())
    .min(1)
    .max(MAX_RULE_USERS)
    .refine((v) => new Set(v).size === v.length, 'Duplicate users'),
});
/** 保存规则（整体替换）/ save the rules (replaces all) */
export const ticketAssignmentSaveSchema = z.strictObject({ rules: z.array(ruleSchema).max(MAX_RULES) });

/** 用于匹配的工单字段 / ticket fields used for matching */
export interface TicketFacts {
  priority: string;
  type: string;
  channel: string;
  accountId: string;
  subject: string;
  description?: string | null;
}

const norm = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();

/**
 * 单个条件是否成立。
 * Whether one condition holds.
 */
export function ticketConditionHolds(c: TicketCondition, t: TicketFacts): boolean {
  if (c.field === 'priority') return t.priority === c.value;
  if (c.field === 'type') return t.type === c.value;
  if (c.field === 'channel') return t.channel === c.value;
  if (c.field === 'account') return t.accountId === c.value;
  const actual = norm(t[c.field]);
  const expected = norm(c.value);
  if (!actual) return false;
  return c.op === 'EQUALS' ? actual === expected : c.op === 'CONTAINS' ? actual.includes(expected) : c.op === 'STARTS_WITH' ? actual.startsWith(expected) : actual.endsWith(expected);
}

const lockKey = (organizationId: string) => `assignment:${organizationId}:TICKET`;
const stored = (raw: Prisma.JsonValue): TicketCondition[] => {
  const parsed = z.array(ticketConditionSchema).safeParse(raw);
  return parsed.success ? parsed.data : [];
};

/** 分配结果 / an assignment result */
export interface TicketAssignment {
  ownerId: string;
  ruleId: string;
  ruleName: string;
}

/**
 * 按规则为工单挑选负责人（在调用方事务内执行）；没有规则命中或命中规则无可用负责人时为 null。
 * Pick an owner for a ticket by the rules (inside the caller's transaction); null when nothing applies.
 * @param exclude 计算“未解决最少”时排除的工单（重新分配时为工单自身）/ ticket left out of open counts (itself when reassigning)
 */
export async function assignTicketByRules(tx: Prisma.TransactionClient, organizationId: string, facts: TicketFacts, exclude?: string): Promise<TicketAssignment | null> {
  await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock_shared(hashtextextended(${lockKey(organizationId)}, 0))`;
  const rules = await tx.assignmentRule.findMany({
    where: { organizationId, entity: AssignmentEntity.TICKET, isActive: true },
    select: { id: true, name: true, strategy: true, conditions: true, users: { select: { userId: true, user: { select: { isActive: true } } }, orderBy: { position: 'asc' } } },
    orderBy: { position: 'asc' },
  });
  for (const rule of rules) {
    if (!stored(rule.conditions).every((c) => ticketConditionHolds(c, facts))) continue;
    const active = rule.users.filter((u) => u.user.isActive).map((u) => u.userId);
    if (!active.length) continue;
    if (rule.strategy === 'LEAST_OPEN') {
      const counts = await tx.ticket.groupBy({ by: ['ownerId'], where: { organizationId, ownerId: { in: active }, status: { in: OPEN }, ...(exclude ? { id: { not: exclude } } : {}) }, _count: { _all: true }, orderBy: { ownerId: 'asc' } });
      const load = new Map(counts.map((c) => [c.ownerId, (c._count as { _all: number })._all]));
      const pick = active.reduce((best, id) => ((load.get(id) ?? 0) < (load.get(best) ?? 0) ? id : best), active[0]!);
      return { ownerId: pick, ruleId: rule.id, ruleName: rule.name };
    }
    const [row] = await tx.$queryRaw<{ cursor: number }[]>`
      UPDATE "assignment_rules" SET "cursor" = "cursor" + 1 WHERE "id" = ${rule.id}::uuid AND "organization_id" = ${organizationId}::uuid RETURNING "cursor"`;
    if (!row) continue;
    return { ownerId: active[(row.cursor - 1) % active.length]!, ruleId: rule.id, ruleName: rule.name };
  }
  return null;
}

/**
 * 读取工单分配规则（按顺序，含负责人与条件中客户的名称）。
 * Read the ticket rules in order with their users and the names of referenced accounts.
 */
export async function getTicketAssignmentRules(ctx: AuthContext, client: Prisma.TransactionClient = prisma) {
  const rules = await client.assignmentRule.findMany({
    where: { organizationId: ctx.organizationId, entity: AssignmentEntity.TICKET },
    select: { id: true, name: true, isActive: true, strategy: true, conditions: true, cursor: true, users: { select: { user: { select: { id: true, name: true, isActive: true } } }, orderBy: { position: 'asc' } } },
    orderBy: { position: 'asc' },
  });
  const list = rules.map((r) => ({ id: r.id, name: r.name, isActive: r.isActive, strategy: r.strategy, cursor: r.cursor, conditions: stored(r.conditions), users: r.users.map((u) => u.user) }));
  const accountIds = [...new Set(list.flatMap((r) => r.conditions.filter((c) => c.field === 'account').map((c) => c.value)))];
  const accounts = await client.account.findMany({ where: { organizationId: ctx.organizationId, id: { in: accountIds } }, select: { id: true, name: true } });
  return { rules: list, names: { account: Object.fromEntries(accounts.map((a) => [a.id, a.name])) } };
}

const ruleText = (r: { name: string; isActive: boolean; strategy: string; conditions: TicketCondition[] }, users: string[]) =>
  `${r.name}${r.isActive ? '' : ' (off)'} [${r.strategy}]: ${r.conditions.map((c) => `${c.field} ${c.op} ${c.value}`).join(' & ') || '*'} → ${users.join('/')}`;

/**
 * 保存工单分配规则（整体替换），写审计；负责人须为本组织启用用户，条件中的客户须属于本组织。
 * Save the ticket rules (replace all), audited. Users must be active members; referenced accounts must belong to the
 * organization.
 */
export async function saveTicketAssignmentRules(ctx: AuthContext, input: z.infer<typeof ticketAssignmentSaveSchema>) {
  requirePermission(ctx, 'assignment.manage');
  const org = ctx.organizationId;
  const userIds = [...new Set(input.rules.flatMap((r) => r.userIds))];
  const users = await prisma.user.findMany({ where: { organizationId: org, id: { in: userIds }, isActive: true }, select: { id: true, name: true } });
  const userName = new Map(users.map((u) => [u.id, u.name]));
  const accountIds = [...new Set(input.rules.flatMap((r) => r.conditions.filter((c) => c.field === 'account').map((c) => c.value)))];
  const known = new Set((await prisma.account.findMany({ where: { organizationId: org, id: { in: accountIds } }, select: { id: true } })).map((a) => a.id));
  const errors: Record<string, string[]> = {};
  input.rules.forEach((r, i) => {
    if (r.userIds.some((id) => !userName.has(id))) errors[`rules.${i}.userIds`] = ['user_not_found'];
    r.conditions.forEach((c, j) => {
      if (c.field === 'account' && !known.has(c.value)) errors[`rules.${i}.conditions.${j}`] = ['not_found'];
    });
  });
  if (Object.keys(errors).length) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid ticket assignment rules', errors);
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtextextended(${lockKey(org)}, 0))`;
    const before = await getTicketAssignmentRules(ctx, tx);
    await tx.assignmentRule.deleteMany({ where: { organizationId: org, entity: AssignmentEntity.TICKET } });
    for (const [position, r] of input.rules.entries()) {
      await tx.assignmentRule.create({
        data: { organizationId: org, entity: AssignmentEntity.TICKET, name: r.name, isActive: r.isActive, strategy: r.strategy, conditions: r.conditions, position, users: { create: r.userIds.map((userId, p) => ({ userId, position: p })) } },
      });
    }
    const a = before.rules.map((r) => ruleText(r, r.users.map((u) => u.name)));
    const b = input.rules.map((r) => ruleText(r, r.userIds.map((id) => userName.get(id)!)));
    const changes: Record<string, unknown> = { entity: AssignmentEntity.TICKET, count: input.rules.length };
    if (a.join('|') !== b.join('|')) changes.rules = [a, b];
    await audit(tx, { ...by(ctx), action: 'assignment.update', entityType: 'assignment', entityId: null, changes });
  });
  return getTicketAssignmentRules(ctx);
}

/**
 * 按规则重新分配一张工单：需 owner.assign 与编辑权限；已解决或已关闭的不再分配；没有规则命中返回 409。
 * 负责人变化时写审计（注明规则）并通知新负责人。
 * Reassign one ticket by the rules: needs owner.assign and edit rights; resolved or closed tickets are not reassigned;
 * no matching rule yields 409. An owner change is audited with the rule and notifies the new owner.
 */
export async function reassignTicket(ctx: AuthContext, id: string) {
  requirePermission(ctx, 'owner.assign');
  const ticket = await prisma.ticket.findFirst({ where: { id, organizationId: ctx.organizationId } });
  if (!ticket) throw new ApiError(404, 'NOT_FOUND', 'Record not found');
  assertCanUpdate(ctx, ticket);
  if (!OPEN.includes(ticket.status)) throw new ApiError(409, 'CONFLICT', 'Ticket is resolved', { status: ['resolved'] });
  return prisma.$transaction(async (tx) => {
    const assigned = await assignTicketByRules(tx, ctx.organizationId, ticket, ticket.id);
    if (!assigned) throw new ApiError(409, 'CONFLICT', 'No assignment rule matched', { ownerId: ['no_rule_matched'] });
    if (assigned.ownerId !== ticket.ownerId) {
      await tx.ticket.update({ where: { id: ticket.id }, data: { ownerId: assigned.ownerId } });
      await audit(tx, { ...by(ctx), action: 'ticket.update', entityType: 'ticket', entityId: ticket.id, changes: { fields: { ownerId: [ticket.ownerId, assigned.ownerId] }, rule: assigned.ruleName } });
      await notifyAssigned(tx, ctx, { entity: 'ticket', id: ticket.id }, `${ticket.ticketNumber} ${ticket.subject}`, assigned.ownerId, ticket.ownerId);
    }
    return { ownerId: assigned.ownerId, rule: assigned.ruleName, changed: assigned.ownerId !== ticket.ownerId };
  });
}
