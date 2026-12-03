/**
 * 商机赢单预测 第一轮：功能测试（数据不足：样本少、只有赢单；已结束商机不预测；基础为到达当前阶段的赢单率并向整体
 * 收缩；阶段越靠后、赢单越多可能性越高；修正因素：负责人、金额区间、客户历史、市场活动，样本不足时不使用；
 * 可能性在 1–99 之间；两年前结束的商机不计入；风险：预计成交日已过、停留过久、30 天无跟进；可见范围与租户隔离）。
 * Deal win prediction round 1: functional tests.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as activities from '@/app/api/activities/route';
import * as campaigns from '@/app/api/campaigns/route';
import * as prediction from '@/app/api/deals/[id]/prediction/route';
import * as deals from '@/app/api/deals/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

const DAY = 86_400_000;
let a: Awaited<ReturnType<typeof createTenant>>;
let rep: Awaited<ReturnType<typeof addUser>>;
let other: Awaited<ReturnType<typeof addUser>>;

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
  rep = await addUser(a.org.id, 'SALES', '销售');
  other = await addUser(a.org.id, 'SALES', '另一个销售');
});

const predict = async (id: string, token = a.token) => call(prediction.GET, { token, params: { id } });
let seq = 0;
/** 新客户 / a new account */
const newAccount = async () => (await call(accounts.POST, { token: a.token, body: { name: `客户${(seq += 1)}` } })).json.id as string;

/**
 * 建一个已结束的商机：经过 path 中的阶段（每段 stayDays 天），daysAgo 天前结束。
 * Create a closed deal that went through `path` (each stay `stayDays` days) and closed `daysAgo` days ago.
 */
async function closedDeal(o: { won: boolean; path?: string[]; ownerId?: string; amount?: string; currency?: string; campaignId?: string; accountId?: string; daysAgo?: number; stayDays?: number }) {
  const accountId = o.accountId ?? (await newAccount());
  const d = (await call(deals.POST, { token: a.token, body: { name: '历史商机', accountId, amount: o.amount ?? '1000', currency: o.currency ?? 'CNY', ownerId: o.ownerId ?? other.user.id, campaignId: o.campaignId ?? null } })).json;
  const final = o.won ? 'CLOSED_WON' : 'CLOSED_LOST';
  await prisma.deal.update({ where: { id: d.id }, data: { stage: final } });
  const path = o.path ?? ['QUALIFICATION', 'PROPOSAL'];
  const stay = o.stayDays ?? 5;
  const end = Date.now() - (o.daysAgo ?? 10) * DAY;
  await prisma.dealStageHistory.deleteMany({ where: { dealId: d.id } });
  await prisma.dealStageHistory.createMany({
    data: [...path, final].map((stage, i) => ({ organizationId: a.org.id, dealId: d.id, stage: stage as never, amount: d.amount, currency: d.currency, changedAt: new Date(end - (path.length - i) * stay * DAY) })),
  });
  return d as { id: string };
}

/** 进行中的商机 / an open deal */
const openDeal = async (body: object = {}, token = a.token) => (await call(deals.POST, { token, body: { name: '进行中', accountId: await newAccount(), amount: '1000', ...body } })).json as { id: string };

describe('deal prediction R1', () => {
  it('数据不足、已结束、可能性范围、两年窗口 / insufficient, closed, range, window', async () => {
    for (let i = 0; i < 9; i++) await closedDeal({ won: i % 2 === 0 });
    const d = await openDeal({ stage: 'PROPOSAL' });
    expect((await predict(d.id)).json).toMatchObject({ status: 'insufficient', closed: 9, won: 5, required: 10 });
    // 两年前结束的不计入 / deals closed over two years ago do not count
    await closedDeal({ won: true, daysAgo: 800 });
    expect((await predict(d.id)).json).toMatchObject({ status: 'insufficient', closed: 9 });
    await closedDeal({ won: false });
    const ok = (await predict(d.id)).json;
    expect(ok).toMatchObject({ status: 'ok', closed: 10, won: 5 });
    expect(ok.probability).toBeGreaterThanOrEqual(1);
    expect(ok.probability).toBeLessThanOrEqual(99);
    // 只有赢单：数据不足 / wins only: insufficient
    await prisma.deal.updateMany({ where: { organizationId: a.org.id, stage: 'CLOSED_LOST' }, data: { stage: 'CLOSED_WON' } });
    expect((await predict(d.id)).json.status).toBe('insufficient');
    // 已结束的商机不预测 / closed deals are not predicted
    const closed = await closedDeal({ won: true });
    expect((await predict(closed.id)).json).toEqual({ status: 'closed', stage: 'CLOSED_WON' });
  });

  it('基础为到达当前阶段的赢单率并收缩；阶段影响可能性 / the stage base rate with shrinkage', async () => {
    // 到达方案报价的 8 个：赢 6；只到需求确认的 6 个：赢 0 / 8 reached PROPOSAL (6 won); 6 stopped at QUALIFICATION (0 won)
    for (let i = 0; i < 8; i++) await closedDeal({ won: i < 6, path: ['QUALIFICATION', 'PROPOSAL'] });
    for (let i = 0; i < 6; i++) await closedDeal({ won: false, path: ['QUALIFICATION'] });
    const overall = (6 + 1) / (14 + 2);
    const atProposal = await openDeal({ stage: 'PROPOSAL' });
    const atQualification = await openDeal({ stage: 'QUALIFICATION' });
    const p1 = (await predict(atProposal.id)).json;
    const p2 = (await predict(atQualification.id)).json;
    expect(p1).toMatchObject({ status: 'ok', overall: Math.round(overall * 100), closed: 14, won: 6 });
    expect(p1.stageRate).toBe(Math.round(((6 + 5 * overall) / (8 + 5)) * 100));
    expect(p2.stageRate).toBe(Math.round(((6 + 5 * overall) / (14 + 5)) * 100));
    expect(p1.probability).toBeGreaterThan(p2.probability);
    // 没有样本到达的阶段：按整体 / a stage no sample reached falls back to the overall rate
    const atNegotiation = await openDeal({ stage: 'NEGOTIATION' });
    expect((await predict(atNegotiation.id)).json.stageRate).toBe(Math.round(overall * 100));
  });

  it('修正因素：负责人、金额、客户历史、市场活动 / factors', async () => {
    const camp = (await call(campaigns.POST, { token: a.token, body: { name: '展会', type: 'EXHIBITION', status: 'ACTIVE' } })).json;
    const repeatAccount = await newAccount();
    const third = await addUser(a.org.id, 'SALES', '第三个销售');
    // 老客户 200 天前已赢单一次 / the repeat account won once 200 days ago
    await closedDeal({ won: true, ownerId: third.user.id, amount: '5000', accountId: repeatAccount, daysAgo: 200 });
    // 销售 rep 的 6 个（都在老客户）：全赢，金额高、来自市场活动；另一销售的 6 个：全输，金额低
    // rep: 6 won on the repeat account, high, campaign; other: 6 lost, low
    for (let i = 0; i < 6; i++) await closedDeal({ won: true, ownerId: rep.user.id, amount: String(100000 + i), campaignId: camp.id, accountId: repeatAccount });
    for (let i = 0; i < 6; i++) await closedDeal({ won: false, ownerId: other.user.id, amount: String(100 + i) });
    // 3 个中等金额（第三个销售）：每个金额区间至少 5 个 / 3 mid-range deals (the third rep): at least five per band
    for (let i = 0; i < 3; i++) await closedDeal({ won: i < 2, ownerId: third.user.id, amount: '5000' });
    const good = await openDeal({ stage: 'PROPOSAL', ownerId: rep.user.id, amount: '200000', campaignId: camp.id, accountId: repeatAccount });
    const bad = await openDeal({ stage: 'PROPOSAL', ownerId: other.user.id, amount: '50' });
    const g = (await predict(good.id)).json;
    const b = (await predict(bad.id)).json;
    expect(g.status).toBe('ok');
    type F = { key: string; group: string; delta: number; samples: number };
    const byKey = (p: { factors: F[] }): Record<string, F> => Object.fromEntries(p.factors.map((f) => [f.key, f]));
    expect(byKey(g).owner).toMatchObject({ group: 'same', samples: 6 });
    expect(byKey(g).owner!.delta).toBeGreaterThan(0);
    expect(byKey(b).owner!.delta).toBeLessThan(0);
    expect(byKey(g).amount).toMatchObject({ group: 'high' });
    expect(byKey(b).amount).toMatchObject({ group: 'low' });
    expect(byKey(g).campaign).toMatchObject({ group: 'yes', samples: 6 });
    expect(byKey(b).campaign).toMatchObject({ group: 'no', samples: 10 });
    expect(byKey(g).account).toMatchObject({ group: 'repeat', samples: 6 });
    expect(byKey(b).account!.group).toBe('new');
    expect(g.probability).toBeGreaterThan(b.probability);
    // 样本不足 5 个的因素不使用；其他币种不计算金额区间 / factors under 5 samples are skipped; another currency has no amount band
    const newOwner = await addUser(a.org.id, 'SALES', '新人');
    const lone = (await predict((await openDeal({ stage: 'PROPOSAL', ownerId: newOwner.user.id, currency: 'USD' })).id)).json;
    expect(lone.factors.map((f: { key: string }) => f.key).sort()).toEqual(['account', 'campaign']);
  });

  it('风险：预计成交日已过、停留过久、无跟进 / risks', async () => {
    for (let i = 0; i < 10; i++) await closedDeal({ won: i % 2 === 0, path: ['QUALIFICATION', 'PROPOSAL'], stayDays: 5 });
    const past = new Date(Date.now() - 3 * DAY).toISOString().slice(0, 10);
    const d = await openDeal({ stage: 'PROPOSAL', expectedCloseDate: past });
    let r = (await predict(d.id)).json;
    expect(r.risks).toEqual([{ key: 'overdue', days: 3 }]);
    // 在方案报价阶段已 40 天（中位数 5 天），且 40 天前创建、没有跟进 / 40 days in PROPOSAL (median 5), created 40 days ago, no activity
    await prisma.dealStageHistory.deleteMany({ where: { dealId: d.id } });
    await prisma.dealStageHistory.createMany({ data: [{ organizationId: a.org.id, dealId: d.id, stage: 'QUALIFICATION', amount: 1000, currency: 'CNY', changedAt: new Date(Date.now() - 45 * DAY) }, { organizationId: a.org.id, dealId: d.id, stage: 'PROPOSAL', amount: 1000, currency: 'CNY', changedAt: new Date(Date.now() - 40 * DAY) }] });
    await prisma.deal.update({ where: { id: d.id }, data: { createdAt: new Date(Date.now() - 45 * DAY) } });
    r = (await predict(d.id)).json;
    expect(r.risks).toEqual([{ key: 'overdue', days: 3 }, { key: 'stalled', days: 40, median: 5 }, { key: 'inactive', days: null }]);
    // 新的跟进清除无跟进提示 / a new activity clears the inactivity risk
    await call(activities.POST, { token: a.token, body: { type: 'CALL', subject: '电话', dealId: d.id } });
    r = (await predict(d.id)).json;
    expect(r.risks.map((x: { key: string }) => x.key)).toEqual(['overdue', 'stalled']);
    // 数据不足时也给出风险 / risks are reported even when data is insufficient
    await prisma.deal.deleteMany({ where: { organizationId: a.org.id, stage: { in: ['CLOSED_WON', 'CLOSED_LOST'] } } });
    expect((await predict(d.id)).json).toMatchObject({ status: 'insufficient', risks: [{ key: 'overdue' }] });
  });

  it('可见范围与租户隔离 / visibility and isolation', async () => {
    for (let i = 0; i < 10; i++) await closedDeal({ won: i % 2 === 0 });
    const adminDeal = await openDeal({ stage: 'PROPOSAL', ownerId: a.user.id });
    const repAccount = (await call(accounts.POST, { token: rep.token, body: { name: '销售的客户' } })).json.id;
    const repDeal = await openDeal({ stage: 'PROPOSAL', ownerId: rep.user.id, accountId: repAccount }, rep.token);
    expect((await predict(adminDeal.id, rep.token)).status).toBe(404);
    expect((await predict(repDeal.id, rep.token)).json.status).toBe('ok');
    const b = await createTenant('B');
    expect((await predict(adminDeal.id, b.token)).status).toBe(404);
    expect((await predict('bad', a.token)).status).toBe(404);
    // 返回只有汇总比率，不含其他商机的 ID 或名称 / only aggregate rates; no other deal ids or names
    const body = JSON.stringify((await predict(repDeal.id, rep.token)).json);
    expect(body).not.toContain('历史商机');
    const ids = await prisma.deal.findMany({ where: { organizationId: a.org.id, stage: 'CLOSED_WON' }, select: { id: true } });
    for (const x of ids) expect(body).not.toContain(x.id);
  });
});
