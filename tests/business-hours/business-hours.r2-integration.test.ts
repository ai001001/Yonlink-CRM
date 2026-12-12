/**
 * 工作时间与节假日 第二轮：集成测试（工单 SLA 开启“按工作时间计算”后，新建工单的处理期限跳过下班与节假日；改优先级
 * 按创建时间重算；关闭开关后按自然时间；修改工作时间后新工单按新设置；SLA 设置读取与审计包含该开关；演示数据）。
 * Business hours round 2: integration tests (with "business hours" on, new ticket due times skip closing time and
 * holidays; priority changes recompute from the creation time; switched off, calendar time applies; changed hours
 * apply to new tickets; the SLA read and audit include the switch; demo data).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as hoursRoute from '@/app/api/business-hours/route';
import * as holidays from '@/app/api/holidays/route';
import * as ticketItem from '@/app/api/tickets/[id]/route';
import * as tickets from '@/app/api/tickets/route';
import * as sla from '@/app/api/tickets/sla/route';
import { prisma } from '@/server/db';
import { seedDemo } from '../../prisma/seed-demo';
import { DEMO_BUSINESS_HOURS, DEMO_ORG_NAME } from '../../prisma/demo-data';
import { call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const sh = (s: string) => new Date(`${s}+08:00`).toISOString();
const putSla = (body: object = {}) => call(sla.PUT, { token: a.token, body: { enabled: true, urgentHours: 4, highHours: 24, mediumHours: 72, lowHours: 168, escalateToId: null, useBusinessHours: true, ...body }, method: 'PUT' });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});
afterEach(() => {
  vi.useRealTimers();
});

describe('business hours R2', () => {
  it('工单 SLA 按工作时间 / ticket SLA in business hours', async () => {
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
    expect((await putSla()).json).toMatchObject({ useBusinessHours: true });
    expect((await call(sla.GET, { token: a.token })).json.useBusinessHours).toBe(true);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: 'sla.update' } });
    expect((log.changes as { fields: Record<string, unknown> }).fields.useBusinessHours).toEqual([null, true]);

    // 只模拟 Date：周一 16:00（上海）新建 / fake Date only: created Monday 16:00 Shanghai
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(sh('2026-12-07T16:00:00')));
    const urgent = (await call(tickets.POST, { token: a.token, body: { accountId: acc.id, subject: '紧急', priority: 'URGENT' } })).json;
    // 4 个工作小时：周一 2 小时 + 周二 2 小时 / 4 business hours: 2 on Monday + 2 on Tuesday
    expect([urgent.dueAt, urgent.dueAuto]).toEqual([sh('2026-12-08T11:00:00'), true]);

    // 周二放假：顺延到周三 / Tuesday off: moves to Wednesday
    await call(holidays.POST, { token: a.token, body: { date: '2026-12-08', name: '临时休息' } });
    const second = (await call(tickets.POST, { token: a.token, body: { accountId: acc.id, subject: '又一个', priority: 'URGENT' } })).json;
    expect(second.dueAt).toBe(sh('2026-12-09T11:00:00'));

    // 改优先级：按创建时间重算（24 个工作小时 = 周一 2 + 周三 9 + 周四 9 + 周五 4）/ priority change recomputes from creation
    const high = (await call(ticketItem.PATCH, { token: a.token, params: { id: second.id }, body: { priority: 'HIGH' }, method: 'PATCH' })).json;
    expect(high.dueAt).toBe(sh('2026-12-11T13:00:00'));

    // 修改工作时间：每天 08:00–20:00，新工单按新设置 / changed hours apply to new tickets
    await call(hoursRoute.PUT, { token: a.token, body: { timezone: 'Asia/Shanghai', week: [...Array(5).fill({ start: '08:00', end: '20:00' }), null, null] }, method: 'PUT' });
    const third = (await call(tickets.POST, { token: a.token, body: { accountId: acc.id, subject: '第三个', priority: 'URGENT' } })).json;
    expect(third.dueAt).toBe(sh('2026-12-07T20:00:00'));

    // 关闭开关：按自然时间 / switched off: calendar time
    await putSla({ useBusinessHours: false });
    const plain = (await call(tickets.POST, { token: a.token, body: { accountId: acc.id, subject: '自然时间', priority: 'URGENT' } })).json;
    expect(plain.dueAt).toBe(sh('2026-12-07T20:00:00'));
    const plainHigh = (await call(tickets.POST, { token: a.token, body: { accountId: acc.id, subject: '自然时间高', priority: 'HIGH' } })).json;
    expect(plainHigh.dueAt).toBe(sh('2026-12-08T16:00:00'));
  });

  it('演示数据 / demo data', async () => {
    await seedDemo({ reset: true });
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const hours = await prisma.businessHours.findUniqueOrThrow({ where: { organizationId: org.id } });
    expect([hours.timezone, hours.week]).toEqual([DEMO_BUSINESS_HOURS.timezone, DEMO_BUSINESS_HOURS.week]);
    const rows = await prisma.holiday.findMany({ where: { organizationId: org.id }, orderBy: { date: 'asc' } });
    expect(rows.map((h) => [h.date.toISOString().slice(0, 10), h.name, h.kind, h.start])).toEqual(DEMO_BUSINESS_HOURS.holidays.map((h) => [h.date, h.name, h.kind, h.start]));
    expect(rows.every((h) => h.name.startsWith('【演示】'))).toBe(true);
  });
});
