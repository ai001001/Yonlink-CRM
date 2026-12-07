/**
 * 自定义商机阶段 第一轮：功能测试（默认：12 个阶段、自定义阶段停用、概率 50、排在结束阶段之前；已保存旧配置的组织
 * 自动补上；启用、命名、调整顺序与概率；结束阶段必须在最后、内置阶段不能缺；管道：未启用的自定义阶段不能加入、按给定
 * 顺序保存、最多 12 个、标准管道仍为 6 个；商机：可设为启用的自定义阶段、停用的不能选、批量改阶段；概率；报表：
 * 未配置的自定义阶段不出现，启用后出现，停用但有名称时仍出现；仍有商机的阶段不能从管道去掉）。
 * Custom deal stages round 1: functional tests (defaults: 12 stages, custom ones inactive, 50%, before the closed
 * stages; organizations with older saved setups get them filled in; enabling, naming, reordering and probability; closed
 * stages last and built-ins required; pipelines: disabled custom stages refused, saved in the given order, up to 12,
 * the standard pipeline keeps 6; deals: enabled custom stages allowed, disabled refused, bulk stage changes;
 * probabilities; reports: never-configured custom stages hidden, shown once enabled, kept when disabled but named;
 * stages still used cannot leave a pipeline).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as dealBulk from '@/app/api/deals/bulk/route';
import * as deals from '@/app/api/deals/route';
import * as picklistItem from '@/app/api/picklists/[field]/route';
import * as picklists from '@/app/api/picklists/route';
import * as pipelineItem from '@/app/api/pipelines/[id]/route';
import * as pipelines from '@/app/api/pipelines/route';
import * as salesReport from '@/app/api/reports/sales/route';
import * as stageDuration from '@/app/api/reports/stage-duration/route';
import { prisma } from '@/server/db';
import { stageProbabilities } from '@/server/modules/picklists';
import { call, createTenant, resetDb } from '../helpers';

type Opt = { value: string; label: string | null; isActive: boolean; probability: number | null };
let a: Awaited<ReturnType<typeof createTenant>>;
const stages = async (token = a.token) => (await call(picklists.GET, { token })).json.fields.DEAL_STAGE as Opt[];
const put = (values: Opt[], token = a.token) => call(picklistItem.PUT, { token, params: { field: 'DEAL_STAGE' }, method: 'PUT', body: { values: values.map((o) => ({ value: o.value, label: o.label, isActive: o.isActive, probability: o.probability })) } });
const details = (r: { json: { error?: { details?: unknown } } }) => r.json.error?.details;
const BUILT_IN = ['QUALIFICATION', 'NEEDS_ANALYSIS', 'PROPOSAL', 'NEGOTIATION'];
const CUSTOM = ['CUSTOM_1', 'CUSTOM_2', 'CUSTOM_3', 'CUSTOM_4', 'CUSTOM_5', 'CUSTOM_6'];

/** 启用 CUSTOM_1（名称“技术验证”、概率 35）并放到资格确认之后 / enable CUSTOM_1 ("tech check", 35%) after qualification */
async function enableFirst() {
  const list = await stages();
  const c1 = { ...list.find((o) => o.value === 'CUSTOM_1')!, isActive: true, label: '技术验证', probability: 35 };
  const rest = list.filter((o) => o.value !== 'CUSTOM_1');
  return put([rest[0]!, c1, ...rest.slice(1)]);
}

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('custom stages R1 pick lists', () => {
  it('默认、补齐、启用调序与校验 / defaults, fill-in, enabling, reordering and validation', async () => {
    const list = await stages();
    expect(list.map((o) => o.value)).toEqual([...BUILT_IN, ...CUSTOM, 'CLOSED_WON', 'CLOSED_LOST']);
    expect(list.filter((o) => CUSTOM.includes(o.value)).every((o) => !o.isActive && o.label === null && o.probability === 50)).toBe(true);

    // 已保存旧配置（6 个阶段）的组织：自定义阶段补在结束阶段之前 / older saved setups get custom stages before the closed ones
    await prisma.picklistValue.createMany({ data: ['QUALIFICATION', 'NEEDS_ANALYSIS', 'PROPOSAL', 'NEGOTIATION', 'CLOSED_WON', 'CLOSED_LOST'].map((value, position) => ({ organizationId: a.org.id, field: 'DEAL_STAGE' as const, value, position, isActive: true, label: value === 'PROPOSAL' ? '已出方案' : null, probability: BUILT_IN.includes(value) ? 10 : null })) });
    const merged = await stages();
    expect(merged.map((o) => o.value)).toEqual([...BUILT_IN, ...CUSTOM, 'CLOSED_WON', 'CLOSED_LOST']);
    expect(merged.find((o) => o.value === 'PROPOSAL')?.label).toBe('已出方案');

    // 启用、命名、调序 / enable, name and move
    const r = await enableFirst();
    expect(r.status).toBe(200);
    const after = await stages();
    expect(after.map((o) => o.value).slice(0, 3)).toEqual(['QUALIFICATION', 'CUSTOM_1', 'NEEDS_ANALYSIS']);
    expect(after.find((o) => o.value === 'CUSTOM_1')).toMatchObject({ isActive: true, label: '技术验证', probability: 35 });
    expect((await stageProbabilities(a.org.id)).CUSTOM_1).toBe(35);

    // 校验：结束阶段必须在最后、内置阶段不能缺、赢单不能停用 / validation
    const won = after.find((o) => o.value === 'CLOSED_WON')!;
    expect(details(await put([won, ...after.filter((o) => o !== won)]))).toEqual({ values: ['closed_last'] });
    expect(details(await put(after.filter((o) => o.value !== 'CUSTOM_6')))).toEqual({ values: ['missing:CUSTOM_6'] });
    expect((await put(after.map((o) => (o.value === 'CLOSED_WON' ? { ...o, isActive: false } : o)))).status).toBe(400);
  });
});

describe('custom stages R1 pipelines, deals and reports', () => {
  it('管道、商机、批量与报表 / pipelines, deals, bulk and reports', async () => {
    const newPipeline = (body: object) => call(pipelines.POST, { token: a.token, body: { name: '技术管道', ...body } });
    // 未启用的自定义阶段不能加入 / disabled custom stages cannot join
    expect(details(await newPipeline({ stages: ['QUALIFICATION', 'CUSTOM_2', 'CLOSED_WON', 'CLOSED_LOST'] }))).toEqual({ stages: ['inactive_stage:CUSTOM_2'] });
    await enableFirst();
    const p = await newPipeline({ stages: ['QUALIFICATION', 'CUSTOM_1', 'NEGOTIATION', 'CLOSED_WON', 'CLOSED_LOST'] });
    expect(p.status).toBe(201);
    expect(p.json.stages).toEqual(['QUALIFICATION', 'CUSTOM_1', 'NEGOTIATION', 'CLOSED_WON', 'CLOSED_LOST']);
    // 标准管道仍为 6 个内置阶段 / the standard pipeline keeps the six built-ins
    const standard = await prisma.pipeline.findFirstOrThrow({ where: { organizationId: a.org.id, isDefault: true } });
    expect(standard.stages).toEqual([...BUILT_IN, 'CLOSED_WON', 'CLOSED_LOST']);

    // 12 个阶段：全部启用后可以 / all 12 once every custom stage is enabled
    const all = await stages();
    await put(all.map((o) => (CUSTOM.includes(o.value) ? { ...o, isActive: true, label: o.label ?? `阶段${o.value.slice(-1)}` } : o)));
    const big = await newPipeline({ name: '全阶段', stages: (await stages()).map((o) => o.value) });
    expect(big.status).toBe(201);
    expect(big.json.stages).toHaveLength(12);
    // 再停用 CUSTOM_2..6（名称保留）/ disable CUSTOM_2..6 again (names kept)
    await put((await stages()).map((o) => (CUSTOM.includes(o.value) && o.value !== 'CUSTOM_1' ? { ...o, isActive: false } : o)));

    // 商机：启用的自定义阶段可用，停用的不能选 / deals: enabled custom stages allowed, disabled refused
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
    const d1 = await call(deals.POST, { token: a.token, body: { name: '甲', accountId: acc.id, pipelineId: p.json.id, stage: 'CUSTOM_1', amount: '1000' } });
    expect(d1.status).toBe(201);
    expect(d1.json.stage).toBe('CUSTOM_1');
    expect(details(await call(deals.POST, { token: a.token, body: { name: '乙', accountId: acc.id, pipelineId: big.json.id, stage: 'CUSTOM_2' } }))).toEqual({ stage: ['inactive_option'] });
    const d2 = (await call(deals.POST, { token: a.token, body: { name: '丙', accountId: acc.id, pipelineId: p.json.id, amount: '500' } })).json;
    expect(d2.stage).toBe('QUALIFICATION');
    expect((await call(dealBulk.POST, { token: a.token, body: { action: 'stage', ids: [d2.id], stage: 'CUSTOM_1' } })).status).toBe(200);
    expect((await prisma.deal.findUniqueOrThrow({ where: { id: d2.id } })).stage).toBe('CUSTOM_1');
    expect((await call(deals.GET, { token: a.token, query: { stage: 'CUSTOM_1' } })).json.items).toHaveLength(2);

    // 仍有商机的阶段不能从管道去掉 / stages in use cannot leave the pipeline
    const drop = await call(pipelineItem.PATCH, { token: a.token, params: { id: p.json.id }, method: 'PATCH', body: { stages: ['QUALIFICATION', 'NEGOTIATION', 'CLOSED_WON', 'CLOSED_LOST'] } });
    expect(drop.status).toBe(409);
    expect(details(drop)).toEqual({ stages: ['in_use:CUSTOM_1'] });

    // 报表：漏斗与停留时长含 CUSTOM_1 与有名称的 CUSTOM_2..6，不含从未配置的 / reports include configured custom stages only
    const funnel = (await call(salesReport.GET, { token: a.token })).json.funnel as { stage: string; count: number }[];
    expect(funnel.map((f) => f.stage)).toEqual(['QUALIFICATION', 'CUSTOM_1', 'NEEDS_ANALYSIS', 'PROPOSAL', 'NEGOTIATION', 'CUSTOM_2', 'CUSTOM_3', 'CUSTOM_4', 'CUSTOM_5', 'CUSTOM_6']);
    expect(funnel.find((f) => f.stage === 'CUSTOM_1')?.count).toBe(2);
    const duration = (await call(stageDuration.GET, { token: a.token })).json.stages as { stage: string }[];
    expect(duration.map((s) => s.stage)).toContain('CUSTOM_1');

    // 其他组织：没有配置过，报表不含自定义阶段 / another tenant: never configured, no custom stages in reports
    const b = await createTenant('B');
    expect(((await call(salesReport.GET, { token: b.token })).json.funnel as { stage: string }[]).map((f) => f.stage)).toEqual(BUILT_IN);
  });
});
