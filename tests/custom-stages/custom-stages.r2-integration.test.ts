/**
 * 自定义商机阶段 第二轮：集成测试（销售预测按自定义阶段的概率加权；看板按管道显示自定义阶段的列；阶段历史记录进入与
 * 离开自定义阶段；评分规则与工作流条件可引用自定义阶段并生效；导入按自定义阶段的名称识别，未启用的报“已停用”；
 * 其他组织不受影响）。
 * Custom deal stages round 2: integration tests (forecasts weight by the custom stage's probability; the board shows a
 * column per pipeline stage, custom ones included; stage history records entering and leaving custom stages; scoring
 * rules and workflow conditions reference custom stages and take effect; imports match custom stages by name and refuse
 * disabled ones; other tenants are unaffected).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as stageHistory from '@/app/api/deals/[id]/stage-history/route';
import * as dealItem from '@/app/api/deals/[id]/route';
import * as board from '@/app/api/deals/board/route';
import * as dealImport from '@/app/api/deals/import/route';
import * as deals from '@/app/api/deals/route';
import * as forecasts from '@/app/api/forecasts/route';
import * as notifications from '@/app/api/notifications/route';
import * as picklistItem from '@/app/api/picklists/[field]/route';
import * as picklists from '@/app/api/picklists/route';
import * as pipelines from '@/app/api/pipelines/route';
import * as scoring from '@/app/api/scoring/[entity]/route';
import * as workflows from '@/app/api/workflows/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

type Opt = { value: string; label: string | null; isActive: boolean; probability: number | null };
let a: Awaited<ReturnType<typeof createTenant>>;

/** 启用 CUSTOM_1“样品试用”（概率 30），放在资格确认之后；建含它的管道 / enable CUSTOM_1 "sample trial" (30%) and build a pipeline with it */
async function setup() {
  const list = (await call(picklists.GET, { token: a.token })).json.fields.DEAL_STAGE as Opt[];
  const c1 = { ...list.find((o) => o.value === 'CUSTOM_1')!, isActive: true, label: '样品试用', probability: 30 };
  const rest = list.filter((o) => o.value !== 'CUSTOM_1');
  const values = [rest[0]!, c1, ...rest.slice(1)].map((o) => ({ value: o.value, label: o.label, isActive: o.isActive, probability: o.probability }));
  expect((await call(picklistItem.PUT, { token: a.token, params: { field: 'DEAL_STAGE' }, method: 'PUT', body: { values } })).status).toBe(200);
  const p = (await call(pipelines.POST, { token: a.token, body: { name: '样品管道', stages: ['QUALIFICATION', 'CUSTOM_1', 'NEGOTIATION', 'CLOSED_WON', 'CLOSED_LOST'] } })).json;
  const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
  return { p, acc };
}

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('custom stages R2 forecasts, board and history', () => {
  it('预测加权、看板列与阶段历史 / weighted forecast, board columns and stage history', async () => {
    const { p, acc } = await setup();
    const d = (await call(deals.POST, { token: a.token, body: { name: '样品商机', accountId: acc.id, pipelineId: p.id, stage: 'CUSTOM_1', amount: '1000', currency: 'CNY', expectedCloseDate: '2026-12-20' } })).json;
    const fc = (await call(forecasts.GET, { token: a.token, query: { period: '2026-12', currency: 'CNY' } })).json;
    expect(fc.totals).toMatchObject({ open: '1000.00', weighted: '300.00' });

    const cols = (await call(board.GET, { token: a.token, query: { pipelineId: p.id } })).json.columns as { stage: string; count: number }[];
    expect(cols.map((c) => c.stage)).toEqual(['QUALIFICATION', 'CUSTOM_1', 'NEGOTIATION', 'CLOSED_WON', 'CLOSED_LOST']);
    expect(cols.find((c) => c.stage === 'CUSTOM_1')?.count).toBe(1);

    await call(dealItem.PATCH, { token: a.token, params: { id: d.id }, method: 'PATCH', body: { stage: 'NEGOTIATION' } });
    // 每条历史记录进入的阶段（最新在前）/ each entry records the stage entered (newest first)
    const hist = (await call(stageHistory.GET, { token: a.token, params: { id: d.id } })).json.items as { stage: string }[];
    expect(hist.map((h) => h.stage)).toEqual(['NEGOTIATION', 'CUSTOM_1']);
  });
});

describe('custom stages R2 rules, import and tenants', () => {
  it('评分、工作流、导入与跨组织 / scoring, workflows, import and tenants', async () => {
    const { p, acc } = await setup();
    // 评分：自定义阶段 +25 / scoring: +25 in the custom stage
    const sc = await call(scoring.PUT, { token: a.token, params: { entity: 'deal' }, method: 'PUT', body: { hotScore: 40, warmScore: 20, rules: [{ kind: 'FIELD_EQUALS', field: 'stage', value: 'CUSTOM_1', points: 25 }] } });
    expect(sc.status).toBe(200);
    // 工作流：进入自定义阶段时通知负责人 / workflow: notify the owner on entering the custom stage
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const wf = await call(workflows.POST, { token: a.token, body: { name: '样品提醒', entity: 'DEAL', trigger: 'UPDATE', conditions: [{ field: 'stage', op: 'EQUALS', value: 'CUSTOM_1' }], actions: [{ type: 'NOTIFY', recipient: 'OWNER', message: '准备样品' }] } });
    expect(wf.status).toBe(201);
    const d = (await call(deals.POST, { token: a.token, body: { name: '评分商机', accountId: acc.id, pipelineId: p.id, ownerId: rep.user.id } })).json;
    await call(dealItem.PATCH, { token: a.token, params: { id: d.id }, method: 'PATCH', body: { stage: 'CUSTOM_1' } });
    expect((await prisma.deal.findUniqueOrThrow({ where: { id: d.id } })).score).toBe(25);
    expect((await call(notifications.GET, { token: rep.token })).json.items.map((n: { type: string; title: string }) => n.type)).toContain('WORKFLOW');

    // 导入：按名称识别启用的自定义阶段；未启用的报“已停用” / import: enabled custom stages by name; disabled ones refused
    const csv = `商机名称,关联客户,销售阶段,管道\n导入甲,客户,样品试用,样品管道\n导入乙,客户,CUSTOM_2,`;
    const r = (await call(dealImport.POST, { token: a.token, body: { csv, dryRun: false } })).json;
    expect(r).toMatchObject({ created: 1, errors: [{ row: 3, field: 'stage', reason: 'inactive_option' }] });
    expect((await prisma.deal.findFirstOrThrow({ where: { name: '导入甲' } })).stage).toBe('CUSTOM_1');

    // 其他组织不受影响 / other tenants are unaffected
    const b = await createTenant('B');
    const bStages = (await call(picklists.GET, { token: b.token })).json.fields.DEAL_STAGE as Opt[];
    expect(bStages.find((o) => o.value === 'CUSTOM_1')).toMatchObject({ isActive: false, label: null });
    const bAcc = (await call(accounts.POST, { token: b.token, body: { name: '客户' } })).json;
    expect((await call(deals.POST, { token: b.token, body: { name: 'x', accountId: bAcc.id, stage: 'CUSTOM_1' } })).status).toBe(400);
  });
});
