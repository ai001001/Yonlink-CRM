/**
 * 商机团队 第二轮：集成测试（锁定与待审批的商机不能改团队；字段权限对成员同样生效；删除商机时团队一并删除、恢复后团队
 * 不恢复；数据库兜底：合计超过 100、负责人成员；并发保存只留一种结果且合计不超过 100；演示数据与各角色可见数量）。
 * Deal teams round 2: integration tests (locked and pending deals cannot change their team; field security applies to
 * members; deleting a deal removes its team and restoring does not bring it back; database guards: total over 100 and
 * the owner as a member; concurrent saves leave one result within 100; demo data and per-role visibility).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { DEMO_ORG_NAME } from '../../prisma/demo-data';
import { seedDemo } from '../../prisma/seed-demo';
import * as accounts from '@/app/api/accounts/route';
import * as dealItem from '@/app/api/deals/[id]/route';
import * as team from '@/app/api/deals/[id]/team/route';
import * as deals from '@/app/api/deals/route';
import * as fieldPerms from '@/app/api/field-permissions/route';
import * as processes from '@/app/api/approval-processes/route';
import * as approvals from '@/app/api/record-approvals/route';
import * as locks from '@/app/api/record-locks/route';
import * as restore from '@/app/api/recycle-bin/[id]/restore/route';
import { hashToken } from '@/server/auth';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
let mgr: Awaited<ReturnType<typeof addUser>>;
let rep: Awaited<ReturnType<typeof addUser>>;
let accId: string;
const newDeal = async (name: string, extra: object = {}) => (await call(deals.POST, { token: mgr.token, body: { name, accountId: accId, amount: '1000', ...extra } })).json as { id: string };
const put = (id: string, members: object[], token = mgr.token) => call(team.PUT, { token, params: { id }, body: { members }, method: 'PUT' });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
  mgr = await addUser(a.org.id, 'MANAGER', 'mgr');
  rep = await addUser(a.org.id, 'SALES', 'rep');
  accId = (await call(accounts.POST, { token: mgr.token, body: { name: '客户' } })).json.id;
});

describe('deal teams R2', () => {
  it('锁定与审批 / locks and approvals', async () => {
    await call(locks.POST, { token: a.token, body: { name: '赢单锁定', entity: 'DEAL', conditions: [{ field: 'stage', op: 'EQUALS', value: 'CLOSED_WON' }] } });
    const won = await newDeal('赢单', { stage: 'CLOSED_WON' });
    expect((await put(won.id, [{ userId: rep.user.id }])).status).toBe(423);
    await call(processes.POST, { token: a.token, body: { name: '谈判审批', entity: 'DEAL', conditions: [{ field: 'stage', op: 'EQUALS', value: 'NEGOTIATION' }], approverRole: 'ADMIN' } });
    const nego = await newDeal('谈判', { stage: 'NEGOTIATION' });
    await call(approvals.POST, { token: mgr.token, body: { entity: 'DEAL', recordId: nego.id } });
    expect((await put(nego.id, [{ userId: rep.user.id }])).json.error.code).toBe('APPROVAL_PENDING');
    expect(await prisma.dealTeamMember.count()).toBe(0);
  });

  it('字段权限对成员生效 / field security applies to members', async () => {
    const d = await newDeal('带描述', { description: '内部说明' });
    await put(d.id, [{ userId: rep.user.id }]);
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'DEAL', role: 'SALES', rules: { description: 'HIDDEN' } }, method: 'PUT' });
    const seen = (await call(dealItem.GET, { token: rep.token, params: { id: d.id } })).json;
    expect(seen.name).toBe('带描述');
    expect(seen.description).toBeUndefined();
  });

  it('删除与恢复 / deletion and restore', async () => {
    const d = await newDeal('要删除');
    await put(d.id, [{ userId: rep.user.id, splitPercent: 50 }]);
    expect((await call(dealItem.DELETE, { token: mgr.token, params: { id: d.id }, method: 'DELETE' })).status).toBe(204);
    expect(await prisma.dealTeamMember.count()).toBe(0);
    const item = await prisma.recycleBinItem.findFirstOrThrow({ where: { entityId: d.id } });
    expect((await call(restore.POST, { token: a.token, params: { id: item.id } })).status).toBe(200);
    expect((await call(team.GET, { token: mgr.token, params: { id: d.id } })).json.members).toEqual([]);
    expect((await call(dealItem.GET, { token: rep.token, params: { id: d.id } })).status).toBe(404);
  });

  it('数据库兜底与并发 / database guards and concurrency', async () => {
    const d = await newDeal('兜底');
    const base = { organizationId: a.org.id, dealId: d.id };
    await prisma.dealTeamMember.create({ data: { ...base, userId: rep.user.id, splitPercent: '60' } });
    const other = await addUser(a.org.id, 'SALES', 'other');
    await expect(prisma.dealTeamMember.create({ data: { ...base, userId: other.user.id, splitPercent: '41' } })).rejects.toThrow(/exceed/);
    await expect(prisma.dealTeamMember.create({ data: { ...base, userId: mgr.user.id } })).rejects.toThrow(/owner/);
    await expect(prisma.dealTeamMember.update({ where: { organizationId_dealId_userId: { ...base, userId: rep.user.id } }, data: { splitPercent: '101' } })).rejects.toThrow();
    // 并发保存两种方案：结果是其中之一，合计不超过 100 / two concurrent saves: one wins, the total stays within 100
    const plans = [[{ userId: rep.user.id, splitPercent: 70 }], [{ userId: other.user.id, splitPercent: 70 }]];
    const results = await Promise.all(plans.map((p) => put(d.id, p)));
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    const rows = await prisma.dealTeamMember.findMany({ where: { dealId: d.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.splitPercent.toString()).toBe('70');
  });

  it('演示数据 / demo data', async () => {
    await seedDemo();
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const rows = await prisma.dealTeamMember.findMany({ where: { organizationId: org.id }, include: { deal: { select: { name: true, currency: true, owner: { select: { email: true } } } }, user: { select: { email: true } } } });
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => ['sales1@demo.yonlink.test', 'sales2@demo.yonlink.test'].includes(r.deal.owner?.email ?? '') && r.deal.currency === 'USD' && r.deal.name.includes('【演示】'))).toBe(true);
    // 王芳可以看到她所在团队的陈静的商机 / 王芳 can view 陈静's deal whose team she is on
    const user = await prisma.user.findUniqueOrThrow({ where: { email: 'sales1@demo.yonlink.test' } });
    const token = `t${Math.random().toString(36).slice(2)}${'x'.repeat(30)}`;
    await prisma.session.create({ data: { userId: user.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 3600_000) } });
    for (const r of rows.filter((x) => x.userId === user.id)) expect((await call(dealItem.GET, { token, params: { id: r.dealId } })).status).toBe(200);
  });
});
