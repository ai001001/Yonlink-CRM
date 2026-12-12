/**
 * 工作时间与节假日（#93，对标 Zoho 的 Business Hours 与 Holidays）。
 * - 工作时间：每组织一份，IANA 时区与周一到周日各天的上下班时间（休息日为空）；未设置时为周一到周五 09:00–18:00、
 *   Asia/Shanghai。所有登录用户可读；修改需 sla.manage（管理员、经理），写审计。
 * - 节假日：按日期的休息日（OFF）或调休上班日（WORKDAY，带上下班时间），每个日期一条，每组织最多 500 条。
 * - 计算：从某时刻起累计 N 个工作小时得到截止时间（按组织时区换算，跨夏令时正确）；整周都休息时退回按自然时间计算。
 *   工单 SLA 勾选“按工作时间计算”后，处理期限按此计算。
 * Business hours and holidays (#93, cf. Zoho Business Hours and Holidays).
 * - Business hours: one per organization, an IANA time zone and Monday–Sunday opening hours (null = closed); without
 *   a row it is Monday–Friday 09:00–18:00 in Asia/Shanghai. Everyone may read; changes need sla.manage (admins,
 *   managers) and are audited.
 * - Holidays: per date, a day off (OFF) or a make-up workday (WORKDAY, with hours); one per date, at most 500 per
 *   organization.
 * - Calculation: the time after N business hours from a moment (converted in the organization's time zone, DST-safe);
 *   when the whole week is closed it falls back to calendar hours. Ticket SLAs with "business hours" use it.
 */
import { z } from 'zod';
import { Prisma } from '@/generated/prisma/client';
import { audit, by } from '../audit';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import { requirePermission } from '../permissions';
import { requiredText } from '../validation';

/** 每组织最多节假日数 / max holidays per organization */
export const MAX_HOLIDAYS = 500;
/** 默认工作时间：周一到周五 09:00–18:00 / default: Monday–Friday 09:00–18:00 */
export const DEFAULT_WEEK: (Window | null)[] = [...Array(5).fill({ start: '09:00', end: '18:00' }), null, null];
export const DEFAULT_TIMEZONE = 'Asia/Shanghai';

/** 一天的上下班时间 / one day's hours */
export interface Window {
  start: string;
  end: string;
}

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'time');
const endTime = z.string().regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/, 'time');
const window = z.strictObject({ start: time, end: endTime }).refine((w) => w.start < w.end, { message: 'end_before_start', path: ['end'] });

/** 是否为有效的 IANA 时区 / whether a string is a valid IANA time zone */
function validZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** 保存工作时间 / save business hours */
export const businessHoursSchema = z.strictObject({
  timezone: z.string().trim().min(1).max(64).refine(validZone, { message: 'invalid_timezone' }),
  week: z.array(window.nullable()).length(7),
});
/** 新建节假日 / create a holiday */
export const holidayCreateSchema = z
  .strictObject({
    date: z.iso.date(),
    name: requiredText(50),
    kind: z.enum(['OFF', 'WORKDAY']).default('OFF'),
    start: time.optional(),
    end: endTime.optional(),
  })
  .superRefine((v, c) => {
    if (v.kind === 'WORKDAY' && (!v.start || !v.end)) c.addIssue({ code: 'custom', path: ['start'], message: 'required' });
    if (v.kind === 'OFF' && (v.start || v.end)) c.addIssue({ code: 'custom', path: ['start'], message: 'not_allowed' });
    if (v.start && v.end && v.start >= v.end) c.addIssue({ code: 'custom', path: ['end'], message: 'end_before_start' });
  });
/** 节假日列表（按年）/ holiday list (by year) */
export const holidayListSchema = z.strictObject({ year: z.coerce.number().int().min(2000).max(2100).optional() });

/** 日历：计算用 / calendar for calculations */
export interface Calendar {
  timezone: string;
  week: (Window | null)[];
  /** 日期（YYYY-MM-DD）→ 休息（null）或调休上班时间 / date → closed (null) or make-up hours */
  holidays: Map<string, Window | null>;
}

/**
 * 读取工作时间（未设置时为默认值）。
 * Read business hours (defaults when unset).
 */
export async function getBusinessHours(ctx: AuthContext) {
  const row = await prisma.businessHours.findUnique({ where: { organizationId: ctx.organizationId } });
  return { configured: !!row, timezone: row?.timezone ?? DEFAULT_TIMEZONE, week: (row?.week as (Window | null)[] | undefined) ?? DEFAULT_WEEK, updatedAt: row?.updatedAt ?? null };
}

/**
 * 保存工作时间（需 sla.manage）。
 * Save business hours (sla.manage).
 */
export async function saveBusinessHours(ctx: AuthContext, input: z.infer<typeof businessHoursSchema>) {
  requirePermission(ctx, 'sla.manage');
  await prisma.$transaction(async (tx) => {
    const before = await tx.businessHours.findUnique({ where: { organizationId: ctx.organizationId } });
    const data = { timezone: input.timezone, week: input.week as Prisma.InputJsonValue, updatedById: ctx.userId };
    await tx.businessHours.upsert({ where: { organizationId: ctx.organizationId }, create: { organizationId: ctx.organizationId, ...data }, update: data });
    await audit(tx, { ...by(ctx), action: 'sla.business_hours', entityType: 'sla', entityId: ctx.organizationId, changes: { before: before ? { timezone: before.timezone, week: before.week } : null, after: { timezone: input.timezone, week: input.week } } });
  });
  return getBusinessHours(ctx);
}

const holidaySelect = { id: true, date: true, name: true, kind: true, start: true, end: true } satisfies Prisma.HolidaySelect;
const present = (h: { id: string; date: Date; name: string; kind: string; start: string | null; end: string | null }) => ({ ...h, date: h.date.toISOString().slice(0, 10) });

/**
 * 节假日列表（日期升序，可按年筛选）。
 * Holidays in date order (optionally one year).
 */
export async function listHolidays(ctx: AuthContext, query: z.infer<typeof holidayListSchema>) {
  const range = query.year ? { gte: new Date(`${query.year}-01-01T00:00:00Z`), lt: new Date(`${query.year + 1}-01-01T00:00:00Z`) } : undefined;
  const rows = await prisma.holiday.findMany({ where: { organizationId: ctx.organizationId, ...(range ? { date: range } : {}) }, select: holidaySelect, orderBy: { date: 'asc' } });
  return { items: rows.map(present), max: MAX_HOLIDAYS };
}

/**
 * 新建节假日（需 sla.manage；同一日期只能有一条）。
 * Create a holiday (sla.manage; one per date).
 * @throws ApiError 409 日期已存在或超过上限 / date taken or over the limit
 */
export async function createHoliday(ctx: AuthContext, input: z.infer<typeof holidayCreateSchema>) {
  requirePermission(ctx, 'sla.manage');
  if ((await prisma.holiday.count({ where: { organizationId: ctx.organizationId } })) >= MAX_HOLIDAYS) throw new ApiError(409, 'CONFLICT', 'Too many holidays', { holidays: ['limit'] });
  try {
    return await prisma.$transaction(async (tx) => {
      const h = await tx.holiday.create({ data: { organizationId: ctx.organizationId, date: new Date(`${input.date}T00:00:00Z`), name: input.name, kind: input.kind, start: input.start ?? null, end: input.end ?? null }, select: holidaySelect });
      await audit(tx, { ...by(ctx), action: 'sla.holiday_create', entityType: 'sla', entityId: ctx.organizationId, changes: { after: present(h) } });
      return present(h);
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ApiError(409, 'CONFLICT', 'Date already set', { date: ['taken'] });
    throw err;
  }
}

/**
 * 删除节假日（需 sla.manage）。
 * Delete a holiday (sla.manage).
 */
export async function deleteHoliday(ctx: AuthContext, id: string): Promise<void> {
  requirePermission(ctx, 'sla.manage');
  const h = await prisma.holiday.findFirst({ where: { id, organizationId: ctx.organizationId }, select: holidaySelect });
  if (!h) throw notFound();
  await prisma.$transaction(async (tx) => {
    await tx.holiday.delete({ where: { id } });
    await audit(tx, { ...by(ctx), action: 'sla.holiday_delete', entityType: 'sla', entityId: ctx.organizationId, changes: { before: present(h) } });
  });
}

/**
 * 读取计算用日历（从给定日期起的节假日）。
 * Load the calendar for calculations (holidays from the given date on).
 */
export async function loadCalendar(db: Prisma.TransactionClient | typeof prisma, organizationId: string, from: Date = new Date()): Promise<Calendar> {
  const [row, holidays] = await Promise.all([
    db.businessHours.findUnique({ where: { organizationId } }),
    db.holiday.findMany({ where: { organizationId, date: { gte: new Date(from.getTime() - 2 * 86_400_000) } }, select: { date: true, kind: true, start: true, end: true }, orderBy: { date: 'asc' }, take: MAX_HOLIDAYS }),
  ]);
  return {
    timezone: row?.timezone ?? DEFAULT_TIMEZONE,
    week: (row?.week as (Window | null)[] | undefined) ?? DEFAULT_WEEK,
    holidays: new Map(holidays.map((h) => [h.date.toISOString().slice(0, 10), h.kind === 'WORKDAY' && h.start && h.end ? { start: h.start, end: h.end } : null])),
  };
}

/** 某时刻在时区中的年月日时分 / wall-clock parts of an instant in a zone */
function parts(instant: number, tz: string) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(new Date(instant)).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour), mi: Number(p.minute), s: Number(p.second) };
}

/** 时区相对 UTC 的偏移（毫秒）/ the zone's offset from UTC (ms) at an instant */
function offset(instant: number, tz: string): number {
  const p = parts(instant, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(instant / 1000) * 1000;
}

/**
 * 时区中的某日某时对应的 UTC 时刻（夏令时跳过的时刻按偏移后的时间）。
 * The UTC instant of a wall-clock date and time in a zone (skipped DST times resolve after the shift).
 */
export function zonedInstant(date: string, hm: string, tz: string): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [h, mi] = hm.split(':').map(Number) as [number, number];
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const first = guess - offset(guess, tz);
  return guess - offset(first, tz);
}

/** 日期加天数（YYYY-MM-DD）/ add days to a date string */
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** 某日的工作时段（节假日优先）/ a date's window (holidays first) */
function windowOn(cal: Calendar, date: string): Window | null {
  if (cal.holidays.has(date)) return cal.holidays.get(date) ?? null;
  const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7; // 周一为 0 / Monday = 0
  return cal.week[weekday] ?? null;
}

/**
 * 从某时刻起累计若干工作小时后的时刻；整周都休息时按自然时间计算。
 * The instant after the given business hours from a moment; calendar hours when the whole week is closed.
 */
export function addBusinessHours(cal: Calendar, from: Date, hours: number): Date {
  let remaining = hours * 3_600_000;
  if (remaining <= 0) return from;
  if (!cal.week.some(Boolean) && ![...cal.holidays.values()].some(Boolean)) return new Date(from.getTime() + remaining);
  const p = parts(from.getTime(), cal.timezone);
  let date = `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
  // 最多向后找约 10 年，防止异常配置导致死循环 / search up to ~10 years to stay safe with odd setups
  for (let i = 0; i < 3660; i++, date = addDays(date, 1)) {
    const w = windowOn(cal, date);
    if (!w) continue;
    const start = Math.max(zonedInstant(date, w.start, cal.timezone), from.getTime());
    const end = zonedInstant(date, w.end, cal.timezone);
    if (end <= start) continue;
    if (remaining <= end - start) return new Date(start + remaining);
    remaining -= end - start;
  }
  return new Date(from.getTime() + hours * 3_600_000);
}
