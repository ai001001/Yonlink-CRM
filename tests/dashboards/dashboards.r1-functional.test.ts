/**
 * 自定义仪表盘 第一轮：功能测试（维护：组件校验与补全 ID、不可用的报表、指标与报表类型、组件上限、共享权限与只能用共享报表、
 * 同名、每人上限、审计；访问：他人只能看共享的、只有创建人能改、有共享权限可删共享的、复制只保留可用组件；数据：报表组件的汇总与
 * 明细（前 10 行与总数）、关键指标的记录数与汇总合计、按查看者权限计算、报表删除或变为私有后组件提示不可用）。
 * Custom dashboards round 1: functional tests.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as reportItem from '@/app/api/custom-reports/[id]/route';
import * as reports from '@/app/api/custom-reports/route';
import * as clone from '@/app/api/dashboards/[id]/clone/route';
import * as dashData from '@/app/api/dashboards/[id]/data/route';
import * as dashItem from '@/app/api/dashboards/[id]/route';
import * as dashboards from '@/app/api/dashboards/route';
import * as deals from '@/app/api/deals/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
let mgr: Awaited<ReturnType<typeof addUser>>;
let rep: Awaited<ReturnType<typeof addUser>>;
let summary: { id: string };
let detail: { id: string };

/** 新建报表（明细报表至少一列，默认显示名称）/ create a report (details need a column; the name by default) */
const newReport = async (body: object, token = a.token) => {
  const r = await call(reports.POST, { token, body: { name: '报表', entity: 'DEAL', shared: true, columns: ['name'], ...body } });
  expect(r.status, JSON.stringify(r.json)).toBe(201);
  return r.json as { id: string };
};
const newDash = (body: object, token = a.token) => call(dashboards.POST, { token, body: { name: '仪表盘', ...body } });
const data = async (id: string, token = a.token) => (await call(dashData.GET, { token, params: { id } })).json;

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
  mgr = await addUser(a.org.id, 'MANAGER', '经理');
  rep = await addUser(a.org.id, 'SALES', '销售');
  const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
  // 12 条 CNY 商机：经理负责 8 条，销售负责 4 条 / twelve CNY deals: eight for the manager, four for the rep
  for (let i = 0; i < 12; i++) {
    await call(deals.POST, { token: a.token, body: { name: `商机${i}`, accountId: acc.id, amount: String(100 * (i + 1)), stage: i % 2 ? 'PROPOSAL' : 'QUALIFICATION', ownerId: i < 8 ? mgr.user.id : rep.user.id } });
  }
  summary = await newReport({ name: '阶段汇总', columns: [], groupBy: { field: 'stage' }, filters: [{ field: 'currency', op: 'EQUALS', value: 'CNY' }], measures: [{ fn: 'SUM', field: 'amount' }], chart: 'BAR' });
  detail = await newReport({ name: '商机明细', columns: ['name', 'amount'], sort: { field: 'amount', dir: 'desc' } });
});

describe('dashboards R1 maintenance', () => {
  it('组件校验、共享、同名、上限、审计 / components, sharing, names, cap, audit', async () => {
    const r = await newDash({ components: [{ type: 'REPORT', reportId: summary.id, width: 2 }, { type: 'KPI', reportId: summary.id, metric: 'MEASURE_0', title: '总额' }] });
    expect(r.status).toBe(201);
    expect(r.json.components).toEqual([
      { id: expect.any(String), type: 'REPORT', reportId: summary.id, title: null, width: 2, metric: 'COUNT' },
      { id: expect.any(String), type: 'KPI', reportId: summary.id, title: '总额', width: 1, metric: 'MEASURE_0' },
    ]);
    expect(r.json).toMatchObject({ shared: false, mine: true, owner: { id: a.user.id } });
    // 校验 / validation
    const mine = await newReport({ name: '销售私有', shared: false }, rep.token);
    const bad: [object, string][] = [
      [{ components: [{ type: 'REPORT', reportId: '00000000-0000-4000-8000-000000000000' }] }, 'components.0.reportId'],
      [{ components: [{ type: 'REPORT', reportId: mine.id }] }, 'components.0.reportId'],
      [{ components: [{ type: 'KPI', reportId: detail.id, metric: 'MEASURE_0' }] }, 'components.0.metric'],
      [{ components: [{ type: 'KPI', reportId: summary.id, metric: 'MEASURE_1' }] }, 'components.0.metric'],
      [{ components: Array.from({ length: 13 }, () => ({ type: 'REPORT', reportId: summary.id })) }, 'components'],
      [{ components: [{ type: 'CHART', reportId: summary.id }] }, 'components.0.type'],
      [{ name: ' ' }, 'name'],
    ];
    for (const [body, key] of bad) {
      const res = await newDash({ name: `坏${key}`, ...body });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(Object.keys(res.json.error.details), JSON.stringify(res.json)).toContain(key);
    }
    expect((await newDash({})).json.error.details).toEqual({ name: ['taken'] });
    // 共享：需要共享权限；只能用共享的报表 / sharing needs view.share and shared reports only
    expect((await newDash({ name: '销售共享', shared: true }, rep.token)).status).toBe(403);
    const privateReport = await newReport({ name: '私有报表', shared: false });
    expect((await newDash({ name: '共享私有', shared: true, components: [{ type: 'REPORT', reportId: privateReport.id }] })).json.error.details).toEqual({ 'components.0.reportId': ['report_not_shared'] });
    const dPrivate = (await newDash({ name: '后来共享', components: [{ type: 'REPORT', reportId: privateReport.id }] })).json;
    expect((await call(dashItem.PATCH, { token: a.token, params: { id: dPrivate.id }, body: { shared: true }, method: 'PATCH' })).json.error.details).toEqual({ 'components.0.reportId': ['report_not_shared'] });
    // 每人上限 20 / 20 per user
    for (let i = 0; i < 18; i++) expect((await newDash({ name: `仪表盘${i}` })).status).toBe(201);
    expect((await newDash({ name: '第二十一' })).json.error.details).toEqual({ name: ['limit_reached'] });
    expect((await newDash({ name: '销售的第一个' }, rep.token)).status).toBe(201);
    const logs = await prisma.auditLog.findMany({ where: { organizationId: a.org.id, entityType: 'dashboard' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    expect(logs).toHaveLength(21);
    expect(logs[0]!.changes).toMatchObject({ after: { name: '仪表盘', shared: false, components: [`REPORT:${summary.id}`, `KPI:${summary.id}`] } });
  });

  it('访问、修改、删除、复制 / access, edit, delete, copy', async () => {
    const privateReport = await newReport({ name: '私有报表', shared: false });
    const shared = (await newDash({ name: '共享的', shared: true, components: [{ type: 'REPORT', reportId: summary.id }] })).json;
    const own = (await newDash({ name: '私有的', components: [{ type: 'REPORT', reportId: privateReport.id }, { type: 'KPI', reportId: summary.id }] })).json;
    const repList = (await call(dashboards.GET, { token: rep.token })).json.items as { id: string; mine: boolean }[];
    expect(repList.map((d) => d.id)).toEqual([shared.id]);
    expect(repList[0]!.mine).toBe(false);
    expect((await call(dashItem.GET, { token: rep.token, params: { id: own.id } })).status).toBe(404);
    expect((await call(dashItem.PATCH, { token: rep.token, params: { id: shared.id }, body: { name: '改名' }, method: 'PATCH' })).json.error.details).toEqual({ dashboard: ['creator_only'] });
    expect((await call(dashItem.DELETE, { token: rep.token, params: { id: shared.id }, method: 'DELETE' })).status).toBe(403);
    // 复制：私有副本，只保留复制人可用的组件 / copy: a private copy with only the components available to the copier
    const ownShared = (await call(dashItem.PATCH, { token: a.token, params: { id: own.id }, body: { components: [{ type: 'REPORT', reportId: privateReport.id }, { type: 'KPI', reportId: summary.id }] }, method: 'PATCH' })).json;
    expect(ownShared.components).toHaveLength(2);
    const copy = await call(clone.POST, { token: rep.token, params: { id: shared.id }, body: { name: '我的副本' } });
    expect(copy.status).toBe(201);
    expect(copy.json).toMatchObject({ name: '我的副本', shared: false, mine: true, owner: { id: rep.user.id } });
    expect(copy.json.components).toHaveLength(1);
    expect((await call(clone.POST, { token: rep.token, params: { id: own.id }, body: { name: 'x' } })).status).toBe(404);
    // 有共享权限的经理可删除他人共享的仪表盘 / a manager with view.share may delete others' shared dashboards
    expect((await call(dashItem.DELETE, { token: mgr.token, params: { id: shared.id }, method: 'DELETE' })).status).toBe(204);
    expect((await call(dashItem.GET, { token: a.token, params: { id: shared.id } })).status).toBe(404);
  });
});

describe('dashboards R1 data', () => {
  it('报表与关键指标、按查看者计算、报表删除或变私有 / reports and figures, per-viewer results, deleted or private reports', async () => {
    const d = (
      await newDash({
        name: '概览',
        shared: true,
        components: [
          { type: 'REPORT', reportId: summary.id },
          { type: 'REPORT', reportId: detail.id },
          { type: 'KPI', reportId: summary.id },
          { type: 'KPI', reportId: summary.id, metric: 'MEASURE_0' },
          { type: 'KPI', reportId: detail.id },
        ],
      })
    ).json;
    const admin = await data(d.id);
    const [sum, det, count, total, detCount] = admin.components;
    expect(sum).toMatchObject({ ok: true, report: { id: summary.id, name: '阶段汇总' }, result: { kind: 'summary', totals: { count: 12 } } });
    expect(sum.report.definition.groupBy).toEqual({ field: 'stage' });
    expect(det.result.kind).toBe('detail');
    expect(det.result.rows).toHaveLength(10);
    expect(det.result.total).toBe(12);
    expect(det.result.rows[0].values.name).toBe('商机11');
    expect(count).toMatchObject({ ok: true, value: 12 });
    expect(total).toMatchObject({ ok: true, value: '7800.00', currency: 'CNY' });
    expect(detCount).toMatchObject({ ok: true, value: 12 });
    // 按查看者计算：销售只统计自己负责的 4 条 / per viewer: the rep counts their own four
    const asRep = await data(d.id, rep.token);
    expect(asRep.components[2]).toMatchObject({ ok: true, value: 4 });
    expect(asRep.components[3]).toMatchObject({ value: String(900 + 1000 + 1100 + 1200) + '.00' });
    // 报表变为私有：他人看到不可用，创建人照常 / a report turned private: unavailable to others, fine for the creator
    await prisma.customReport.update({ where: { id: detail.id }, data: { shared: false } });
    expect((await data(d.id, rep.token)).components[1]).toEqual({ id: d.components[1].id, ok: false, error: 'report_unavailable' });
    expect((await data(d.id)).components[1].ok).toBe(true);
    // 报表删除：组件不可用，其他组件不受影响 / a deleted report: that component fails, the others still work
    expect((await call(reportItem.DELETE, { token: a.token, params: { id: summary.id }, method: 'DELETE' })).status).toBe(204);
    const after = (await data(d.id)).components as { ok: boolean; error?: string }[];
    expect(after.map((c) => (c.ok ? 'ok' : c.error))).toEqual(['report_unavailable', 'ok', 'report_unavailable', 'report_unavailable', 'ok']);
  });
});
