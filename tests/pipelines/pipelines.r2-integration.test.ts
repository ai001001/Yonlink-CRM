/**
 * 销售管道 第二轮：集成测试（线索转化进入默认管道并取其阶段；工作流改到管道外的阶段时跳过而不报错；流程蓝图只列出管道内的转换；
 * 回收站恢复时管道已删除改入默认管道、默认管道不含该阶段时 409；销售报表、预测、自定义报表（分组、筛选）、导出与保存的视图按管道；
 * 跨组织隔离；并发去掉阶段与把商机改到该阶段：结果一致、不出现 500；演示数据）。
 * Sales pipelines round 2: integration tests.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as bpTransitions from '@/app/api/blueprints/transitions/route';
import * as blueprints from '@/app/api/blueprints/route';
import * as preview from '@/app/api/custom-reports/run/route';
import * as dealItem from '@/app/api/deals/[id]/route';
import * as dealExport from '@/app/api/deals/export/route';
import * as deals from '@/app/api/deals/route';
import * as forecasts from '@/app/api/forecasts/route';
import * as convert from '@/app/api/leads/[id]/convert/route';
import * as leads from '@/app/api/leads/route';
import * as pipelineItem from '@/app/api/pipelines/[id]/route';
import * as pipelines from '@/app/api/pipelines/route';
import * as restore from '@/app/api/recycle-bin/[id]/restore/route';
import * as salesReport from '@/app/api/reports/sales/route';
import * as views from '@/app/api/views/route';
import * as workflows from '@/app/api/workflows/route';
import { translate } from '@/i18n';
import { prisma } from '@/server/db';
import { parseCsv } from '@/server/csv';
import { DEMO_ORG_NAME, DEMO_PIPELINES } from '../../prisma/demo-data';
import { seedDemo } from '../../prisma/seed-demo';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
let acc: { id: string };
const newPipeline = (body: object) => call(pipelines.POST, { token: a.token, body: { name: '续约', stages: ['QUALIFICATION', 'NEGOTIATION', 'CLOSED_WON', 'CLOSED_LOST'], ...body } }).then((r) => r.json as { id: string });
const std = async () => ((await call(pipelines.GET, { token: a.token })).json.items as { id: string; isDefault: boolean }[]).find((p) => p.isDefault)!;
const newDeal = (body: object) => call(deals.POST, { token: a.token, body: { name: '商机', accountId: acc.id, ...body } }).then((r) => r.json as { id: string; pipelineId: string; stage: string });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
  acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
});

describe('pipelines R2 automation and lifecycle', () => {
  it('线索转化、工作流、流程蓝图、回收站 / lead conversion, workflows, blueprints, recycle bin', async () => {
    const standard = await std();
    // 默认管道不含“资格审查”：转化不填阶段时取其第一个进行中阶段，填了管道外的阶段 400 / the default lacks QUALIFICATION
    await call(pipelineItem.PATCH, { token: a.token, params: { id: standard.id }, body: { stages: ['NEEDS_ANALYSIS', 'PROPOSAL', 'NEGOTIATION', 'CLOSED_WON', 'CLOSED_LOST'] }, method: 'PATCH' });
    const lead = (await call(leads.POST, { token: a.token, body: { name: '线索', company: '转化公司' } })).json;
    const badConv = await call(convert.POST, { token: a.token, params: { id: lead.id }, body: { account: { mode: 'new' }, deal: { name: '转化商机', stage: 'QUALIFICATION' } } });
    expect(badConv.json.error.details).toEqual({ 'deal.stage': ['not_in_pipeline'] });
    const conv = await call(convert.POST, { token: a.token, params: { id: lead.id }, body: { account: { mode: 'new' }, deal: { name: '转化商机' } } });
    expect(conv.status).toBe(200);
    expect(await prisma.deal.findUniqueOrThrow({ where: { id: conv.json.deal.id } })).toMatchObject({ pipelineId: standard.id, stage: 'NEEDS_ANALYSIS' });
    // 工作流把阶段改到管道外：跳过，保存成功 / a workflow moving the stage outside the pipeline is skipped and the save succeeds
    const ren = await newPipeline({});
    expect((await call(workflows.POST, { token: a.token, body: { name: '改阶段', entity: 'DEAL', trigger: 'CREATE', actions: [{ type: 'UPDATE_FIELD', field: 'stage', value: 'PROPOSAL' }] } })).status).toBe(201);
    const wfDeal = await newDeal({ pipelineId: ren.id });
    expect(wfDeal.stage).toBe('QUALIFICATION');
    const run = await prisma.auditLog.findFirstOrThrow({ where: { action: 'workflow.run', changes: { path: ['recordId'], equals: wfDeal.id } } });
    expect(run.changes).toMatchObject({ skipped: ['UPDATE_FIELD stage: not_in_pipeline'] });
    const stdDeal = await newDeal({});
    expect((await prisma.deal.findUniqueOrThrow({ where: { id: stdDeal.id } })).stage).toBe('PROPOSAL');
    await prisma.workflowRule.deleteMany({ where: { organizationId: a.org.id } });
    // 流程蓝图只列出目标阶段在管道内的转换 / blueprints list only transitions whose target is in the pipeline
    const ALL = ['ADMIN', 'MANAGER', 'SALES'];
    expect(
      (
        await call(blueprints.POST, {
          token: a.token,
          body: { name: '流程', entity: 'DEAL', isActive: true, transitions: [{ name: '去方案', from: ['QUALIFICATION'], to: 'PROPOSAL', roles: ALL }, { name: '去谈判', from: ['QUALIFICATION'], to: 'NEGOTIATION', roles: ALL }] },
        })
      ).status,
    ).toBe(201);
    const avail = (await call(bpTransitions.GET, { token: a.token, query: { entity: 'DEAL', id: wfDeal.id } })).json.transitions as { name: string }[];
    expect(avail.map((x) => x.name)).toEqual(['去谈判']);
    await prisma.blueprint.deleteMany({ where: { organizationId: a.org.id } });
    // 回收站：管道已删除时改入默认管道；默认管道不含该阶段时 409 / recycle bin: a deleted pipeline falls back to the default; 409 when the default lacks the stage
    const tmp = await newPipeline({ name: '临时', stages: ['NEGOTIATION', 'PROPOSAL', 'CLOSED_WON', 'CLOSED_LOST'] });
    const d1 = await newDeal({ pipelineId: tmp.id, stage: 'PROPOSAL' });
    const d2 = await newDeal({ pipelineId: ren.id, stage: 'QUALIFICATION' });
    await call(dealItem.DELETE, { token: a.token, params: { id: d1.id }, method: 'DELETE' });
    expect((await call(pipelineItem.DELETE, { token: a.token, params: { id: tmp.id }, method: 'DELETE' })).status).toBe(204);
    const item1 = await prisma.recycleBinItem.findFirstOrThrow({ where: { entityId: d1.id } });
    const r1 = await call(restore.POST, { token: a.token, params: { id: item1.id } });
    expect(r1.status).toBe(200);
    expect(r1.json.skipped).toContain('pipeline');
    expect((await prisma.deal.findUniqueOrThrow({ where: { id: d1.id } })).pipelineId).toBe(standard.id);
    // 续约管道里还有工作流用例的商机，先删除它们 / the renewal pipeline still holds the workflow deal, so remove both first
    await call(dealItem.DELETE, { token: a.token, params: { id: d2.id }, method: 'DELETE' });
    await call(dealItem.DELETE, { token: a.token, params: { id: wfDeal.id }, method: 'DELETE' });
    expect((await call(pipelineItem.DELETE, { token: a.token, params: { id: ren.id }, method: 'DELETE' })).status).toBe(204);
    const item2 = await prisma.recycleBinItem.findFirstOrThrow({ where: { entityId: d2.id } });
    expect((await call(restore.POST, { token: a.token, params: { id: item2.id } })).json.error.details).toEqual({ pipeline: ['stage_not_in_pipeline'] });
  });
});

describe('pipelines R2 reporting', () => {
  it('销售报表、预测、自定义报表、导出、视图 / sales report, forecast, custom reports, export, views', async () => {
    const standard = await std();
    const ren = await newPipeline({});
    const close = new Date().toISOString().slice(0, 10);
    await newDeal({ name: '标准赢单', stage: 'CLOSED_WON', amount: '100', expectedCloseDate: close });
    await newDeal({ name: '续约赢单', pipelineId: ren.id, stage: 'CLOSED_WON', amount: '30', expectedCloseDate: close });
    await newDeal({ name: '续约进行', pipelineId: ren.id, stage: 'NEGOTIATION', amount: '7', expectedCloseDate: close });
    const report = async (pipelineId?: string) => (await call(salesReport.GET, { token: a.token, query: pipelineId ? { pipelineId } : {} })).json.summary as { openAmount: string; wonAmount: string };
    expect(await report()).toMatchObject({ openAmount: '7.00', wonAmount: '130.00' });
    expect(await report(ren.id)).toMatchObject({ openAmount: '7.00', wonAmount: '30.00' });
    expect(await report(standard.id)).toMatchObject({ openAmount: '0.00', wonAmount: '100.00' });
    const fc = (await call(forecasts.GET, { token: a.token, query: { pipelineId: ren.id } })).json;
    expect(fc.totals).toMatchObject({ won: '30.00' });
    // 自定义报表：按管道分组（名称）与筛选 / custom reports: group by pipeline (names) and filter
    const grouped = (await call(preview.POST, { token: a.token, body: { entity: 'DEAL', groupBy: { field: 'pipelineId' }, filters: [{ field: 'currency', op: 'EQUALS', value: 'CNY' }], measures: [{ fn: 'SUM', field: 'amount' }] } })).json;
    const names = Object.fromEntries((grouped.groups as { name: string; count: number }[]).map((g) => [g.name, g.count]));
    expect(names).toEqual({ 标准管道: 1, 续约: 2 });
    const filtered = (await call(preview.POST, { token: a.token, body: { entity: 'DEAL', columns: ['name', 'pipelineId'], filters: [{ field: 'pipelineId', op: 'EQUALS', value: ren.id }] } })).json;
    expect(filtered.rows.map((r: { values: { name: string; pipelineId: { name: string } } }) => [r.values.name, r.values.pipelineId.name]).sort()).toEqual([['续约赢单', '续约'], ['续约进行', '续约']]);
    // 导出含管道列，按管道筛选 / export has the pipeline column and filters by pipeline
    const res = await dealExport.GET(new Request(`http://localhost/x?pipelineId=${ren.id}`, { headers: { authorization: `Bearer ${a.token}` } }), { params: Promise.resolve({}) });
    const [head, ...rows] = parseCsv(await res.text());
    const col = head!.indexOf(translate('zh-CN', 'pipelines.pipeline'));
    expect(col).toBeGreaterThan(0);
    expect(rows.map((r) => r[col])).toEqual(['续约', '续约']);
    // 保存的视图可含管道 / saved views may include the pipeline
    const v = await call(views.POST, { token: a.token, body: { name: '续约视图', entity: 'deals', filters: { pipelineId: ren.id } } });
    expect(v.status).toBe(201);
    expect(v.json.filters).toEqual({ pipelineId: ren.id });
  });
});

describe('pipelines R2 isolation, concurrency and demo', () => {
  it('跨组织隔离；并发去掉阶段与改入该阶段不出现 500 / tenant isolation; concurrent stage removal and moves never 500', async () => {
    const ren = await newPipeline({ stages: ['QUALIFICATION', 'PROPOSAL', 'NEGOTIATION', 'CLOSED_WON', 'CLOSED_LOST'] });
    const b = await createTenant('B');
    const bAcc = (await call(accounts.POST, { token: b.token, body: { name: 'B 客户' } })).json;
    expect((await call(deals.POST, { token: b.token, body: { name: '跨组织', accountId: bAcc.id, pipelineId: ren.id } })).json.error.details).toEqual({ pipelineId: ['not_found'] });
    expect((await call(pipelineItem.PATCH, { token: b.token, params: { id: ren.id }, body: { name: '改别人的' }, method: 'PATCH' })).status).toBe(404);
    expect((await call(pipelineItem.DELETE, { token: b.token, params: { id: ren.id }, method: 'DELETE' })).status).toBe(404);
    expect(((await call(pipelines.GET, { token: b.token })).json.items as { id: string }[]).map((p) => p.id)).not.toContain(ren.id);
    // 并发 5 轮 / five concurrent rounds
    const mgr = await addUser(a.org.id, 'MANAGER');
    for (let i = 0; i < 5; i++) {
      await call(pipelineItem.PATCH, { token: a.token, params: { id: ren.id }, body: { stages: ['QUALIFICATION', 'PROPOSAL', 'NEGOTIATION', 'CLOSED_WON', 'CLOSED_LOST'] }, method: 'PATCH' });
      const d = await newDeal({ pipelineId: ren.id, stage: 'QUALIFICATION' });
      const [remove, move] = await Promise.all([
        call(pipelineItem.PATCH, { token: a.token, params: { id: ren.id }, body: { stages: ['QUALIFICATION', 'NEGOTIATION', 'CLOSED_WON', 'CLOSED_LOST'] }, method: 'PATCH' }),
        call(dealItem.PATCH, { token: mgr.token, params: { id: d.id }, body: { stage: 'PROPOSAL' }, method: 'PATCH' }),
      ]);
      expect([200, 409], JSON.stringify(remove.json)).toContain(remove.status);
      expect([200, 400], JSON.stringify(move.json)).toContain(move.status);
      const deal = await prisma.deal.findUniqueOrThrow({ where: { id: d.id } });
      const p = await prisma.pipeline.findUniqueOrThrow({ where: { id: ren.id } });
      // 不变量：商机的阶段一定在管道中 / invariant: the deal's stage is always in its pipeline
      expect(p.stages).toContain(deal.stage);
      expect(remove.status === 200 ? move.status : 200).toBe(remove.status === 200 ? 400 : 200);
      await prisma.deal.delete({ where: { id: d.id } });
    }
  });

  it('演示数据：续约管道与商机分布，重置后不重复 / demo data: the renewal pipeline, deal split, no duplicates after reset', async () => {
    await seedDemo();
    await seedDemo({ reset: true });
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const list = await prisma.pipeline.findMany({ where: { organizationId: org.id }, include: { _count: { select: { deals: true } } }, orderBy: { isDefault: 'desc' } });
    expect(list.map((p) => p.name)).toEqual(['标准管道', DEMO_PIPELINES[0]!.name]);
    expect(list[1]!.name).toContain('【演示】');
    expect(list.every((p) => p._count.deals > 0)).toBe(true);
    const outside = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM deals d JOIN pipelines p ON p.id = d.pipeline_id WHERE d.organization_id = ${org.id}::uuid AND NOT (d.stage = ANY(p.stages))`;
    expect(outside[0]!.n).toBe(0);
  });
});
