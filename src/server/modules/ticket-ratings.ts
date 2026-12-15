/**
 * 工单满意度评价（#101，参考 Zoho Desk Happiness Rating）。
 * - 客户在门户中对自己已解决或已关闭的工单评 1–5 分，可附留言；工单重新打开再解决后可以再评，覆盖原评价。
 *   门户只显示客户本人的评价，不显示员工录入的回访结果。
 * - 服务主管（sla.manage：管理员、经理）可为可见的已解决或已关闭工单录入电话回访结果，但不能覆盖客户本人的评价，
 *   避免员工改写客户的打分。
 * - 评价记录评价时的工单负责人，用于按负责人统计；统计只含当前用户可见的工单。
 * - 每次评价写审计（ticket.rating）；评分 1–2 分时通知工单负责人跟进。
 * Ticket satisfaction ratings (#101, cf. Zoho Desk Happiness Rating).
 * - Customers rate their own resolved or closed tickets 1–5 with an optional comment in the portal; after a reopen and
 *   a new resolution they may rate again, overwriting the old rating. The portal shows only the customer's own rating.
 * - Service supervisors (sla.manage: admins, managers) may record phone follow-ups for visible resolved or closed
 *   tickets but never overwrite a customer's own rating, so staff cannot rewrite customer scores.
 * - Ratings keep the ticket owner at rating time for per-agent statistics; statistics cover visible tickets only.
 * - Each rating is audited (ticket.rating); a score of 1–2 notifies the ticket owner to follow up.
 */
import { z } from 'zod';
import { Prisma } from '@/generated/prisma/client';
import { NotificationType, TicketRatingSource, TicketStatus } from '@/generated/prisma/enums';
import { audit, by } from '../audit';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import { requirePermission, visible } from '../permissions';
import type { PortalContext } from '../portal-auth';
import { optionalText } from '../validation';

/** 评价 / a rating */
export const ratingSchema = z.strictObject({ score: z.number().int().min(1).max(5), comment: optionalText(1000) });
/** 统计查询 / statistics query */
export const csatQuerySchema = z
  .strictObject({ from: z.iso.date().optional(), to: z.iso.date().optional(), ownerId: z.uuid().optional() })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { message: 'range', path: ['to'] });

/** 可以评价的状态 / statuses that may be rated */
const RATABLE: TicketStatus[] = [TicketStatus.RESOLVED, TicketStatus.CLOSED];
/** 需要跟进的低分 / low scores that need a follow-up */
const LOW_SCORE = 2;

const ratingSelect = { score: true, comment: true, source: true, updatedAt: true } satisfies Prisma.TicketRatingSelect;

function notResolved(): never {
  throw new ApiError(409, 'CONFLICT', 'Only resolved or closed tickets can be rated', { ticket: ['not_resolved'] });
}

/** 按工单串行评价写入（客户与主管）/ serialise rating writes per ticket (customers and supervisors) */
async function lockRating(tx: Prisma.TransactionClient, ticketId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ticket_rating:' || ${ticketId}::text))`;
}

/** 低分时通知负责人 / notify the owner about a low score */
async function notifyLow(tx: Prisma.TransactionClient, org: string, ticket: { id: string; ownerId: string | null; ticketNumber: string; subject: string }, score: number, actorId: string | null) {
  if (score > LOW_SCORE || !ticket.ownerId || ticket.ownerId === actorId) return;
  const owner = await tx.user.findFirst({ where: { id: ticket.ownerId, organizationId: org, isActive: true }, select: { id: true } });
  if (owner) await tx.notification.create({ data: { organizationId: org, userId: owner.id, type: NotificationType.TICKET_RATING, actorId, ticketId: ticket.id, title: `${ticket.ticketNumber} ${ticket.subject}`.slice(0, 200) } });
}

/**
 * 客户在门户中评价自己的工单。
 * A customer rates their own ticket in the portal.
 * @throws ApiError 404 不是自己的工单 / not their ticket；409 未解决 / not resolved
 */
export async function rateMyTicket(ctx: PortalContext, id: string, input: z.infer<typeof ratingSchema>) {
  const org = ctx.organizationId;
  const ticket = await prisma.ticket.findFirst({ where: { id, organizationId: org, contactId: ctx.contactId }, select: { id: true, status: true, ownerId: true, ticketNumber: true, subject: true } });
  if (!ticket) throw notFound();
  if (!RATABLE.includes(ticket.status)) notResolved();
  return prisma.$transaction(async (tx) => {
    // 与主管录入使用同一把锁，避免并发时员工录入覆盖客户评价 / the same lock as staff entries, so a concurrent staff entry cannot overwrite the customer's rating
    await lockRating(tx, id);
    const before = await tx.ticketRating.findUnique({ where: { organizationId_ticketId: { organizationId: org, ticketId: id } }, select: { score: true, source: true } });
    const data = { score: input.score, comment: input.comment ?? null, source: TicketRatingSource.PORTAL, portalUserId: ctx.portalUserId, recordedById: null, ownerId: ticket.ownerId };
    const rating = await tx.ticketRating.upsert({ where: { organizationId_ticketId: { organizationId: org, ticketId: id } }, create: { organizationId: org, ticketId: id, ...data }, update: data, select: ratingSelect });
    await audit(tx, { organizationId: org, actorId: null, action: 'ticket.rating', entityType: 'ticket', entityId: id, changes: { via: 'portal', portalUserId: ctx.portalUserId, score: [before?.score ?? null, rating.score], hasComment: !!rating.comment }, meta: ctx.meta });
    await notifyLow(tx, org, ticket, rating.score, null);
    return rating;
  });
}

/**
 * 客户本人的评价（门户中显示）。
 * The customer's own rating (shown in the portal).
 */
export async function myRating(ctx: PortalContext, ticketId: string) {
  return prisma.ticketRating.findFirst({ where: { organizationId: ctx.organizationId, ticketId, source: TicketRatingSource.PORTAL }, select: ratingSelect });
}

/**
 * 服务主管录入回访结果。
 * A supervisor records a follow-up rating.
 * @throws ApiError 403 无权限 / no permission；404 不可见 / not visible；409 未解决或已有客户评价 / not resolved or rated by the customer
 */
export async function recordRating(ctx: AuthContext, id: string, input: z.infer<typeof ratingSchema>) {
  requirePermission(ctx, 'sla.manage');
  const org = ctx.organizationId;
  const ticket = await prisma.ticket.findFirst({ where: { id, ...visible(ctx) }, select: { id: true, status: true, ownerId: true, ticketNumber: true, subject: true } });
  if (!ticket) throw notFound();
  if (!RATABLE.includes(ticket.status)) notResolved();
  return prisma.$transaction(async (tx) => {
    await lockRating(tx, id);
    const before = await tx.ticketRating.findUnique({ where: { organizationId_ticketId: { organizationId: org, ticketId: id } }, select: { score: true, source: true } });
    if (before?.source === TicketRatingSource.PORTAL) throw new ApiError(409, 'CONFLICT', 'The customer has rated this ticket', { rating: ['customer'] });
    const data = { score: input.score, comment: input.comment ?? null, source: TicketRatingSource.STAFF, portalUserId: null, recordedById: ctx.userId, ownerId: ticket.ownerId };
    const rating = await tx.ticketRating.upsert({ where: { organizationId_ticketId: { organizationId: org, ticketId: id } }, create: { organizationId: org, ticketId: id, ...data }, update: data, select: ratingSelect });
    await audit(tx, { ...by(ctx), action: 'ticket.rating', entityType: 'ticket', entityId: id, changes: { via: 'staff', score: [before?.score ?? null, rating.score], hasComment: !!rating.comment } });
    await notifyLow(tx, org, ticket, rating.score, ctx.userId);
    return rating;
  });
}

/**
 * 满意度统计（只含可见工单；时间按评价时间，日期为 UTC）。
 * Satisfaction statistics (visible tickets only; by rating time, dates in UTC).
 */
export async function csatStats(ctx: AuthContext, query: z.infer<typeof csatQuerySchema>) {
  const where: Prisma.TicketRatingWhereInput = {
    organizationId: ctx.organizationId,
    ticket: visible(ctx),
    ...(query.ownerId ? { ownerId: query.ownerId } : {}),
    ...(query.from || query.to
      ? { updatedAt: { ...(query.from ? { gte: new Date(`${query.from}T00:00:00Z`) } : {}), ...(query.to ? { lt: new Date(new Date(`${query.to}T00:00:00Z`).getTime() + 86_400_000) } : {}) } }
      : {}),
  };
  const [byScore, byOwner, recent] = await Promise.all([
    prisma.ticketRating.groupBy({ by: ['score'], where, _count: { _all: true }, orderBy: { score: 'asc' } }),
    prisma.ticketRating.groupBy({ by: ['ownerId'], where, _count: { _all: true }, _avg: { score: true }, orderBy: { ownerId: 'asc' } }),
    prisma.ticketRating.findMany({
      where,
      select: { ...ratingSelect, ticket: { select: { id: true, ticketNumber: true, subject: true } }, owner: { select: { id: true, name: true } } },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      take: 20,
    }),
  ]);
  const distribution = [1, 2, 3, 4, 5].map((s) => byScore.find((r) => r.score === s)?._count._all ?? 0);
  const count = distribution.reduce((n, x) => n + x, 0);
  const sum = distribution.reduce((n, x, i) => n + x * (i + 1), 0);
  const names = new Map((await prisma.user.findMany({ where: { organizationId: ctx.organizationId, id: { in: byOwner.flatMap((r) => (r.ownerId ? [r.ownerId] : [])) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  return {
    count,
    // 平均分与满意率保留 1 位小数 / one decimal place for the average and the satisfied share
    average: count ? Math.round((sum / count) * 10) / 10 : null,
    satisfiedPercent: count ? Math.round(((distribution[3]! + distribution[4]!) / count) * 1000) / 10 : null,
    distribution,
    byOwner: byOwner
      .map((r) => ({ ownerId: r.ownerId, name: r.ownerId ? (names.get(r.ownerId) ?? null) : null, count: r._count._all, average: Math.round((r._avg.score ?? 0) * 10) / 10 }))
      .sort((a, b) => b.count - a.count),
    recent,
  };
}
