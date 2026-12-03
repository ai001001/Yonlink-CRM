/**
 * 商机赢单预测 第二轮：集成测试（演示数据可得到预测；区域成员可看区域内他人商机的预测；同一商机对不同查看者结果一致
 * （统计使用全组织样本）；推进阶段后可能性变化；300 个样本时一次预测在 2 秒内）。
 * Deal win prediction round 2: integration tests.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as dealItem from '@/app/api/deals/[id]/route';
import * as prediction from '@/app/api/deals/[id]/prediction/route';
import * as deals from '@/app/api/deals/route';
import * as territories from '@/app/api/territories/route';
import { hashToken } from '@/server/auth';
import { prisma } from '@/server/db';
import { randomBytes } from 'node:crypto';
import { DEMO_ORG_NAME, DEMO_USERS } from '../../prisma/demo-data';
import { seedDemo } from '../../prisma/seed-demo';
import { addUser, call, createTenant, resetDb } from '../helpers';

const DAY = 86_400_000;
let a: Awaited<ReturnType<typeof createTenant>>;

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

/** 批量造已结束商机（直接写库，阶段历史两段）/ bulk closed deals written directly (two history rows each) */
async function bulkClosed(n: number, accountId: string, ownerId: string) {
  for (let i = 0; i < n; i += 50) {
    const rows = Array.from({ length: Math.min(50, n - i) }, (_, k) => ({ id: crypto.randomUUID(), organizationId: a.org.id, accountId, ownerId, name: `样本${i + k}`, amount: 1000 + i + k, stage: ((i + k) % 3 === 0 ? 'CLOSED_WON' : 'CLOSED_LOST') as never }));
    await prisma.deal.createMany({ data: rows });
    await prisma.dealStageHistory.deleteMany({ where: { dealId: { in: rows.map((r) => r.id) } } });
    await prisma.dealStageHistory.createMany({
      data: rows.flatMap((r) => [
        { organizationId: a.org.id, dealId: r.id, stage: 'PROPOSAL' as never, amount: r.amount, currency: 'CNY', changedAt: new Date(Date.now() - 30 * DAY) },
        { organizationId: a.org.id, dealId: r.id, stage: r.stage, amount: r.amount, currency: 'CNY', changedAt: new Date(Date.now() - 20 * DAY) },
      ]),
    });
  }
}

describe('deal prediction R2', () => {
  it('演示数据可得到预测 / demo data yields predictions', async () => {
    await seedDemo({ reset: true });
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const u = await prisma.user.findFirstOrThrow({ where: { organizationId: org.id, email: DEMO_USERS.find((d) => d.key === 'manager')!.email } });
    const token = randomBytes(32).toString('base64url');
    await prisma.session.create({ data: { userId: u.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 3600_000) } });
    const open = await prisma.deal.findFirstOrThrow({ where: { organizationId: org.id, stage: { notIn: ['CLOSED_WON', 'CLOSED_LOST'] } } });
    const r = (await call(prediction.GET, { token, params: { id: open.id } })).json;
    const won = await prisma.deal.count({ where: { organizationId: org.id, stage: 'CLOSED_WON' } });
    const lost = await prisma.deal.count({ where: { organizationId: org.id, stage: 'CLOSED_LOST' } });
    // 演示商机都在两年内结束：按演示数据的数量确定期望 / demo deals all closed within two years: the expectation follows the demo counts
    expect(won + lost).toBeGreaterThanOrEqual(10);
    expect(won).toBeGreaterThan(0);
    expect(lost).toBeGreaterThan(0);
    expect(r).toMatchObject({ status: 'ok', closed: won + lost, won });
  });

  it('区域范围、结果与查看者无关、推进阶段、性能 / territory, viewer-independent, stage change, performance', async () => {
    const owner = await addUser(a.org.id, 'SALES', '负责人');
    const member = await addUser(a.org.id, 'SALES', '区域成员');
    const ter = (await call(territories.POST, { token: a.token, body: { name: '华东', memberIds: [member.user.id] } })).json;
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '区域客户', ownerId: owner.user.id, territoryId: ter.id } })).json;
    await bulkClosed(300, acc.id, owner.user.id);
    const deal = (await call(deals.POST, { token: a.token, body: { name: '区域商机', accountId: acc.id, amount: '1000', ownerId: owner.user.id, stage: 'QUALIFICATION' } })).json;
    const started = Date.now();
    const asAdmin = (await call(prediction.GET, { token: a.token, params: { id: deal.id } })).json;
    expect(Date.now() - started).toBeLessThan(2000);
    expect(asAdmin).toMatchObject({ status: 'ok', closed: 300, won: 100 });
    // 区域成员可看，结果与管理员一致 / the territory member sees the same result
    expect((await call(prediction.GET, { token: member.token, params: { id: deal.id } })).json).toEqual(asAdmin);
    // 推进到方案报价：基础变为到达该阶段的赢单率 / moving to PROPOSAL changes the base to that stage's rate
    await call(dealItem.PATCH, { token: a.token, params: { id: deal.id }, body: { stage: 'PROPOSAL' }, method: 'PATCH' });
    const moved = (await call(prediction.GET, { token: a.token, params: { id: deal.id } })).json;
    expect(moved.stageRate).toBe(Math.round(((100 + 5 * (101 / 302)) / (300 + 5)) * 100));
    expect(asAdmin.stageRate).toBe(Math.round((101 / 302) * 100));
    // 赢单后不再预测 / no prediction once won
    await call(dealItem.PATCH, { token: a.token, params: { id: deal.id }, body: { stage: 'CLOSED_WON' }, method: 'PATCH' });
    expect((await call(prediction.GET, { token: a.token, params: { id: deal.id } })).json).toEqual({ status: 'closed', stage: 'CLOSED_WON' });
  });
});
