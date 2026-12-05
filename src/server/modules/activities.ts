/**
 * 跟进记录（电话/会议/拜访/任务）应用服务。
 * 重复跟进（#77，对标 Zoho 的重复任务）：
 * - 可设置每隔 N 天、周、月、年重复（须有截止时间），以及在某日期之后或再生成 N 次后结束。
 * - 一次跟进变为已完成时，自动生成下一次（截止时间按间隔推后；按月、按年时日期超出当月天数取月末，系列按首次的
 *   日期对齐，不会逐月漂移；时间按 UTC 计算）。类型、主题、内容、负责人与关联记录相同，系列 ID 相同。
 * - 每次跟进最多生成一次下一次：取消完成后再完成不会重复生成；并发完成由行锁串行。
 * - 负责人已停用时，下一次分配给完成的人。生成写审计（注明来自重复）并通知负责人。
 * - 改为不重复即停止系列；删除某一次不影响已生成的其他次。
 * Activities (call / meeting / visit / task) application service. Recurring activities (#77, cf. Zoho recurring
 * tasks): repeat every N days, weeks, months or years (a due time is required), ending after a date or after N more
 * occurrences. When an occurrence becomes completed the next one is created (due time moved by the interval; monthly
 * and yearly dates past the month's end clamp to its last day and stay aligned to the first occurrence's day, so they
 * never drift; UTC arithmetic), with the same type, subject, content, owner, related records and series id. Each
 * occurrence generates at most one next: un-completing and completing again does not duplicate, and concurrent
 * completions serialize on the row lock. An inactive owner hands the next occurrence to the completer. Generation is
 * audited (marked as recurrence) and notifies the owner. Setting "no repeat" stops the series; deleting an occurrence
 * leaves other generated ones.
 */
import { z } from 'zod';
import type { Prisma } from '@/generated/prisma/client';
import { randomUUID } from 'node:crypto';
import { ActivityRecurrence, ActivityType } from '@/generated/prisma/enums';
import { audit, by, diff, snapshot } from '../audit';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { assertCanDelete, assertCanUpdate, assertOwnerAssignable, requirePermission, visible } from '../permissions';
import { ApiError, notFound } from '../errors';
import { assertOption } from './picklists';
import { notifyAssigned, withdrawReminders } from './notifications';
import { containsText, listQuery, optionalText, optionalUuid, requiredText, resolveOwner, type Page } from '../validation';

const activityFields = {
  type: z.enum(ActivityType),
  subject: requiredText(200),
  content: optionalText(10000),
  dueAt: z.iso
    .datetime({ offset: true })
    .nullish()
    .transform((v) => (v ? new Date(v) : null)),
  completed: z.boolean().default(false),
  accountId: optionalUuid,
  leadId: optionalUuid,
  dealId: optionalUuid,
  ownerId: optionalUuid.optional(),
  /** 重复频率（为空不重复）/ recurrence frequency (null = none) */
  recurFreq: z.enum(ActivityRecurrence).nullish(),
  /** 间隔（默认 1）/ interval (default 1) */
  recurInterval: z.number().int().min(1).max(99).nullish(),
  /** 结束日期（YYYY-MM-DD）/ end date */
  recurUntil: z.iso.date().nullish(),
  /** 再生成的次数 / occurrences still to generate */
  recurRemaining: z.number().int().min(0).max(999).nullish(),
};

/** 重复设置（新建或修改后的结果）/ the recurrence settings after a create or update */
interface Recurrence {
  recurFreq: ActivityRecurrence | null;
  recurInterval: number | null;
  recurUntil: Date | null;
  recurRemaining: number | null;
}

/**
 * 整理并校验重复设置：须有截止时间；结束日期与次数二选一；结束日期不早于截止日期；不重复时清空其余字段。
 * Normalize and validate recurrence: a due time is required; an end date or a count, not both; the end date is not
 * before the due date; "no repeat" clears the other fields.
 * @throws ApiError 400 字段级错误 / field errors
 */
function recurrenceOf(v: { recurFreq?: ActivityRecurrence | null; recurInterval?: number | null; recurUntil?: string | null; recurRemaining?: number | null }, dueAt: Date | null): Recurrence {
  if (!v.recurFreq) return { recurFreq: null, recurInterval: null, recurUntil: null, recurRemaining: null };
  const errors: Record<string, string[]> = {};
  if (!dueAt) errors.dueAt = ['required_for_recurrence'];
  if (v.recurUntil && v.recurRemaining !== null && v.recurRemaining !== undefined) errors.recurUntil = ['until_or_count'];
  if (v.recurUntil && dueAt && v.recurUntil < dueAt.toISOString().slice(0, 10)) errors.recurUntil = ['before_due'];
  if (Object.keys(errors).length) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid recurrence', errors);
  return { recurFreq: v.recurFreq, recurInterval: v.recurInterval ?? 1, recurUntil: v.recurUntil ? new Date(`${v.recurUntil}T00:00:00Z`) : null, recurRemaining: v.recurRemaining ?? null };
}

/** 新建跟进记录 / Create activity */
export const activityCreateSchema = z.strictObject(activityFields);

/** 更新跟进记录 / Update activity */
export const activityUpdateSchema = z.strictObject({ ...activityFields, completed: z.boolean() }).partial();

/** 跟进记录列表查询 / Activity list query */
export const activityListSchema = listQuery.extend({
  type: z.enum(ActivityType).optional(),
  completed: z.enum(['true', 'false']).optional(),
  accountId: z.uuid().optional(),
  leadId: z.uuid().optional(),
  dealId: z.uuid().optional(),
  ownerId: z.uuid().optional(),
  /** createdAt：最新优先；dueAt：截止时间升序（无截止时间排后）/ newest first, or due date ascending */
  sort: z.enum(['createdAt', 'dueAt']).default('createdAt'),
});

/** 返回时附带的关联信息 / Related data included in responses */
export const activityInclude = {
  owner: { select: { id: true, name: true } },
  account: { select: { id: true, name: true } },
  lead: { select: { id: true, name: true } },
  deal: { select: { id: true, name: true } },
} satisfies Prisma.ActivityInclude;

/**
 * 校验关联的客户/线索/商机均属于当前组织。
 * Ensure the related account / lead / deal belong to the current organization.
 */
export async function assertRelated(
  ctx: AuthContext,
  ids: { accountId?: string | null; leadId?: string | null; dealId?: string | null },
): Promise<void> {
  // 关联对象必须对当前用户可见 / related records must be visible to the user
  const scope = visible(ctx);
  const errors: Record<string, string[]> = {};
  const [account, lead, deal] = await Promise.all([
    ids.accountId ? prisma.account.count({ where: { id: ids.accountId, ...scope } }) : 1,
    ids.leadId ? prisma.lead.count({ where: { id: ids.leadId, ...scope } }) : 1,
    ids.dealId ? prisma.deal.count({ where: { id: ids.dealId, ...scope } }) : 1,
  ]);
  if (!account) errors.accountId = ['Account not found'];
  if (!lead) errors.leadId = ['Lead not found'];
  if (!deal) errors.dealId = ['Deal not found'];
  if (Object.keys(errors).length) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid related record', errors);
}

/**
 * 列表与导出共用的查询条件（可见范围 + 筛选 + 搜索）。
 * Query conditions shared by the list and the export (visibility + filters + search).
 */
export function activityWhere(ctx: AuthContext, query: Omit<z.infer<typeof activityListSchema>, 'page' | 'pageSize'>): Prisma.ActivityWhereInput {
  // 可见范围必须用 AND 组合，不能被 ownerId 筛选覆盖 / visibility is ANDed so the ownerId filter cannot override it
  const where: Prisma.ActivityWhereInput = {
    AND: [
      visible(ctx),
      {
        type: query.type,
        completed: query.completed === undefined ? undefined : query.completed === 'true',
        accountId: query.accountId,
        leadId: query.leadId,
        dealId: query.dealId,
        ownerId: query.ownerId,
      },
    ],
  };
  if (query.q) {
    const c = containsText(query.q);
    where.OR = [{ subject: c }, { content: c }];
  }
  return where;
}

/**
 * 分页查询跟进记录（默认最新优先，可按截止时间排序）。
 * List activities with pagination (newest first by default, or by due date).
 */
export async function listActivities(ctx: AuthContext, query: z.infer<typeof activityListSchema>): Promise<Page<unknown>> {
  const where = activityWhere(ctx, query);
  const [items, total] = await prisma.$transaction([
    prisma.activity.findMany({
      where,
      include: activityInclude,
      orderBy:
        query.sort === 'dueAt'
          ? [{ dueAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'desc' }, { id: 'asc' }]
          : [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
    prisma.activity.count({ where }),
  ]);
  return { items, total, page: query.page, pageSize: query.pageSize };
}

/** 日历最长范围（月视图 6 周 = 42 天，另留 1 天应对夏令时）/ longest calendar range: 6 weeks + 1 day for DST */
const CALENDAR_MAX_MS = 43 * 86_400_000;
/** 日历单次最多返回条数 / maximum items per calendar request */
export const CALENDAR_LIMIT = 1000;

/** 日历查询：按截止时间范围 [from, to) / Calendar query by due-time range [from, to) */
export const activityCalendarSchema = z
  .strictObject({
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }),
    type: z.enum(ActivityType).optional(),
    completed: z.enum(['true', 'false']).optional(),
    ownerId: z.uuid().optional(),
  })
  .superRefine((v, c) => {
    const span = new Date(v.to).getTime() - new Date(v.from).getTime();
    if (span <= 0) c.addIssue({ code: 'custom', path: ['to'], message: 'to must be after from' });
    else if (span > CALENDAR_MAX_MS) c.addIssue({ code: 'custom', path: ['to'], message: 'Range too long' });
  });

/**
 * 日历：截止时间在 [from, to) 内的跟进（遵循可见范围），按截止时间升序；超过上限时标记 truncated。
 * Calendar: visible activities due within [from, to), ascending by due time; `truncated` when over the limit.
 */
export async function listCalendar(ctx: AuthContext, query: z.infer<typeof activityCalendarSchema>) {
  const items = await prisma.activity.findMany({
    where: {
      AND: [
        visible(ctx),
        {
          dueAt: { gte: new Date(query.from), lt: new Date(query.to) },
          type: query.type,
          completed: query.completed === undefined ? undefined : query.completed === 'true',
          ownerId: query.ownerId,
        },
      ],
    },
    include: activityInclude,
    orderBy: [{ dueAt: 'asc' }, { id: 'asc' }],
    take: CALENDAR_LIMIT + 1,
  });
  return { items: items.slice(0, CALENDAR_LIMIT), truncated: items.length > CALENDAR_LIMIT };
}

/**
 * 新建跟进记录；负责人默认当前用户；已完成时记录完成时间。
 * Create an activity; owner defaults to me; completed activities get completedAt.
 */
export async function createActivity(ctx: AuthContext, input: z.infer<typeof activityCreateSchema>) {
  const { ownerId, recurFreq, recurInterval, recurUntil, recurRemaining, ...data } = input;
  const recurrence = recurrenceOf({ recurFreq, recurInterval, recurUntil, recurRemaining }, data.dueAt);
  requirePermission(ctx, 'record.create');
  // 类型须为启用的选项 / the type must be active
  await assertOption(ctx.organizationId, 'ACTIVITY_TYPE', input.type, null, 'type');
  assertOwnerAssignable(ctx, ownerId);
  await assertRelated(ctx, data);
  const owner = await resolveOwner(ctx.organizationId, ownerId, ctx.userId);
  return prisma.$transaction(async (tx) => {
    const id = randomUUID();
    const activity = await tx.activity.create({
      data: { ...data, ...recurrence, id, seriesId: recurrence.recurFreq ? id : null, organizationId: ctx.organizationId, ownerId: owner, completedAt: data.completed ? new Date() : null },
      include: activityInclude,
    });
    await audit(tx, { ...by(ctx), action: 'activity.create', entityType: 'activity', entityId: activity.id, changes: { after: snapshot('activity', activity) } });
    await notifyAssigned(tx, ctx, { entity: 'activity', id: activity.id }, activity.subject, activity.ownerId, null);
    // 新建即为已完成的重复跟进：立即生成下一次 / a recurring activity created as completed generates its next occurrence at once
    if (activity.completed && (await generateNext(tx, ctx, activity))) return tx.activity.findUniqueOrThrow({ where: { id }, include: activityInclude });
    return activity;
  });
}

/**
 * 跟进记录详情；跨组织返回 404。
 * Activity detail; cross-organization access yields 404.
 */
export async function getActivity(ctx: AuthContext, id: string) {
  const activity = await prisma.activity.findFirst({ where: { id, ...visible(ctx) }, include: activityInclude });
  if (!activity) throw notFound();
  return activity;
}

/**
 * 更新跟进记录；完成状态变化时同步完成时间。
 * Update an activity; completedAt follows changes of the completed flag.
 */
export async function updateActivity(ctx: AuthContext, id: string, input: z.infer<typeof activityUpdateSchema>) {
  const current = await getActivity(ctx, id);
  assertCanUpdate(ctx, current);
  await assertOption(ctx.organizationId, 'ACTIVITY_TYPE', input.type, current.type, 'type');
  const { ownerId, recurFreq, recurInterval, recurUntil, recurRemaining, ...data } = input;
  assertOwnerAssignable(ctx, ownerId, current.ownerId);
  await assertRelated(ctx, data);
  // 重复设置：未提交时保留现有设置，但须与（可能修改的）截止时间相符 / recurrence: kept when not sent, but must fit the (possibly changed) due time
  const touched = recurFreq !== undefined || recurInterval !== undefined || recurUntil !== undefined || recurRemaining !== undefined;
  const dueAt = data.dueAt !== undefined ? data.dueAt : current.dueAt;
  const recurrence = touched
    ? recurrenceOf({ recurFreq: recurFreq === undefined ? current.recurFreq : recurFreq, recurInterval: recurInterval === undefined ? current.recurInterval : recurInterval, recurUntil: recurUntil === undefined ? (current.recurUntil?.toISOString().slice(0, 10) ?? null) : recurUntil, recurRemaining: recurRemaining === undefined ? current.recurRemaining : recurRemaining }, dueAt)
    : current.recurFreq && !dueAt
      ? recurrenceOf({ recurFreq: current.recurFreq }, null)
      : null;
  let completedAt = current.completedAt;
  if (data.completed === true && !current.completed) completedAt = new Date();
  if (data.completed === false) completedAt = null;
  const owner = await resolveOwner(ctx.organizationId, ownerId, current.ownerId);
  return prisma.$transaction(async (tx) => {
    let activity = await tx.activity.update({
      where: { id: current.id },
      data: { ...data, ...(recurrence ?? {}), ...(recurrence?.recurFreq && !current.seriesId ? { seriesId: current.id } : {}), completedAt, ownerId: owner },
      include: activityInclude,
    });
    // 完成、改期、改负责人后旧提醒失效 / old reminders are stale after completion, rescheduling or reassignment
    if (activity.completed !== current.completed || activity.ownerId !== current.ownerId || activity.dueAt?.getTime() !== current.dueAt?.getTime()) {
      await withdrawReminders(tx, ctx.organizationId, activity.id);
    }
    await notifyAssigned(tx, ctx, { entity: 'activity', id: activity.id }, activity.subject, activity.ownerId, current.ownerId);
    const fields = diff('activity', current, activity);
    if (Object.keys(fields).length) {
      await audit(tx, { ...by(ctx), action: 'activity.update', entityType: 'activity', entityId: activity.id, changes: { fields } });
    }
    // 变为已完成：生成下一次 / became completed: generate the next occurrence
    if (activity.completed && !current.completed && (await generateNext(tx, ctx, activity))) activity = await tx.activity.findUniqueOrThrow({ where: { id: activity.id }, include: activityInclude });
    return activity;
  });
}

/**
 * 删除跟进记录。
 * Delete an activity.
 */
export async function deleteActivity(ctx: AuthContext, id: string): Promise<void> {
  assertCanDelete(ctx);
  await prisma.$transaction(async (tx) => {
    const activity = await tx.activity.findFirst({ where: { id, ...visible(ctx) } });
    if (!activity) throw notFound();
    await tx.activity.delete({ where: { id } });
    await audit(tx, { ...by(ctx), action: 'activity.delete', entityType: 'activity', entityId: id, changes: { before: snapshot('activity', activity) } });
  });
}

type RelationField = 'accountId' | 'leadId' | 'dealId';

/**
 * 删除客户/线索/商机前调用：同时关联其他对象的跟进记录只解除该关联而保留，
 * 其余仅关联该记录的跟进随外键级联删除。
 * Call before deleting an account / lead / deal: activities that also reference another
 * record are kept and only unlinked; activities referencing just this record cascade.
 * @param tx 事务客户端 / transaction client
 * @param organizationId 当前组织 / current organization
 * @param field 关联字段 / relation field
 * @param id 将被删除的记录 / record being deleted
 */
export async function detachSharedActivities(
  tx: Prisma.TransactionClient,
  organizationId: string,
  field: RelationField,
  id: string,
): Promise<void> {
  const others = (['accountId', 'leadId', 'dealId'] as const).filter((f) => f !== field);
  await tx.activity.updateMany({
    where: { organizationId, [field]: id, OR: others.map((f) => ({ [f]: { not: null } })) },
    data: { [field]: null },
  });
}

/** 每月天数（UTC）/ days in a month (UTC) */
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

/**
 * 计算下一次的截止时间：按天、周直接相加；按月、年取对齐日（系列首次的日期），超出当月天数取月末。时间保持不变（UTC）。
 * The next due time: days and weeks add directly; months and years use the anchor day (the series' first date),
 * clamped to the month's last day. The time of day is kept (UTC).
 */
export function nextDue(due: Date, freq: ActivityRecurrence, interval: number, anchorDay = due.getUTCDate()): Date {
  if (freq === ActivityRecurrence.DAILY || freq === ActivityRecurrence.WEEKLY) return new Date(due.getTime() + (freq === ActivityRecurrence.DAILY ? 1 : 7) * interval * 86_400_000);
  const months = freq === ActivityRecurrence.MONTHLY ? interval : interval * 12;
  const total = due.getUTCFullYear() * 12 + due.getUTCMonth() + months;
  const y = Math.floor(total / 12);
  const m = total % 12;
  return new Date(Date.UTC(y, m, Math.min(anchorDay, daysIn(y, m)), due.getUTCHours(), due.getUTCMinutes(), due.getUTCSeconds(), due.getUTCMilliseconds()));
}

/**
 * 为刚完成的重复跟进生成下一次（在完成的事务内调用；已生成过、次数用完或超过结束日期时不生成）。
 * Generate the next occurrence of a just-completed recurring activity (inside the completing transaction; nothing when
 * already generated, out of occurrences or past the end date).
 * @returns 是否生成 / whether one was generated
 */
async function generateNext(tx: Prisma.TransactionClient, ctx: AuthContext, a: Prisma.ActivityGetPayload<object>): Promise<boolean> {
  if (!a.recurFreq || !a.recurInterval || !a.dueAt || a.recurNextId || a.recurRemaining === 0) return false;
  // 按系列首次的日期对齐（按月、按年）/ align to the series' first date (monthly and yearly)
  const first = a.seriesId && a.seriesId !== a.id ? await tx.activity.findFirst({ where: { id: a.seriesId, organizationId: a.organizationId }, select: { dueAt: true } }) : null;
  const due = nextDue(a.dueAt, a.recurFreq, a.recurInterval, (first?.dueAt ?? a.dueAt).getUTCDate());
  if (a.recurUntil && due.toISOString().slice(0, 10) > a.recurUntil.toISOString().slice(0, 10)) return false;
  const ownerActive = a.ownerId ? await tx.user.count({ where: { id: a.ownerId, organizationId: a.organizationId, isActive: true } }) : 0;
  const id = randomUUID();
  const next = await tx.activity.create({
    data: {
      id,
      organizationId: a.organizationId,
      type: a.type,
      subject: a.subject,
      content: a.content,
      dueAt: due,
      ownerId: ownerActive ? a.ownerId : ctx.userId,
      accountId: a.accountId,
      leadId: a.leadId,
      dealId: a.dealId,
      recurFreq: a.recurFreq,
      recurInterval: a.recurInterval,
      recurUntil: a.recurUntil,
      recurRemaining: a.recurRemaining === null ? null : a.recurRemaining - 1,
      seriesId: a.seriesId ?? a.id,
    },
    include: activityInclude,
  });
  await tx.activity.update({ where: { id: a.id }, data: { recurNextId: id } });
  await audit(tx, { ...by(ctx), action: 'activity.create', entityType: 'activity', entityId: id, changes: { after: snapshot('activity', next), via: 'activity.recurrence', from: a.id } });
  await notifyAssigned(tx, ctx, { entity: 'activity', id }, next.subject, next.ownerId, null);
  return true;
}
