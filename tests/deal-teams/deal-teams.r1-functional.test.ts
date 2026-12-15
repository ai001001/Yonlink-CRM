/**
 * 商机团队 第一轮：功能测试（保存与读取团队、负责人获得剩余比例、整体替换与清空、审计与新成员通知；校验：合计超过 100、
 * 负责人、重复、停用或其他组织的用户、比例格式、超过 10 人；权限：只能编辑者修改；成员获得只读访问且移除后失去；
 * 换负责人时移除新负责人的成员行；业绩拆分统计按比例计入）。
 * Deal teams round 1: functional tests (save and read the team, the owner gets the rest, whole replacement and
 * clearing, audit and new-member notifications; validation: total over 100, the owner, duplicates, inactive or
 * other-tenant users, split format, more than 10; permissions: editors only; members get read-only access and lose it
 * when removed; changing the owner removes the new owner's member row; split statistics credit by share).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as dealItem from '@/app/api/deals/[id]/route';
import * as team from '@/app/api/deals/[id]/team/route';
import * as deals from '@/app/api/deals/route';
import * as splits from '@/app/api/deals/splits/route';
import * as userItem from '@/app/api/admin/users/[id]/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
let owner: Awaited<ReturnType<typeof addUser>>;
let rep1: Awaited<ReturnType<typeof addUser>>;
let rep2: Awaited<ReturnType<typeof addUser>>;
let deal: { id: string };
const month = new Date().toISOString().slice(0, 7);
const today = new Date().toISOString().slice(0, 10);

const put = (members: object[], token = a.token, id = deal.id) => call(team.PUT, { token, params: { id }, body: { members }, method: 'PUT' });
const get = (token = a.token, id = deal.id) => call(team.GET, { token, params: { id } });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
  owner = await addUser(a.org.id, 'SALES', 'owner');
  rep1 = await addUser(a.org.id, 'SALES', 'rep1');
  rep2 = await addUser(a.org.id, 'SALES', 'rep2');
  const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户', ownerId: owner.user.id } })).json;
  deal = (await call(deals.POST, { token: a.token, body: { name: '大单', accountId: acc.id, ownerId: owner.user.id, amount: '10000', expectedCloseDate: today } })).json;
});

describe('deal teams R1', () => {
  it('保存、读取、审计与通知 / save, read, audit and notify', async () => {
    expect((await get()).json).toEqual({ owner: { id: owner.user.id, name: owner.user.name, splitPercent: '100.00' }, members: [], totalPercent: '0.00' });
    const r = await put([{ userId: rep1.user.id, role: 'PRESALES', splitPercent: 30 }, { userId: rep2.user.id, splitPercent: '12.5' }], owner.token);
    expect(r.status).toBe(200);
    expect(r.json.owner.splitPercent).toBe('57.50');
    expect(r.json.members.map((m: { name: string; role: string; splitPercent: string }) => [m.name, m.role, m.splitPercent])).toEqual([[rep1.user.name, 'PRESALES', '30.00'], [rep2.user.name, 'SALES', '12.50']]);
    // 新成员收到通知 / new members are notified
    expect(await prisma.notification.count({ where: { type: 'RECORD_SHARED', dealId: deal.id } })).toBe(2);
    // 整体替换：移除 rep2，改 rep1 比例；不再通知 rep1 / replace: rep2 removed, rep1 changed, rep1 not notified again
    expect((await put([{ userId: rep1.user.id, role: 'SALES', splitPercent: 40 }], owner.token)).json.totalPercent).toBe('40.00');
    expect(await prisma.notification.count({ where: { type: 'RECORD_SHARED', dealId: deal.id } })).toBe(2);
    // 相同内容不写审计 / no audit for an unchanged team
    await put([{ userId: rep1.user.id, role: 'SALES', splitPercent: '40.00' }], owner.token);
    expect((await put([], owner.token)).json.members).toEqual([]);
    const logs = await prisma.auditLog.findMany({ where: { action: 'deal.team', entityId: deal.id }, orderBy: { createdAt: 'asc' } });
    expect(logs).toHaveLength(3);
    expect((logs[0]!.changes as { after: unknown[] }).after).toEqual([{ userId: rep1.user.id, role: 'PRESALES', splitPercent: '30.00' }, { userId: rep2.user.id, role: 'SALES', splitPercent: '12.50' }]);
  });

  it('校验 / validation', async () => {
    const details = async (members: object[]) => (await put(members)).json.error?.details;
    expect(await details([{ userId: rep1.user.id, splitPercent: 60 }, { userId: rep2.user.id, splitPercent: 41 }])).toEqual({ members: ['total_over_100'] });
    expect(await details([{ userId: owner.user.id, splitPercent: 10 }])).toEqual({ members: ['owner'] });
    const b = await createTenant('B');
    expect(await details([{ userId: b.user.id }])).toEqual({ members: ['invalid_user'] });
    const gone = await addUser(a.org.id, 'SALES', 'gone');
    await call(userItem.PATCH, { token: a.token, params: { id: gone.user.id }, body: { isActive: false }, method: 'PATCH' });
    expect(await details([{ userId: gone.user.id }])).toEqual({ members: ['invalid_user'] });
    for (const members of [
      [{ userId: rep1.user.id }, { userId: rep1.user.id }],
      [{ userId: rep1.user.id, splitPercent: -1 }],
      [{ userId: rep1.user.id, splitPercent: 101 }],
      [{ userId: rep1.user.id, splitPercent: '1.234' }],
      [{ userId: rep1.user.id, role: 'BOSS' }],
      [{ userId: rep1.user.id, dealId: deal.id }],
      Array.from({ length: 11 }, () => ({ userId: rep1.user.id })),
    ]) expect((await put(members)).status).toBe(400);
    // 恰好 100% 可以，负责人为 0 / exactly 100% works and the owner gets 0
    expect((await put([{ userId: rep1.user.id, splitPercent: 100 }])).json.owner.splitPercent).toBe('0.00');
  });

  it('权限与访问 / permissions and access', async () => {
    // 成员之前看不到 / not visible before joining
    expect((await call(dealItem.GET, { token: rep1.token, params: { id: deal.id } })).status).toBe(404);
    expect((await put([{ userId: rep2.user.id }], rep1.token)).status).toBe(404);
    await put([{ userId: rep1.user.id, splitPercent: 20 }], owner.token);
    // 成员只读 / members read-only
    expect((await call(dealItem.GET, { token: rep1.token, params: { id: deal.id } })).status).toBe(200);
    expect((await get(rep1.token)).status).toBe(200);
    expect((await call(dealItem.PATCH, { token: rep1.token, params: { id: deal.id }, body: { description: 'x' }, method: 'PATCH' })).status).toBe(403);
    expect((await put([{ userId: rep1.user.id, splitPercent: 90 }], rep1.token)).status).toBe(403);
    expect((await call(deals.GET, { token: rep1.token })).json.items.map((d: { id: string }) => d.id)).toContain(deal.id);
    // 移除后失去访问 / access ends when removed
    await put([], owner.token);
    expect((await call(dealItem.GET, { token: rep1.token, params: { id: deal.id } })).status).toBe(404);
    const b = await createTenant('B');
    expect((await get(b.token)).status).toBe(404);
    expect((await call(team.GET, { params: { id: deal.id } })).status).toBe(401);
  });

  it('换负责人与业绩拆分 / owner change and splits', async () => {
    await put([{ userId: rep1.user.id, splitPercent: 30 }, { userId: rep2.user.id, splitPercent: 20 }]);
    let s = (await call(splits.GET, { token: a.token, query: { period: month, currency: 'CNY' } })).json;
    expect(s.rows.map((r: { name: string; open: string; openDeals: number }) => [r.name, r.open, r.openDeals])).toEqual([[owner.user.name, '5000.00', 1], [rep1.user.name, '3000.00', 1], [rep2.user.name, '2000.00', 1]]);
    // 赢单 / won
    await call(dealItem.PATCH, { token: a.token, params: { id: deal.id }, body: { stage: 'CLOSED_WON' }, method: 'PATCH' });
    s = (await call(splits.GET, { token: a.token, query: { period: month } })).json;
    expect(s.rows.find((r: { name: string }) => r.name === rep1.user.name)).toMatchObject({ won: '3000.00', wonDeals: 1, open: '0.00' });
    // 销售只看到自己的行 / reps see their own row only
    expect((await call(splits.GET, { token: rep1.token, query: { period: month } })).json.rows.map((r: { name: string }) => r.name)).toEqual([rep1.user.name]);
    expect((await call(splits.GET, { token: a.token, query: { period: '2026-13' } })).status).toBe(400);
    // 换负责人为 rep1：rep1 的成员行被移除，负责人获得 80% / ownership moves to rep1: the member row goes, the owner gets 80%
    await call(dealItem.PATCH, { token: a.token, params: { id: deal.id }, body: { ownerId: rep1.user.id }, method: 'PATCH' });
    const t2 = (await get()).json;
    expect([t2.owner.name, t2.owner.splitPercent, t2.members.map((m: { name: string }) => m.name)]).toEqual([rep1.user.name, '80.00', [rep2.user.name]]);
  });
});
