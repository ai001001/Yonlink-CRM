/**
 * 定时报表 第二轮：集成测试（报表用到收件人被隐藏的字段时只跳过该收件人；报表取消共享后非创建人收件人跳过；删除报表时定时任务、快照与通知
 * 一并删除，删除定时任务时快照保留；两个定时任务进程同时运行只生成一次；演示数据）。
 * Scheduled reports round 2: integration tests (recipients for whom the report uses hidden fields are skipped alone; after unsharing,
 * recipients other than the creator are skipped; deleting a report removes its schedules, snapshots and notifications
 * while deleting a schedule keeps snapshots; two concurrent sweeps produce one run; demo data).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { DEMO_ORG_NAME } from '../../prisma/demo-data';
import { seedDemo } from '../../prisma/seed-demo';
import * as accounts from '@/app/api/accounts/route';
import * as reportItem from '@/app/api/custom-reports/[id]/route';
import * as reports from '@/app/api/custom-reports/route';
import * as deals from '@/app/api/deals/route';
import * as fieldPerms from '@/app/api/field-permissions/route';
import * as leads from '@/app/api/leads/route';
import * as scheduleItem from '@/app/api/report-schedules/[id]/route';
import * as schedules from '@/app/api/report-schedules/route';
import { prisma } from '@/server/db';
import { sweepReportSchedules } from '@/server/modules/report-schedules';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
let mgr: Awaited<ReturnType<typeof addUser>>;
let rep: Awaited<ReturnType<typeof addUser>>;
const weekly = { frequency: 'WEEKLY', hour: 8, weekday: 1, timezone: 'Asia/Shanghai' };

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
  mgr = await addUser(a.org.id, 'MANAGER', 'mgr');
  rep = await addUser(a.org.id, 'SALES', 'rep');
  const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
  await call(deals.POST, { token: a.token, body: { name: '销售的', accountId: acc.id, amount: '50', ownerId: rep.user.id, description: '内部说明' } });
});

/** 新建报表与定时任务，返回到期时刻 / create a report and a schedule; returns the due instant */
async function setup(body: object, shared = true) {
  const report = (await call(reports.POST, { token: mgr.token, body: { name: '明细', shared, ...body } })).json as { id: string };
  const s = (await call(schedules.POST, { token: mgr.token, body: { ...weekly, reportId: report.id, recipientIds: shared ? [mgr.user.id, rep.user.id] : [mgr.user.id] } })).json;
  return { report, s, due: new Date(new Date(s.nextRunAt).getTime() + 60_000) };
}

describe('report schedules R2', () => {
  it('字段权限 / field security', async () => {
    await call(leads.POST, { token: rep.token, body: { name: '线索', email: 'secret@example.com' } });
    const { due } = await setup({ entity: 'LEAD', columns: ['name', 'email'] });
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'LEAD', role: 'SALES', rules: { email: 'HIDDEN' } }, method: 'PUT' });
    // 报表用到销售被隐藏的邮箱：只跳过销售，经理照常收到 / the report uses the email hidden from reps: only the rep is skipped
    expect(await sweepReportSchedules(due)).toMatchObject({ schedules: 1, snapshots: 1, skipped: 1, failures: [] });
    expect(await prisma.reportSnapshot.count({ where: { userId: rep.user.id } })).toBe(0);
    expect(JSON.stringify((await prisma.reportSnapshot.findFirstOrThrow({ where: { userId: mgr.user.id } })).result)).toContain('secret@example.com');
  });

  it('取消共享、删除与并发 / unsharing, deletion and concurrency', async () => {
    const { report, s, due } = await setup({ entity: 'DEAL', groupBy: { field: 'stage' } });
    // 两个进程同时运行只生成一次 / two concurrent sweeps run once
    const [r1, r2] = await Promise.all([sweepReportSchedules(due), sweepReportSchedules(due)]);
    expect(r1.snapshots + r2.snapshots).toBe(2);
    expect(await prisma.reportSnapshot.count()).toBe(2);
    // 取消共享后只发给创建人 / after unsharing only the creator receives it
    const current = (await call(reportItem.GET, { token: mgr.token, params: { id: report.id } })).json;
    expect((await call(reportItem.PUT, { token: mgr.token, params: { id: report.id }, body: { name: current.name, entity: 'DEAL', groupBy: { field: 'stage' }, shared: false }, method: 'PUT' })).status).toBe(200);
    const next = (await prisma.reportSchedule.findUniqueOrThrow({ where: { id: s.id } })).nextRunAt;
    expect(await sweepReportSchedules(new Date(next.getTime() + 60_000))).toMatchObject({ snapshots: 1, skipped: 1 });
    // 删除定时任务：快照保留 / deleting the schedule keeps snapshots
    expect((await call(scheduleItem.DELETE, { token: mgr.token, params: { id: s.id }, method: 'DELETE' })).status).toBe(204);
    expect(await prisma.reportSnapshot.count()).toBe(3);
    expect((await prisma.reportSnapshot.findFirstOrThrow()).scheduleId).toBeNull();
    // 删除报表：快照与通知一并删除 / deleting the report removes snapshots and notifications
    expect((await call(reportItem.DELETE, { token: mgr.token, params: { id: report.id }, method: 'DELETE' })).status).toBe(204);
    expect(await prisma.reportSnapshot.count()).toBe(0);
    expect(await prisma.notification.count({ where: { type: 'REPORT_READY' } })).toBe(0);
  });

  it('演示数据 / demo data', async () => {
    await seedDemo();
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const rows = await prisma.reportSchedule.findMany({ where: { organizationId: org.id }, include: { report: { select: { name: true, shared: true } }, recipients: { select: { user: { select: { email: true } } } } } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.report.name.startsWith('【演示】')).toBe(true);
    expect(rows[0]!.report.shared).toBe(true);
    expect(rows[0]!.recipients.map((r) => r.user.email).sort()).toEqual(['manager@demo.yonlink.test', 'sales1@demo.yonlink.test']);
    expect(rows[0]!.nextRunAt.getTime()).toBeGreaterThan(Date.now());
    await seedDemo({ reset: true });
    expect(await prisma.reportSchedule.count({ where: { organizationId: org.id } })).toBe(1);
  });
});
