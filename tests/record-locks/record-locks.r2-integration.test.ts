/**
 * 记录锁定规则 第二轮：集成测试（线索按自定义下拉锁定：不能修改、删除、转化，批量修改与删除逐条失败；客户锁定后不能
 * 参与合并；多个条件全部满足才锁定，条件字段停用后不再锁定；演示数据：赢单商机锁定、经理豁免，销售修改被拒）。
 * Record lock rules round 2: integration tests (leads locked by a custom picklist: no edits, deletes or conversion,
 * bulk edits and deletes fail per record; locked accounts cannot be merged; all conditions must hold, a deactivated
 * condition field unlocks; demo data: won deals locked with managers exempt, reps refused).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accountItem from '@/app/api/accounts/[id]/route';
import * as accounts from '@/app/api/accounts/route';
import * as fieldItem from '@/app/api/custom-fields/[id]/route';
import * as fields from '@/app/api/custom-fields/route';
import * as merge from '@/app/api/duplicates/merge/route';
import * as leadBulk from '@/app/api/leads/bulk/route';
import * as convert from '@/app/api/leads/[id]/convert/route';
import * as leadItem from '@/app/api/leads/[id]/route';
import * as leads from '@/app/api/leads/route';
import * as locks from '@/app/api/record-locks/route';
import * as lockStatus from '@/app/api/record-locks/status/route';
import { prisma } from '@/server/db';
import { seedDemo } from '../../prisma/seed-demo';
import { DEMO_LOCK_RULE, DEMO_ORG_NAME } from '../../prisma/demo-data';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('record locks R2', () => {
  it('线索：自定义下拉、转化与批量 / leads: custom picklist, conversion and bulk', async () => {
    const mgr = await addUser(a.org.id, 'MANAGER', 'mgr');
    const f = (await call(fields.POST, { token: a.token, body: { entity: 'LEAD', label: '合同状态', type: 'PICKLIST', options: ['草拟', '已签署'] } })).json;
    const rule = await call(locks.POST, { token: a.token, body: { name: '已签署锁定', entity: 'LEAD', conditions: [{ field: `custom.${f.key}`, op: 'EQUALS', value: '已签署' }, { field: 'company', op: 'NOT_EMPTY' }] } });
    expect(rule.status).toBe(201);
    const signed = (await call(leads.POST, { token: mgr.token, body: { name: '已签线索', company: '甲公司', custom: { [f.key]: '已签署' } } })).json;
    const noCompany = (await call(leads.POST, { token: mgr.token, body: { name: '无公司线索', custom: { [f.key]: '已签署' } } })).json;
    const draft = (await call(leads.POST, { token: mgr.token, body: { name: '草拟线索', company: '乙公司', custom: { [f.key]: '草拟' } } })).json;

    // 两个条件都满足才锁定 / both conditions must hold
    const patch = (id: string, body: object) => call(leadItem.PATCH, { token: mgr.token, params: { id }, body, method: 'PATCH' });
    expect((await patch(signed.id, { phone: '123' })).status).toBe(423);
    expect((await patch(noCompany.id, { phone: '123' })).status).toBe(200);
    expect((await patch(draft.id, { phone: '123' })).status).toBe(200);
    expect((await call(convert.POST, { token: mgr.token, params: { id: signed.id }, body: { account: { mode: 'new' } } })).status).toBe(423);
    expect((await call(leadItem.DELETE, { token: mgr.token, params: { id: signed.id }, method: 'DELETE' })).status).toBe(423);

    // 批量：锁定的逐条失败，其余成功 / bulk: locked records fail one by one, the rest succeed
    const bulk = (await call(leadBulk.POST, { token: mgr.token, body: { action: 'status', ids: [signed.id, draft.id], status: 'CONTACTED' } })).json;
    expect(bulk.succeeded).toEqual([draft.id]);
    expect(bulk.failed).toEqual([{ id: signed.id, code: 'RECORD_LOCKED', message: expect.any(String) }]);
    const del = (await call(leadBulk.POST, { token: mgr.token, body: { action: 'delete', ids: [signed.id] } })).json;
    expect(del.failed.map((x: { code: string }) => x.code)).toEqual(['RECORD_LOCKED']);
    expect(await prisma.lead.count({ where: { id: signed.id } })).toBe(1);

    // 条件字段停用后不再锁定 / a deactivated condition field unlocks
    await call(fieldItem.PATCH, { token: a.token, params: { id: f.id }, body: { isActive: false }, method: 'PATCH' });
    expect((await call(lockStatus.GET, { token: mgr.token, query: { entity: 'LEAD', recordId: signed.id } })).json.locked).toBe(false);
    expect((await patch(signed.id, { phone: '456' })).status).toBe(200);
  });

  it('客户：修改与合并 / accounts: edits and merges', async () => {
    const mgr = await addUser(a.org.id, 'MANAGER', 'mgr');
    await call(locks.POST, { token: a.token, body: { name: '有行业锁定', entity: 'ACCOUNT', conditions: [{ field: 'industry', op: 'NOT_EMPTY' }] } });
    const master = (await call(accounts.POST, { token: mgr.token, body: { name: '星河集团' } })).json;
    const dup = (await call(accounts.POST, { token: mgr.token, body: { name: '星河集团有限公司', industry: 'MANUFACTURING' } })).json;
    expect((await call(accountItem.PATCH, { token: mgr.token, params: { id: dup.id }, body: { phone: '1' }, method: 'PATCH' })).status).toBe(423);
    expect((await call(accountItem.PATCH, { token: mgr.token, params: { id: master.id }, body: { phone: '1' }, method: 'PATCH' })).status).toBe(200);
    // 锁定的客户不能作为重复记录被合并 / a locked account cannot be merged away
    const r = await call(merge.POST, { token: mgr.token, body: { entity: 'accounts', masterId: master.id, duplicateIds: [dup.id], fields: {} } });
    expect(r.status).toBe(423);
    expect(await prisma.account.count({ where: { organizationId: a.org.id } })).toBe(2);
    // 管理员可以合并 / admins may merge
    expect((await call(merge.POST, { token: a.token, body: { entity: 'accounts', masterId: master.id, duplicateIds: [dup.id], fields: {} } })).status).toBe(200);
  });

  it('演示数据 / demo data', async () => {
    await seedDemo({ reset: true });
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const rule = await prisma.recordLockRule.findFirstOrThrow({ where: { organizationId: org.id } });
    expect(rule).toMatchObject({ name: DEMO_LOCK_RULE.name, entity: 'DEAL', exemptRoles: ['MANAGER'], isActive: true });
    const won = await prisma.deal.findFirstOrThrow({ where: { organizationId: org.id, stage: 'CLOSED_WON', owner: { role: 'SALES' } }, include: { owner: true } });
    const mgr = await prisma.user.findFirstOrThrow({ where: { organizationId: org.id, role: 'MANAGER' } });
    // 用会话调用：销售被拒，经理可以 / via sessions: the rep is refused, the manager may
    const session = async (userId: string) => {
      const token = `t-${userId}-${Date.now()}`;
      const { hashToken } = await import('@/server/auth');
      await prisma.session.create({ data: { userId, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 3600_000) } });
      return token;
    };
    const repToken = await session(won.ownerId!);
    const mgrToken = await session(mgr.id);
    const { PATCH } = await import('@/app/api/deals/[id]/route');
    expect((await call(PATCH, { token: repToken, params: { id: won.id }, body: { description: 'x' }, method: 'PATCH' })).status).toBe(423);
    expect((await call(lockStatus.GET, { token: mgrToken, query: { entity: 'DEAL', recordId: won.id } })).json).toMatchObject({ locked: true, canEdit: true, rule: { name: DEMO_LOCK_RULE.name } });
  });
});
