/**
 * 商机销售团队与业绩拆分（#102，参考 Zoho CRM Team Selling / Deal Splits）。
 * - 团队：商机负责人之外最多 10 名成员，每人一个角色与拆分比例（0–100，最多两位小数）；成员合计不超过 100%，
 *   负责人获得剩余比例。成员必须是本组织启用的用户，且不能是负责人。整体替换保存。
 * - 访问：成员可只读查看该商机（见 record-access.ts）；查看团队需能看到商机；修改团队需能编辑商机且商机未锁定、
 *   不在审批中。新加入的成员收到通知；每次修改写商机审计（deal.team）。
 * - 换负责人时，若新负责人原是成员，其成员行由数据库触发器移除。
 * - 业绩拆分统计：按期间（月或季度，按预计成交日期）与币种，把赢单与在手商机金额按比例计入负责人与成员；
 *   没有查看全部记录权限的用户只看到自己及下属的行。金额按币种分开，不做汇率换算。
 * Deal teams and revenue splits (#102, cf. Zoho CRM Team Selling / Deal Splits).
 * - Team: up to 10 members besides the owner, each with a role and a split (0–100, two decimals); members total at most
 *   100% and the owner gets the rest. Members are active users of the organization and never the owner. Saved as a
 *   whole list.
 * - Access: members may view the deal read-only (see record-access.ts); viewing the team needs the deal to be visible;
 *   changing it needs edit rights on an unlocked deal not awaiting approval. New members are notified; every change is
 *   audited on the deal (deal.team).
 * - When ownership changes to a member, a database trigger removes that member row.
 * - Split statistics: per period (month or quarter, by expected close date) and currency, won and open amounts are
 *   credited to the owner and members by share; users without read-all see only themselves and their reports. Amounts
 *   stay per currency without conversion.
 */
import { z } from 'zod';
import { DealTeamRole, NotificationType, Prisma } from '@/generated/prisma/client';
import { audit, by } from '../audit';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import { assertCanUpdate, teamOwners } from '../permissions';
import { CURRENCIES } from './deals';
import { resolveForecastPeriod } from './forecasts';
import { assertIdNotLocked } from './record-locks';
import { readableDeals, territoryReadScope } from './territory-rules';

/** 每个商机最多成员数 / max members per deal */
export const MAX_TEAM_MEMBERS = 10;

const percent = z
  .union([z.number(), z.string()])
  .transform((v) => String(v).trim())
  .refine((v) => /^\d{1,3}(\.\d{1,2})?$/.test(v) && Number(v) <= 100, 'invalid_percent');

/** 保存团队（整体替换）/ save the team (replaces the list) */
export const dealTeamSchema = z.strictObject({
  members: z
    .array(z.strictObject({ userId: z.uuid(), role: z.enum(DealTeamRole).default(DealTeamRole.SALES), splitPercent: percent.default('0') }))
    .max(MAX_TEAM_MEMBERS)
    .refine((m) => new Set(m.map((x) => x.userId)).size === m.length, 'duplicate'),
});
/** 业绩拆分统计查询 / split statistics query */
export const splitQuerySchema = z.strictObject({
  period: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2]|Q[1-4])$/)
    .optional(),
  currency: z.enum(CURRENCIES).default('CNY'),
});

const memberSelect = { userId: true, role: true, splitPercent: true, user: { select: { id: true, name: true, isActive: true } } } satisfies Prisma.DealTeamMemberSelect;

/** 读取可见商机 / load a visible deal */
async function requireDeal(ctx: AuthContext, dealId: string) {
  const deal = await prisma.deal.findFirst({ where: { AND: [{ id: dealId }, readableDeals(ctx, await territoryReadScope(ctx))] }, select: { id: true, name: true, ownerId: true, owner: { select: { id: true, name: true } } } });
  if (!deal) throw notFound();
  return deal;
}

/** 团队与负责人的剩余比例 / the team and the owner's remaining share */
function shape(owner: { id: string; name: string } | null, members: Prisma.DealTeamMemberGetPayload<{ select: typeof memberSelect }>[]) {
  const total = members.reduce((n, m) => n.plus(m.splitPercent), new Prisma.Decimal(0));
  return {
    owner: owner ? { ...owner, splitPercent: new Prisma.Decimal(100).minus(total).toFixed(2) } : null,
    members: members.map((m) => ({ userId: m.userId, name: m.user.name, isActive: m.user.isActive, role: m.role, splitPercent: m.splitPercent.toFixed(2) })),
    totalPercent: total.toFixed(2),
  };
}

/**
 * 商机团队。
 * A deal's team.
 */
export async function getDealTeam(ctx: AuthContext, dealId: string) {
  const deal = await requireDeal(ctx, dealId);
  const members = await prisma.dealTeamMember.findMany({ where: { organizationId: ctx.organizationId, dealId }, select: memberSelect, orderBy: [{ splitPercent: 'desc' }, { createdAt: 'asc' }] });
  return shape(deal.owner, members);
}

/**
 * 保存商机团队（整体替换）。
 * Save a deal's team (replaces the list).
 * @throws ApiError 400 成员无效或合计超过 100 / invalid members or total over 100；404 商机不可见 / not visible；423 锁定 / locked
 */
export async function saveDealTeam(ctx: AuthContext, dealId: string, input: z.infer<typeof dealTeamSchema>) {
  const deal = await requireDeal(ctx, dealId);
  assertCanUpdate(ctx, deal, 'DEAL');
  await assertIdNotLocked(ctx, 'DEAL', dealId);
  const org = ctx.organizationId;
  const total = input.members.reduce((n, m) => n.plus(m.splitPercent), new Prisma.Decimal(0));
  if (total.gt(100)) throw new ApiError(400, 'VALIDATION_ERROR', 'Splits exceed 100%', { members: ['total_over_100'] });
  const ids = input.members.map((m) => m.userId);
  if (deal.ownerId && ids.includes(deal.ownerId)) throw new ApiError(400, 'VALIDATION_ERROR', 'The owner cannot be a member', { members: ['owner'] });
  return prisma.$transaction(async (tx) => {
    // 锁定商机行，与换负责人串行 / lock the deal row against ownership changes
    const rows = await tx.$queryRaw<{ owner_id: string | null }[]>`SELECT owner_id::text FROM deals WHERE organization_id = ${org}::uuid AND id = ${dealId}::uuid FOR UPDATE`;
    if (!rows[0]) throw notFound();
    if (rows[0].owner_id && ids.includes(rows[0].owner_id)) throw new ApiError(400, 'VALIDATION_ERROR', 'The owner cannot be a member', { members: ['owner'] });
    const before = await tx.dealTeamMember.findMany({ where: { organizationId: org, dealId }, select: { userId: true, role: true, splitPercent: true } });
    // 新加入的成员必须是启用的用户；已在团队中的停用成员可以保留 / new members must be active; inactive existing ones may stay
    const kept = new Set(before.map((m) => m.userId));
    const added = ids.filter((id) => !kept.has(id));
    const users = await tx.user.findMany({ where: { organizationId: org, id: { in: ids } }, select: { id: true, isActive: true } });
    const active = new Set(users.filter((u) => u.isActive).map((u) => u.id));
    const known = new Set(users.map((u) => u.id));
    const bad = ids.filter((id) => !known.has(id) || (added.includes(id) && !active.has(id)));
    if (bad.length) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid team members', { members: ['invalid_user'] });
    await tx.dealTeamMember.deleteMany({ where: { organizationId: org, dealId } });
    if (input.members.length) await tx.dealTeamMember.createMany({ data: input.members.map((m) => ({ organizationId: org, dealId, userId: m.userId, role: m.role, splitPercent: m.splitPercent })) });
    const after = input.members.map((m) => ({ userId: m.userId, role: m.role, splitPercent: new Prisma.Decimal(m.splitPercent).toFixed(2) }));
    const fmt = (list: { userId: string; role: string; splitPercent: Prisma.Decimal | string }[]) => list.map((m) => ({ userId: m.userId, role: m.role, splitPercent: new Prisma.Decimal(m.splitPercent).toFixed(2) }));
    if (JSON.stringify(fmt(before)) !== JSON.stringify(after)) {
      await audit(tx, { ...by(ctx), action: 'deal.team', entityType: 'deal', entityId: dealId, changes: { before: fmt(before), after } });
    }
    // 通知新成员 / notify new members
    const notify = added.filter((id) => id !== ctx.userId);
    if (notify.length) await tx.notification.createMany({ data: notify.map((userId) => ({ organizationId: org, userId, type: NotificationType.RECORD_SHARED, actorId: ctx.userId, dealId, title: deal.name.slice(0, 200) })) });
    const members = await tx.dealTeamMember.findMany({ where: { organizationId: org, dealId }, select: memberSelect, orderBy: [{ splitPercent: 'desc' }, { createdAt: 'asc' }] });
    return shape(deal.owner, members);
  });
}

/** 一行统计 / one statistics row */
interface SplitRow {
  userId: string | null;
  name: string | null;
  won: Prisma.Decimal;
  wonDeals: number;
  open: Prisma.Decimal;
  openDeals: number;
}

/**
 * 业绩拆分统计。
 * Split statistics.
 */
export async function splitStats(ctx: AuthContext, query: z.infer<typeof splitQuerySchema>) {
  const p = resolveForecastPeriod(query.period);
  const org = ctx.organizationId;
  const deals = await prisma.deal.findMany({
    where: { organizationId: org, currency: query.currency, stage: { not: 'CLOSED_LOST' }, expectedCloseDate: { gte: p.start, lt: p.endExclusive } },
    select: { id: true, amount: true, stage: true, ownerId: true, teamMembers: { select: { userId: true, splitPercent: true } } },
  });
  const rows = new Map<string | null, SplitRow>();
  const credit = (userId: string | null, amount: Prisma.Decimal, won: boolean) => {
    const r = rows.get(userId) ?? { userId, name: null, won: new Prisma.Decimal(0), wonDeals: 0, open: new Prisma.Decimal(0), openDeals: 0 };
    if (won) {
      r.won = r.won.plus(amount);
      r.wonDeals++;
    } else {
      r.open = r.open.plus(amount);
      r.openDeals++;
    }
    rows.set(userId, r);
  };
  for (const d of deals) {
    const won = d.stage === 'CLOSED_WON';
    let rest = new Prisma.Decimal(100);
    for (const m of d.teamMembers) {
      rest = rest.minus(m.splitPercent);
      if (m.splitPercent.gt(0)) credit(m.userId, d.amount.times(m.splitPercent).div(100), won);
    }
    if (rest.gt(0)) credit(d.ownerId, d.amount.times(rest).div(100), won);
  }
  // 没有查看全部权限时只看自己及下属 / without read-all only the user and their reports
  const team = teamOwners(ctx);
  const visibleRows = [...rows.values()].filter((r) => !team || (r.userId !== null && team.includes(r.userId)));
  const names = new Map((await prisma.user.findMany({ where: { organizationId: org, id: { in: visibleRows.flatMap((r) => (r.userId ? [r.userId] : [])) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  return {
    period: p.period,
    currency: query.currency,
    rows: visibleRows
      .map((r) => ({ userId: r.userId, name: r.userId ? (names.get(r.userId) ?? null) : null, won: r.won.toFixed(2), wonDeals: r.wonDeals, open: r.open.toFixed(2), openDeals: r.openDeals }))
      .sort((a, b) => Number(b.won) - Number(a.won) || Number(b.open) - Number(a.open)),
  };
}
