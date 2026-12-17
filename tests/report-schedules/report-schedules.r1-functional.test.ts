/**
 * 定时报表 第一轮：功能测试（下一次运行时间：每天、每周、每月、时区与夏令时；新建、修改、删除与审计；校验与权限：未共享报表
 * 只能发给创建人、收件人须为启用用户、每报表最多 5 个；运行：按收件人可见范围生成快照与通知、推进下一次时间、停用收件人
 * 跳过、只保留最近 10 份；立即发送不改变下一次时间；快照只有收件人可以查看）。
 * Scheduled reports round 1: functional tests (next run: daily, weekly, monthly, time zones and DST; create, update,
 * delete with audit; checks and permissions: unshared reports go to the creator only, recipients must be active, at
 * most 5 per report; running: snapshots and notifications within each recipient's scope, the next run advances,
 * inactive recipients are skipped, only the latest 10 are kept; send-now keeps the next run; only the recipient may view a
 * snapshot).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as reports from '@/app/api/custom-reports/route';
import * as deals from '@/app/api/deals/route';
import * as runNow from '@/app/api/report-schedules/[id]/run/route';
import * as scheduleItem from '@/app/api/report-schedules/[id]/route';
import * as schedules from '@/app/api/report-schedules/route';
import * as snapshotItem from '@/app/api/report-snapshots/[id]/route';
import * as snapshots from '@/app/api/report-snapshots/route';
import * as userItem from '@/app/api/admin/users/[id]/route';
import { prisma } from '@/server/db';
import { nextRunAt, sweepReportSchedules } from '@/server/modules/report-schedules';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
let mgr: Awaited<ReturnType<typeof addUser>>;
let rep: Awaited<ReturnType<typeof addUser>>;
const def = { entity: 'DEAL', groupBy: { field: 'stage' }, chart: 'NONE' };
const weekly = { frequency: 'WEEKLY', hour: 8, weekday: 1, timezone: 'Asia/Shanghai' };
const newReport = async (name: string, token: string, shared = false) => (await call(reports.POST, { token, body: { name, ...def, shared } })).json as { id: string };
const create = (body: object, token = mgr.token) => call(schedules.POST, { token, body: { ...weekly, ...body } });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
  mgr = await addUser(a.org.id, 'MANAGER', 'mgr');
  rep = await addUser(a.org.id, 'SALES', 'rep');
});

describe('report schedules R1', () => {
  it('下一次运行时间 / next run time', () => {
    const base = { hour: 8, weekday: null, monthDay: null, timezone: 'Asia/Shanghai' } as const;
    // 2026-12-17 是周四；上海 08:00 = UTC 00:00 / 2026-12-17 is a Thursday; 08:00 Shanghai = 00:00 UTC
    const thu = new Date('2026-12-17T03:00:00Z');
    expect(nextRunAt({ ...base, frequency: 'DAILY' }, thu).toISOString()).toBe('2026-12-18T00:00:00.000Z');
    expect(nextRunAt({ ...base, frequency: 'DAILY' }, new Date('2026-12-16T23:59:00Z')).toISOString()).toBe('2026-12-17T00:00:00.000Z');
    expect(nextRunAt({ ...base, frequency: 'WEEKLY', weekday: 1 }, thu).toISOString()).toBe('2026-12-21T00:00:00.000Z');
    expect(nextRunAt({ ...base, frequency: 'WEEKLY', weekday: 4 }, thu).toISOString()).toBe('2026-12-24T00:00:00.000Z');
    expect(nextRunAt({ ...base, frequency: 'MONTHLY', monthDay: 17 }, thu).toISOString()).toBe('2027-01-17T00:00:00.000Z');
    expect(nextRunAt({ ...base, frequency: 'MONTHLY', monthDay: 28 }, thu).toISOString()).toBe('2026-12-28T00:00:00.000Z');
    // 纽约夏令时前后 / New York across DST
    const ny = { ...base, timezone: 'America/New_York', frequency: 'DAILY' } as const;
    expect(nextRunAt(ny, new Date('2027-03-13T20:00:00Z')).toISOString()).toBe('2027-03-14T12:00:00.000Z');
    expect(nextRunAt(ny, new Date('2027-01-10T20:00:00Z')).toISOString()).toBe('2027-01-11T13:00:00.000Z');
  });

  it('增删改、校验与权限 / CRUD, checks and permissions', async () => {
    const shared = await newReport('共享报表', mgr.token, true);
    const priv = await newReport('私有报表', mgr.token);
    const r = await create({ reportId: shared.id, recipientIds: [mgr.user.id, rep.user.id] });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ frequency: 'WEEKLY', hour: 8, weekday: 1, monthDay: null, isActive: true });
    expect(r.json.recipients.map((x: { id: string }) => x.id).sort()).toEqual([mgr.user.id, rep.user.id].sort());
    expect(new Date(r.json.nextRunAt).getTime()).toBeGreaterThan(Date.now());
    // 修改：改为每天 / update to daily
    const u = await call(scheduleItem.PUT, { token: mgr.token, params: { id: r.json.id }, body: { frequency: 'DAILY', hour: 18, timezone: 'UTC', recipientIds: [mgr.user.id], isActive: false }, method: 'PUT' });
    expect(u.json).toMatchObject({ frequency: 'DAILY', hour: 18, weekday: null, isActive: false });
    // 未共享报表只能发给创建人 / unshared reports go to the creator only
    expect((await create({ reportId: priv.id, recipientIds: [rep.user.id] })).json.error.details).toEqual({ recipientIds: ['not_shared'] });
    expect((await create({ reportId: priv.id, recipientIds: [mgr.user.id] })).status).toBe(201);
    // 别人的私有报表：看不到 404；共享报表：销售没有 view.share 不能设置 / others' private: 404; shared: reps lack view.share
    expect((await create({ reportId: priv.id, recipientIds: [rep.user.id] }, rep.token)).status).toBe(404);
    expect((await create({ reportId: shared.id, recipientIds: [rep.user.id] }, rep.token)).status).toBe(403);
    expect((await call(schedules.GET, { token: rep.token, query: { reportId: shared.id } })).json.canEdit).toBe(false);
    // 校验 / validation
    const b = await createTenant('B');
    for (const body of [
      { reportId: shared.id, recipientIds: [] },
      { reportId: shared.id, recipientIds: [mgr.user.id, mgr.user.id] },
      { reportId: shared.id, recipientIds: [mgr.user.id], hour: 24 },
      { reportId: shared.id, recipientIds: [mgr.user.id], weekday: null },
      { reportId: shared.id, recipientIds: [mgr.user.id], frequency: 'MONTHLY', weekday: null, monthDay: 29 },
      { reportId: shared.id, recipientIds: [mgr.user.id], frequency: 'DAILY' },
      { reportId: shared.id, recipientIds: [mgr.user.id], timezone: 'Mars/Base' },
      { reportId: shared.id, recipientIds: [mgr.user.id], email: 'x@example.com' },
    ]) expect((await create(body)).status).toBe(400);
    expect((await create({ reportId: shared.id, recipientIds: [b.user.id] })).json.error.details).toEqual({ recipientIds: ['invalid_user'] });
    // 上限 / limit
    for (let i = 0; i < 4; i++) await create({ reportId: shared.id, recipientIds: [mgr.user.id] });
    expect((await create({ reportId: shared.id, recipientIds: [mgr.user.id] })).json.error.details).toEqual({ schedules: ['limit'] });
    // 删除与审计 / delete and audit
    expect((await call(scheduleItem.DELETE, { token: mgr.token, params: { id: r.json.id }, method: 'DELETE' })).status).toBe(204);
    const actions = (await prisma.auditLog.findMany({ where: { action: { startsWith: 'report.schedule' } }, orderBy: { createdAt: 'asc' } })).map((x) => x.action);
    expect(actions.slice(0, 2)).toEqual(['report.schedule.create', 'report.schedule.update']);
    expect(actions.at(-1)).toBe('report.schedule.delete');
  });

  it('运行与查看 / running and viewing', async () => {
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
    await call(deals.POST, { token: a.token, body: { name: '经理的', accountId: acc.id, amount: '100', ownerId: mgr.user.id } });
    await call(deals.POST, { token: a.token, body: { name: '销售的', accountId: acc.id, amount: '50', ownerId: rep.user.id } });
    const report = await newReport('阶段分布', mgr.token, true);
    const s = (await create({ reportId: report.id, recipientIds: [mgr.user.id, rep.user.id] })).json;
    // 未到期不运行 / not due yet
    expect((await sweepReportSchedules()).schedules).toBe(0);
    const due = new Date(new Date(s.nextRunAt).getTime() + 60_000);
    const r = await sweepReportSchedules(due);
    expect(r).toMatchObject({ schedules: 1, snapshots: 2, skipped: 0, failures: [] });
    // 下一次推进一周 / the next run moves a week on
    const after = await prisma.reportSchedule.findUniqueOrThrow({ where: { id: s.id } });
    expect(after.nextRunAt.getTime() - new Date(s.nextRunAt).getTime()).toBe(7 * 86_400_000);
    expect(after.lastRunAt?.toISOString()).toBe(due.toISOString());
    // 再次运行同一时刻不重复 / running again at the same instant does nothing
    expect((await sweepReportSchedules(due)).schedules).toBe(0);
    // 按收件人可见范围 / within each recipient's scope
    const mine = (await call(snapshots.GET, { token: rep.token })).json;
    expect(mine).toHaveLength(1);
    const repSnap = (await call(snapshotItem.GET, { token: rep.token, params: { id: mine[0].id } })).json;
    expect(repSnap.result.result.totals.count).toBe(1);
    const mgrSnap = (await call(snapshots.GET, { token: mgr.token })).json;
    expect((await call(snapshotItem.GET, { token: mgr.token, params: { id: mgrSnap[0].id } })).json.result.result.totals.count).toBe(2);
    // 只有收件人可以查看 / recipients only
    expect((await call(snapshotItem.GET, { token: a.token, params: { id: mine[0].id } })).status).toBe(404);
    // 通知 / notifications
    expect(await prisma.notification.count({ where: { type: 'REPORT_READY', userId: rep.user.id, reportSnapshotId: mine[0].id } })).toBe(1);
    // 立即发送：生成快照但不改变下一次时间；销售不能立即发送 / send now: snapshots without moving the next run; reps cannot
    const before = (await prisma.reportSchedule.findUniqueOrThrow({ where: { id: s.id } })).nextRunAt;
    expect((await call(runNow.POST, { token: mgr.token, params: { id: s.id } })).json).toEqual({ snapshots: 2, skipped: 0 });
    expect((await prisma.reportSchedule.findUniqueOrThrow({ where: { id: s.id } })).nextRunAt).toEqual(before);
    expect((await call(runNow.POST, { token: rep.token, params: { id: s.id } })).status).toBe(403);
    expect(await prisma.auditLog.count({ where: { action: 'report.schedule.run' } })).toBe(1);
    // 停用的收件人跳过 / inactive recipients are skipped
    await call(userItem.PATCH, { token: a.token, params: { id: rep.user.id }, body: { isActive: false }, method: 'PATCH' });
    expect(await sweepReportSchedules(new Date(after.nextRunAt.getTime() + 60_000))).toMatchObject({ snapshots: 1, skipped: 1 });
    // 只保留最近 10 份 / only the latest 10 are kept
    let at = (await prisma.reportSchedule.findUniqueOrThrow({ where: { id: s.id } })).nextRunAt;
    for (let i = 0; i < 11; i++) {
      await sweepReportSchedules(new Date(at.getTime() + 60_000));
      at = (await prisma.reportSchedule.findUniqueOrThrow({ where: { id: s.id } })).nextRunAt;
    }
    expect(await prisma.reportSnapshot.count({ where: { scheduleId: s.id, userId: mgr.user.id } })).toBe(10);
    expect(await prisma.notification.count({ where: { type: 'REPORT_READY', userId: mgr.user.id } })).toBe(10);
  });
});
