/**
 * 定时报表（#104，参考 Zoho CRM Schedule Reports）：按日、周或月在指定时区的整点运行已保存的自定义报表，
 * 为每位收件人按其本人的可见范围生成结果快照，并发送站内通知（不发邮件，邮件集成暂缓）。
 * - 设置：报表的创建人，或对共享报表有 view.share 的用户；每个报表最多 5 个定时任务，每个任务 1–20 位收件人。
 *   未共享的报表只能发给创建人自己（别人本来看不到这个报表）。收件人须为本组织启用的用户。增删改写审计。
 * - 运行：由定时任务（workflow-sweep，每 15 分钟）调用 sweepReportSchedules。到期的任务加行锁（SKIP LOCKED）后逐个
 *   收件人以其身份运行报表（结果按收件人的可见范围与字段权限），保存快照（每人每个任务保留最近 10 份）并通知；
 *   停用的收件人、报表已不可见或用到其隐藏字段的收件人跳过（其他收件人照常）。错过多次时只补跑一次，然后按规则计算下一次。
 * - 立即发送：可设置定时任务的人可以立即运行一次，不改变下一次运行时间，写审计。
 * - 查看：快照只有收件人本人能看；快照同时保存运行时的报表定义，之后修改报表不影响已生成的结果。
 * Scheduled reports (#104, cf. Zoho CRM Schedule Reports): run a saved custom report daily, weekly or monthly at a
 * whole hour in a time zone, saving a result snapshot per recipient within that recipient's own visibility and sending
 * an in-app notification (no email; email integration is on hold).
 * - Setup: the report's creator, or a view.share holder for shared reports; at most 5 schedules per report and 1–20
 *   recipients each. Unshared reports may only go to their creator (others cannot see them). Recipients are active
 *   users of the organization. Audited.
 * - Running: the timer job (workflow-sweep, every 15 minutes) calls sweepReportSchedules. Due schedules are row-locked
 *   (SKIP LOCKED); the report runs as each recipient (their visibility and field security), a snapshot is saved (the
 *   latest 10 per recipient and schedule are kept) and a notification sent; inactive recipients, and those who can no longer see the report or for whom it uses
 *   hidden fields, are skipped (others proceed). Missed
 *   runs are caught up once, then the next run follows the rule.
 * - Send now: those who may edit a schedule can run it once at once; the next run is unchanged; audited.
 * - Viewing: only the recipient may view a snapshot; it keeps the definition as run, so later report edits do not
 *   change past results.
 */
import { z } from 'zod';
import { NotificationType, Prisma, ReportFrequency } from '@/generated/prisma/client';
import { audit, by } from '../audit';
import { contextForUser, type AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import { can } from '../permissions';
import { zonedInstant } from './business-hours';
import { definitionOf, getReport, runDefinition, type Saved } from './custom-reports';

/** 每个报表最多定时任务数 / max schedules per report */
export const MAX_SCHEDULES = 5;
/** 每人每个任务保留的快照数 / snapshots kept per recipient and schedule */
export const KEEP_SNAPSHOTS = 10;
/** 快照中保留的明细行数 / detail rows kept in a snapshot */
const SNAPSHOT_ROWS = 100;

/** 是否为有效时区 / whether a time zone is valid */
function validZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const fields = {
  frequency: z.enum(ReportFrequency),
  hour: z.number().int().min(0).max(23),
  weekday: z.number().int().min(1).max(7).nullish().transform((v) => v ?? null),
  monthDay: z.number().int().min(1).max(28).nullish().transform((v) => v ?? null),
  timezone: z.string().trim().min(1).max(60).refine(validZone, 'invalid_timezone').default('Asia/Shanghai'),
  recipientIds: z
    .array(z.uuid())
    .min(1)
    .max(20)
    .refine((v) => new Set(v).size === v.length, 'duplicate'),
  isActive: z.boolean().default(true),
};
/** 频率与星期、日期必须匹配 / the frequency must match the weekday and day */
const matchFrequency = (v: { frequency: ReportFrequency; weekday: number | null; monthDay: number | null }, ctx: z.RefinementCtx) => {
  if (v.frequency === 'WEEKLY' && (v.weekday === null || v.monthDay !== null)) ctx.addIssue({ code: 'custom', path: ['weekday'], message: 'weekday_required' });
  if (v.frequency === 'MONTHLY' && (v.monthDay === null || v.weekday !== null)) ctx.addIssue({ code: 'custom', path: ['monthDay'], message: 'month_day_required' });
  if (v.frequency === 'DAILY' && (v.weekday !== null || v.monthDay !== null)) ctx.addIssue({ code: 'custom', path: ['frequency'], message: 'daily_no_day' });
};
/** 新建 / create */
export const scheduleCreateSchema = z.strictObject({ reportId: z.uuid(), ...fields }).superRefine(matchFrequency);
/** 修改（整体替换设置，报表不可改）/ update (replaces the settings; the report is fixed) */
export const scheduleUpdateSchema = z.strictObject({ ...fields }).superRefine(matchFrequency);
/** 列表 / list */
export const scheduleListSchema = z.strictObject({ reportId: z.uuid() });

const select = {
  id: true,
  reportId: true,
  frequency: true,
  hour: true,
  weekday: true,
  monthDay: true,
  timezone: true,
  isActive: true,
  nextRunAt: true,
  lastRunAt: true,
  recipients: { select: { user: { select: { id: true, name: true, isActive: true } } } },
} satisfies Prisma.ReportScheduleSelect;
type Row = Prisma.ReportScheduleGetPayload<{ select: typeof select }>;
const shape = (r: Row) => ({ ...r, recipients: r.recipients.map((x) => x.user) });
const snap = (r: Row) => ({ frequency: r.frequency, hour: r.hour, weekday: r.weekday, monthDay: r.monthDay, timezone: r.timezone, isActive: r.isActive, recipientIds: r.recipients.map((x) => x.user.id).sort() });

/** 时区中的日期（YYYY-MM-DD）与星期（1=周一）/ the local date and weekday (1 = Monday) in a zone */
function localDay(instant: number, tz: string): { date: string; weekday: number; day: number } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' }).formatToParts(new Date(instant)).map((x) => [x.type, x.value]));
  const weekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday!) + 1;
  return { date: `${p.year}-${p.month}-${p.day}`, weekday, day: Number(p.day) };
}

/**
 * 下一次运行时间（严格晚于 after）。
 * The next run time, strictly after `after`.
 */
export function nextRunAt(s: { frequency: ReportFrequency; hour: number; weekday: number | null; monthDay: number | null; timezone: string }, after: Date): Date {
  const hm = `${String(s.hour).padStart(2, '0')}:00`;
  // 逐日检查最多 62 天（每月任务最多跨两个月）/ check day by day for up to 62 days (monthly spans at most two months)
  for (let i = 0; i <= 62; i++) {
    const day = localDay(after.getTime() + i * 86_400_000, s.timezone);
    const fits = s.frequency === 'DAILY' || (s.frequency === 'WEEKLY' && day.weekday === s.weekday) || (s.frequency === 'MONTHLY' && day.day === s.monthDay);
    if (!fits) continue;
    const at = zonedInstant(day.date, hm, s.timezone);
    if (at > after.getTime()) return new Date(at);
  }
  throw new Error('No next run found');
}

/** 当前用户能否为报表设置定时任务 / whether the user may schedule the report */
function assertCanSchedule(ctx: AuthContext, report: Saved) {
  if (report.ownerId === ctx.userId) return;
  if (report.shared && can(ctx, 'view.share')) return;
  throw new ApiError(403, 'FORBIDDEN', 'Permission denied', { report: ['creator_only'] });
}

/** 校验收件人 / validate recipients */
async function assertRecipients(tx: Prisma.TransactionClient, ctx: AuthContext, report: Saved, ids: string[], keep: string[] = []) {
  if (!report.shared && ids.some((id) => id !== report.ownerId)) throw new ApiError(400, 'VALIDATION_ERROR', 'Unshared reports go to their creator only', { recipientIds: ['not_shared'] });
  const users = await tx.user.findMany({ where: { organizationId: ctx.organizationId, id: { in: ids } }, select: { id: true, isActive: true } });
  // 新加的收件人须为启用用户；已有的停用收件人可以保留（运行时跳过）/ new recipients must be active; inactive existing ones may stay (skipped when running)
  const ok = new Set(users.filter((u) => u.isActive || keep.includes(u.id)).map((u) => u.id));
  if (ids.some((id) => !ok.has(id))) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid recipients', { recipientIds: ['invalid_user'] });
}

/**
 * 报表的定时任务（能看到报表的人都可查看）。
 * A report's schedules (anyone who can see the report).
 */
export async function listSchedules(ctx: AuthContext, query: z.infer<typeof scheduleListSchema>) {
  const report = await getReport(ctx, query.reportId);
  const rows = await prisma.reportSchedule.findMany({ where: { organizationId: ctx.organizationId, reportId: report.id }, select, orderBy: { createdAt: 'asc' } });
  return { canEdit: report.ownerId === ctx.userId || (report.shared && can(ctx, 'view.share')), items: rows.map(shape) };
}

/**
 * 新建定时任务。
 * Create a schedule.
 */
export async function createSchedule(ctx: AuthContext, input: z.infer<typeof scheduleCreateSchema>, now = new Date()) {
  const report = await getReport(ctx, input.reportId);
  assertCanSchedule(ctx, report);
  const { recipientIds, reportId, ...settings } = input;
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('report_schedules:' || ${reportId}::text))`;
    if ((await tx.reportSchedule.count({ where: { organizationId: ctx.organizationId, reportId } })) >= MAX_SCHEDULES) throw new ApiError(409, 'CONFLICT', 'Too many schedules', { schedules: ['limit'] });
    await assertRecipients(tx, ctx, report, recipientIds);
    const created = await tx.reportSchedule.create({ data: { ...settings, organizationId: ctx.organizationId, reportId, createdById: ctx.userId, nextRunAt: nextRunAt(settings, now) }, select: { id: true } });
    await tx.reportScheduleRecipient.createMany({ data: recipientIds.map((userId) => ({ organizationId: ctx.organizationId, scheduleId: created.id, userId })) });
    const row = await tx.reportSchedule.findUniqueOrThrow({ where: { id: created.id }, select });
    await audit(tx, { ...by(ctx), action: 'report.schedule.create', entityType: 'report', entityId: reportId, changes: { scheduleId: row.id, after: snap(row) } });
    return shape(row);
  });
}

/** 读取可修改的定时任务 / load a schedule the user may change */
async function requireSchedule(ctx: AuthContext, id: string) {
  const row = await prisma.reportSchedule.findFirst({ where: { id, organizationId: ctx.organizationId }, select: { ...select, reportId: true } });
  if (!row) throw notFound();
  const report = await getReport(ctx, row.reportId).catch(() => {
    throw notFound();
  });
  assertCanSchedule(ctx, report);
  return { row, report };
}

/**
 * 修改定时任务（重新计算下一次运行时间）。
 * Update a schedule (the next run is recomputed).
 */
export async function updateSchedule(ctx: AuthContext, id: string, input: z.infer<typeof scheduleUpdateSchema>, now = new Date()) {
  const { row: current, report } = await requireSchedule(ctx, id);
  const { recipientIds, ...settings } = input;
  return prisma.$transaction(async (tx) => {
    await assertRecipients(tx, ctx, report, recipientIds, current.recipients.map((r) => r.user.id));
    await tx.reportScheduleRecipient.deleteMany({ where: { scheduleId: id } });
    await tx.reportScheduleRecipient.createMany({ data: recipientIds.map((userId) => ({ organizationId: ctx.organizationId, scheduleId: id, userId })) });
    const row = await tx.reportSchedule.update({ where: { id }, data: { ...settings, nextRunAt: nextRunAt(settings, now) }, select });
    await audit(tx, { ...by(ctx), action: 'report.schedule.update', entityType: 'report', entityId: report.id, changes: { scheduleId: id, before: snap(current), after: snap(row) } });
    return shape(row);
  });
}

/**
 * 删除定时任务（已生成的快照保留）。
 * Delete a schedule (existing snapshots stay).
 */
export async function deleteSchedule(ctx: AuthContext, id: string): Promise<void> {
  const { row, report } = await requireSchedule(ctx, id);
  await prisma.$transaction(async (tx) => {
    await tx.reportSchedule.delete({ where: { id } });
    await audit(tx, { ...by(ctx), action: 'report.schedule.delete', entityType: 'report', entityId: report.id, changes: { scheduleId: id, before: snap(row) } });
  });
}

/** 一次运行的计数 / counts of one run */
interface RunCounts {
  snapshots: number;
  skipped: number;
}

/**
 * 运行一个定时任务（为每位收件人生成快照并通知）。
 * Run one schedule (a snapshot and a notification per recipient).
 */
async function runSchedule(tx: Prisma.TransactionClient, id: string, now: Date): Promise<RunCounts> {
  const counts: RunCounts = { snapshots: 0, skipped: 0 };
  const s = await tx.reportSchedule.findUniqueOrThrow({ where: { id }, include: { report: true, recipients: { select: { userId: true } } } });
  const def = definitionOf(s.report);
  for (const { userId } of s.recipients) {
    const ctx = await contextForUser(s.organizationId, userId);
    // 停用的收件人、看不到报表的收件人跳过 / skip inactive recipients and those who cannot see the report
    if (!ctx || (!s.report.shared && s.report.ownerId !== userId)) {
      counts.skipped++;
      continue;
    }
    // 报表用到收件人看不到的字段时（403）只跳过该收件人 / skip only this recipient when the report uses fields hidden from them (403)
    let run;
    try {
      run = await runDefinition(ctx, def, { page: 1, pageSize: SNAPSHOT_ROWS }, now);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
        counts.skipped++;
        continue;
      }
      throw err;
    }
    const snapshot = await tx.reportSnapshot.create({ data: { organizationId: s.organizationId, scheduleId: s.id, reportId: s.reportId, userId, reportName: s.report.name, result: JSON.parse(JSON.stringify({ definition: def, result: run })) as Prisma.InputJsonValue }, select: { id: true } });
    await tx.notification.create({ data: { organizationId: s.organizationId, userId, type: NotificationType.REPORT_READY, reportSnapshotId: snapshot.id, title: s.report.name.slice(0, 200) } });
    // 只保留最近的快照（旧快照的通知一并删除）/ keep the latest snapshots (old ones take their notifications along)
    const old = await tx.reportSnapshot.findMany({ where: { scheduleId: s.id, userId }, select: { id: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: KEEP_SNAPSHOTS });
    if (old.length) await tx.reportSnapshot.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
    counts.snapshots++;
  }
  return counts;
}

/**
 * 运行到期的定时任务。
 * Run the due schedules.
 */
export async function sweepReportSchedules(now = new Date()): Promise<{ schedules: number; snapshots: number; skipped: number; failures: { scheduleId: string; error: string }[] }> {
  const result = { schedules: 0, snapshots: 0, skipped: 0, failures: [] as { scheduleId: string; error: string }[] };
  const due = await prisma.reportSchedule.findMany({ where: { isActive: true, nextRunAt: { lte: now } }, select: { id: true }, orderBy: { nextRunAt: 'asc' }, take: 200 });
  for (const { id } of due) {
    try {
      await prisma.$transaction(
        async (tx) => {
          // 其他进程正在处理时跳过 / skip when another process is handling it
          const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id::text FROM report_schedules WHERE id = ${id}::uuid AND is_active AND next_run_at <= ${now} FOR UPDATE SKIP LOCKED`;
          if (!locked.length) return;
          result.schedules++;
          const c = await runSchedule(tx, id, now);
          result.snapshots += c.snapshots;
          result.skipped += c.skipped;
          const s = await tx.reportSchedule.findUniqueOrThrow({ where: { id }, select: { frequency: true, hour: true, weekday: true, monthDay: true, timezone: true } });
          await tx.reportSchedule.update({ where: { id }, data: { lastRunAt: now, nextRunAt: nextRunAt(s, now) } });
        },
        { timeout: 120_000 },
      );
    } catch (err) {
      result.failures.push({ scheduleId: id, error: (err as Error).message });
    }
  }
  return result;
}

/**
 * 立即发送一次（不改变下一次运行时间；与定时运行使用同一把行锁）。
 * Send once now (the next run is unchanged; shares the row lock with timed runs).
 */
export async function runScheduleNow(ctx: AuthContext, id: string, now = new Date()): Promise<RunCounts> {
  const { report } = await requireSchedule(ctx, id);
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM report_schedules WHERE id = ${id}::uuid FOR UPDATE`;
      const c = await runSchedule(tx, id, now);
      await tx.reportSchedule.update({ where: { id }, data: { lastRunAt: now } });
      await audit(tx, { ...by(ctx), action: 'report.schedule.run', entityType: 'report', entityId: report.id, changes: { scheduleId: id, ...c } });
      return c;
    },
    { timeout: 120_000 },
  );
}

/**
 * 当前用户收到的快照（最新在前）。
 * The user's snapshots, newest first.
 */
export async function listMySnapshots(ctx: AuthContext) {
  return prisma.reportSnapshot.findMany({ where: { organizationId: ctx.organizationId, userId: ctx.userId }, select: { id: true, reportId: true, reportName: true, createdAt: true }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 50 });
}

/**
 * 查看自己的一份快照。
 * View one of the user's snapshots.
 * @throws ApiError 404 不是自己的快照 / not the user's snapshot
 */
export async function getSnapshot(ctx: AuthContext, id: string) {
  const s = await prisma.reportSnapshot.findFirst({ where: { id, organizationId: ctx.organizationId, userId: ctx.userId }, select: { id: true, reportId: true, reportName: true, result: true, createdAt: true } });
  if (!s) throw notFound();
  return s;
}
