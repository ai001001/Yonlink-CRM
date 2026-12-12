/**
 * 工作时间与节假日 第一轮：功能测试（工作小时累计：当天内、跨下班到次日、跨周末、节假日跳过、调休上班、下班后提交从
 * 次日开始、整周休息时按自然时间、夏令时时区；工作时间与节假日的维护、校验、权限、审计、上限与租户隔离）。
 * Business hours round 1: functional tests (business-hour counting: within a day, across closing to the next day,
 * across weekends, skipping holidays, make-up workdays, after-hours starts, calendar fallback for a closed week, a DST
 * zone; maintenance, validation, permissions, audit, limits and tenant isolation for hours and holidays).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as hoursRoute from '@/app/api/business-hours/route';
import * as holidayItem from '@/app/api/holidays/[id]/route';
import * as holidays from '@/app/api/holidays/route';
import { addBusinessHours, DEFAULT_WEEK, type Calendar } from '@/server/modules/business-hours';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

/** 上海时间（UTC+8）转 UTC / Shanghai wall time to UTC */
const sh = (s: string) => new Date(`${s}+08:00`);
const cal = (over: Partial<Calendar> = {}): Calendar => ({ timezone: 'Asia/Shanghai', week: DEFAULT_WEEK, holidays: new Map(), ...over });
const iso = (d: Date) => d.toISOString();

describe('business hours R1 calculation', () => {
  it('工作小时累计 / counting business hours', () => {
    // 2026-12-07 是周一 / 2026-12-07 is a Monday
    expect(iso(addBusinessHours(cal(), sh('2026-12-07T10:00:00'), 4))).toBe(iso(sh('2026-12-07T14:00:00')));
    // 跨下班：周一 16:00 + 4 小时 = 周二 11:00 / across closing
    expect(iso(addBusinessHours(cal(), sh('2026-12-07T16:00:00'), 4))).toBe(iso(sh('2026-12-08T11:00:00')));
    // 跨周末：周五 17:00 + 2 小时 = 周一 10:00 / across the weekend
    expect(iso(addBusinessHours(cal(), sh('2026-12-11T17:00:00'), 2))).toBe(iso(sh('2026-12-14T10:00:00')));
    // 下班后与周末提交从下一个工作日开始 / after hours and weekends start on the next working day
    expect(iso(addBusinessHours(cal(), sh('2026-12-07T20:00:00'), 1))).toBe(iso(sh('2026-12-08T10:00:00')));
    expect(iso(addBusinessHours(cal(), sh('2026-12-12T12:00:00'), 9))).toBe(iso(sh('2026-12-14T18:00:00')));
    // 上班前提交从上班开始 / before opening starts at opening
    expect(iso(addBusinessHours(cal(), sh('2026-12-07T07:00:00'), 1))).toBe(iso(sh('2026-12-07T10:00:00')));
    // 72 小时 = 8 个工作日 / 72 hours = 8 working days
    expect(iso(addBusinessHours(cal(), sh('2026-12-07T09:00:00'), 72))).toBe(iso(sh('2026-12-16T18:00:00')));
  });

  it('节假日与调休 / holidays and make-up workdays', () => {
    // 周二放假：周一 17:00 + 2 小时 = 周三 10:00 / Tuesday off
    const off = cal({ holidays: new Map([['2026-12-08', null]]) });
    expect(iso(addBusinessHours(off, sh('2026-12-07T17:00:00'), 2))).toBe(iso(sh('2026-12-09T10:00:00')));
    // 周六调休上班 10:00–16:00：周五 17:00 + 3 小时 = 周六 12:00 / Saturday make-up workday
    const workday = cal({ holidays: new Map([['2026-12-12', { start: '10:00', end: '16:00' }]]) });
    expect(iso(addBusinessHours(workday, sh('2026-12-11T17:00:00'), 3))).toBe(iso(sh('2026-12-12T12:00:00')));
    // 整周休息、没有调休：按自然时间 / a closed week without make-up days: calendar time
    const closed = cal({ week: [null, null, null, null, null, null, null] });
    expect(iso(addBusinessHours(closed, sh('2026-12-07T10:00:00'), 5))).toBe(iso(sh('2026-12-07T15:00:00')));
    // 全天上班（00:00–24:00）等于自然时间 / round-the-clock equals calendar time
    const allDay = cal({ week: Array(7).fill({ start: '00:00', end: '24:00' }) });
    expect(iso(addBusinessHours(allDay, sh('2026-12-07T22:30:00'), 3))).toBe(iso(sh('2026-12-08T01:30:00')));
  });

  it('夏令时时区 / a DST zone', () => {
    // 纽约 2027-03-14（周日）进入夏令时：周五 17:00 EST + 2 小时 = 周一 10:00 EDT / New York DST starts on Sunday 2027-03-14
    const ny = cal({ timezone: 'America/New_York' });
    expect(iso(addBusinessHours(ny, new Date('2027-03-12T17:00:00-05:00'), 2))).toBe(iso(new Date('2027-03-15T10:00:00-04:00')));
  });
});

describe('business hours R1 maintenance', () => {
  let a: Awaited<ReturnType<typeof createTenant>>;
  beforeEach(async () => {
    await resetDb();
    a = await createTenant('A');
  });

  it('工作时间与节假日维护 / maintaining hours and holidays', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const mgr = await addUser(a.org.id, 'MANAGER', 'mgr');
    // 默认值；所有人可读 / defaults; everyone reads
    expect((await call(hoursRoute.GET, { token: rep.token })).json).toMatchObject({ configured: false, timezone: 'Asia/Shanghai', week: DEFAULT_WEEK });
    const put = (body: object, token = a.token) => call(hoursRoute.PUT, { token, body, method: 'PUT' });
    const week = [...DEFAULT_WEEK.slice(0, 5), { start: '09:00', end: '12:00' }, null];
    expect((await put({ timezone: 'Asia/Shanghai', week }, rep.token)).status).toBe(403);
    expect((await put({ timezone: 'Mars/Base', week })).json.error.details).toMatchObject({ timezone: expect.any(Array) });
    expect((await put({ timezone: 'Asia/Shanghai', week: week.slice(0, 6) })).status).toBe(400);
    expect((await put({ timezone: 'Asia/Shanghai', week: [{ start: '18:00', end: '09:00' }, ...week.slice(1)] })).status).toBe(400);
    expect((await put({ timezone: 'Asia/Shanghai', week: [{ start: '25:00', end: '26:00' }, ...week.slice(1)] })).status).toBe(400);
    const saved = await put({ timezone: 'Asia/Tokyo', week }, mgr.token);
    expect(saved.json).toMatchObject({ configured: true, timezone: 'Asia/Tokyo', week });

    // 节假日 / holidays
    const post = (body: object, token = a.token) => call(holidays.POST, { token, body });
    expect((await post({ date: '2027-01-01', name: '元旦' }, rep.token)).status).toBe(403);
    const ny = await post({ date: '2027-01-01', name: '元旦' });
    expect(ny.json).toMatchObject({ date: '2027-01-01', name: '元旦', kind: 'OFF', start: null, end: null });
    expect((await post({ date: '2027-01-01', name: '重复' })).json.error.details).toEqual({ date: ['taken'] });
    expect((await post({ date: '2027-02-06', name: '调休', kind: 'WORKDAY' })).status).toBe(400);
    expect((await post({ date: '2027-02-06', name: '调休', kind: 'OFF', start: '09:00', end: '18:00' })).status).toBe(400);
    expect((await post({ date: '2027-02-31', name: '无效日期' })).status).toBe(400);
    const wd = await post({ date: '2027-02-06', name: '春节调休', kind: 'WORKDAY', start: '09:00', end: '18:00' });
    expect(wd.status).toBe(201);
    await post({ date: '2026-10-01', name: '国庆' });
    expect((await call(holidays.GET, { token: rep.token, query: { year: '2027' } })).json.items.map((h: { date: string }) => h.date)).toEqual(['2027-01-01', '2027-02-06']);
    expect((await call(holidayItem.DELETE, { token: rep.token, params: { id: ny.json.id }, method: 'DELETE' })).status).toBe(403);

    // 租户隔离 / tenant isolation
    const b = await createTenant('B');
    expect((await call(holidays.GET, { token: b.token })).json.items).toEqual([]);
    expect((await call(holidayItem.DELETE, { token: b.token, params: { id: ny.json.id }, method: 'DELETE' })).status).toBe(404);
    expect((await call(holidayItem.DELETE, { token: a.token, params: { id: ny.json.id }, method: 'DELETE' })).status).toBe(204);

    // 审计 / audit
    const actions = (await prisma.auditLog.findMany({ where: { entityType: 'sla' }, orderBy: { createdAt: 'asc' } })).map((l) => l.action);
    expect(actions).toEqual(['sla.business_hours', 'sla.holiday_create', 'sla.holiday_create', 'sla.holiday_create', 'sla.holiday_delete']);

    // 上限 500 / limit of 500
    await prisma.holiday.createMany({ data: Array.from({ length: 498 }, (_, i) => ({ organizationId: a.org.id, date: new Date(Date.UTC(2030, 0, 1) + i * 86_400_000), name: `假${i}` })) });
    expect((await post({ date: '2029-05-01', name: '超出' })).json.error.details).toEqual({ holidays: ['limit'] });
  });
});
