/**
 * 自定义仪表盘 第二轮：集成测试（字段权限：报表用到对查看者隐藏的字段时该组件提示、其他组件正常；报表修改后仪表盘即时反映，
 * 汇总项被去掉时关键指标提示不可用；跨组织隔离；并发新建不超过每人上限；演示数据的共享仪表盘对各演示账号可用，结果与各账号直接运行
 * 报表一致）。
 * Custom dashboards round 2: integration tests.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as reportRun from '@/app/api/custom-reports/[id]/run/route';
import * as reportItem from '@/app/api/custom-reports/[id]/route';
import * as reports from '@/app/api/custom-reports/route';
import * as dashData from '@/app/api/dashboards/[id]/data/route';
import * as dashItem from '@/app/api/dashboards/[id]/route';
import * as dashboards from '@/app/api/dashboards/route';
import * as deals from '@/app/api/deals/route';
import * as fieldPerms from '@/app/api/field-permissions/route';
import * as leads from '@/app/api/leads/route';
import { hashToken } from '@/server/auth';
import { prisma } from '@/server/db';
import { MAX_DASHBOARDS } from '@/server/modules/dashboards';
import { randomBytes } from 'node:crypto';
import { DEMO_DASHBOARD, DEMO_ORG_NAME } from '../../prisma/demo-data';
import { seedDemo } from '../../prisma/seed-demo';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const newReport = async (body: object, token = a.token) => {
  const r = await call(reports.POST, { token, body: { name: '报表', shared: true, ...body } });
  expect(r.status, JSON.stringify(r.json)).toBe(201);
  return r.json as { id: string };
};
const data = async (id: string, token = a.token) => (await call(dashData.GET, { token, params: { id } })).json;

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('dashboards R2 permissions and live reports', () => {
  it('隐藏字段、报表修改、汇总项去掉 / hidden fields, report edits, removed measures', async () => {
    const rep = await addUser(a.org.id, 'SALES', '销售');
    await call(leads.POST, { token: a.token, body: { name: '线索一', email: 'x@example.com', ownerId: rep.user.id } });
    const emails = await newReport({ name: '邮箱明细', entity: 'LEAD', columns: ['name', 'email'] });
    const names = await newReport({ name: '名称明细', entity: 'LEAD', columns: ['name'] });
    const d = (await call(dashboards.POST, { token: a.token, body: { name: '线索', shared: true, components: [{ type: 'REPORT', reportId: emails.id }, { type: 'KPI', reportId: names.id }] } })).json;
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'LEAD', role: 'SALES', rules: { email: 'HIDDEN' } }, method: 'PUT' });
    const asRep = (await data(d.id, rep.token)).components;
    expect(asRep[0]).toEqual({ id: d.components[0].id, ok: false, error: 'field_hidden' });
    expect(asRep[1]).toMatchObject({ ok: true, value: 1 });
    expect((await data(d.id)).components[0].ok).toBe(true);
    // 报表修改即时反映；去掉汇总项后关键指标不可用 / report edits apply at once; a removed measure makes the figure unavailable
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
    await call(deals.POST, { token: a.token, body: { name: '商机', accountId: acc.id, amount: '50' } });
    const sum = await newReport({ name: '金额', entity: 'DEAL', groupBy: { field: 'stage' }, filters: [{ field: 'currency', op: 'EQUALS', value: 'CNY' }], measures: [{ fn: 'SUM', field: 'amount' }] });
    const d2 = (await call(dashboards.POST, { token: a.token, body: { name: '金额', components: [{ type: 'KPI', reportId: sum.id, metric: 'MEASURE_0' }] } })).json;
    expect((await data(d2.id)).components[0]).toMatchObject({ ok: true, value: '50.00' });
    const put = await call(reportItem.PUT, { token: a.token, params: { id: sum.id }, body: { name: '金额', entity: 'DEAL', shared: true, groupBy: { field: 'stage' }, filters: [{ field: 'currency', op: 'EQUALS', value: 'CNY' }], measures: [] }, method: 'PUT' });
    expect(put.status, JSON.stringify(put.json)).toBe(200);
    expect((await data(d2.id)).components[0]).toEqual({ id: d2.components[0].id, ok: false, error: 'metric_unavailable' });
  });

  it('跨组织隔离与并发上限 / tenant isolation and the concurrent cap', async () => {
    const r = await newReport({ name: '线索', entity: 'LEAD', columns: ['name'] });
    const d = (await call(dashboards.POST, { token: a.token, body: { name: '共享', shared: true, components: [{ type: 'KPI', reportId: r.id }] } })).json;
    const b = await createTenant('B');
    expect((await call(dashboards.GET, { token: b.token })).json.items).toEqual([]);
    expect((await call(dashItem.GET, { token: b.token, params: { id: d.id } })).status).toBe(404);
    expect((await call(dashData.GET, { token: b.token, params: { id: d.id } })).status).toBe(404);
    expect((await call(dashItem.DELETE, { token: b.token, params: { id: d.id }, method: 'DELETE' })).status).toBe(404);
    // 其他组织不能引用本组织的报表 / other tenants cannot reference this tenant's reports
    expect((await call(dashboards.POST, { token: b.token, body: { name: '跨组织', components: [{ type: 'KPI', reportId: r.id }] } })).json.error.details).toEqual({ 'components.0.reportId': ['not_found'] });
    // 并发新建 25 个，只成功到上限 / 25 concurrent creations stop at the cap
    const res = await Promise.all(Array.from({ length: 25 }, (_, i) => call(dashboards.POST, { token: a.token, body: { name: `并发${i}` } })));
    expect(res.filter((x) => x.status === 201)).toHaveLength(MAX_DASHBOARDS - 1);
    expect(await prisma.dashboard.count({ where: { organizationId: a.org.id, ownerId: a.user.id } })).toBe(MAX_DASHBOARDS);
  });
});

describe('dashboards R2 demo data', () => {
  it('演示共享仪表盘：各账号可用，结果按各自权限 / the demo shared dashboard works for every account with per-user results', async () => {
    await seedDemo();
    await seedDemo({ reset: true });
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const list = await prisma.dashboard.findMany({ where: { organizationId: org.id } });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: DEMO_DASHBOARD.name, shared: true });
    expect(list[0]!.name).toContain('【演示】');
    const reportId = (list[0]!.components as { reportId: string }[])[0]!.reportId;
    for (const email of ['manager@demo.yonlink.test', 'sales1@demo.yonlink.test', 'sales2@demo.yonlink.test', 'viewer@demo.yonlink.test']) {
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      const token = randomBytes(32).toString('base64url');
      await prisma.session.create({ data: { userId: user.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 3600_000) } });
      const r = await data(list[0]!.id, token);
      expect(r.components).toHaveLength(DEMO_DASHBOARD.components.length);
      expect(r.components.every((c: { ok: boolean }) => c.ok)).toBe(true);
      // 与该账号直接运行同一报表的记录数一致（按各自的可见范围）/ equals the same report run directly by that account (own visibility)
      const direct = (await call(reportRun.GET, { token, params: { id: reportId } })).json;
      expect(r.components[0].value, email).toBe(direct.totals.count);
    }
  });
});
