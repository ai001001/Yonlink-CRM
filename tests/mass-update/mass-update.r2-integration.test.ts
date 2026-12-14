/**
 * 批量修改任意字段 第二轮：集成测试（逐条套用字段只读权限、记录锁定规则与待审批：不能修改的记录逐条失败并给出错误码，
 * 其余照常修改；布局规则的必填在批量修改时同样检查）。
 * Mass update round 2: integration tests (read-only field security, record lock rules and pending approvals apply
 * per record: blocked records fail with their codes while the rest change; layout-rule requirements are enforced too).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as processes from '@/app/api/approval-processes/route';
import * as dealBulk from '@/app/api/deals/bulk/route';
import * as deals from '@/app/api/deals/route';
import * as accounts from '@/app/api/accounts/route';
import * as fieldPerms from '@/app/api/field-permissions/route';
import * as layoutRules from '@/app/api/layout-rules/route';
import * as leadBulk from '@/app/api/leads/bulk/route';
import * as leads from '@/app/api/leads/route';
import * as approvals from '@/app/api/record-approvals/route';
import * as locks from '@/app/api/record-locks/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('mass update R2', () => {
  it('字段权限 / field security', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const l = (await call(leads.POST, { token: rep.token, body: { name: '线索' } })).json;
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'LEAD', role: 'SALES', rules: { phone: 'READ_ONLY' } }, method: 'PUT' });
    const r = (await call(leadBulk.POST, { token: rep.token, body: { action: 'update', ids: [l.id], field: 'phone', value: '13800000000' } })).json;
    expect(r.failed.map((f: { code: string }) => f.code)).toEqual(['FORBIDDEN']);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: l.id } })).phone).toBeNull();
    expect((await call(leadBulk.POST, { token: rep.token, body: { action: 'update', ids: [l.id], field: 'title', value: '可以改' } })).json.succeeded).toEqual([l.id]);
  });

  it('锁定与审批 / locks and approvals', async () => {
    const mgr = await addUser(a.org.id, 'MANAGER', 'mgr');
    const acc = (await call(accounts.POST, { token: mgr.token, body: { name: '客户' } })).json;
    const won = (await call(deals.POST, { token: mgr.token, body: { name: '赢单', accountId: acc.id, stage: 'CLOSED_WON' } })).json;
    const nego = (await call(deals.POST, { token: mgr.token, body: { name: '谈判', accountId: acc.id, stage: 'NEGOTIATION' } })).json;
    const open = (await call(deals.POST, { token: mgr.token, body: { name: '进行中', accountId: acc.id } })).json;
    await call(locks.POST, { token: a.token, body: { name: '赢单锁定', entity: 'DEAL', conditions: [{ field: 'stage', op: 'EQUALS', value: 'CLOSED_WON' }] } });
    await call(processes.POST, { token: a.token, body: { name: '谈判审批', entity: 'DEAL', conditions: [{ field: 'stage', op: 'EQUALS', value: 'NEGOTIATION' }], approverRole: 'ADMIN' } });
    await call(approvals.POST, { token: mgr.token, body: { entity: 'DEAL', recordId: nego.id } });
    const r = (await call(dealBulk.POST, { token: mgr.token, body: { action: 'update', ids: [won.id, nego.id, open.id], field: 'description', value: '统一说明' } })).json;
    expect(r.succeeded).toEqual([open.id]);
    expect(r.failed.map((f: { id: string; code: string }) => [f.id, f.code])).toEqual([[won.id, 'RECORD_LOCKED'], [nego.id, 'APPROVAL_PENDING']]);
  });

  it('布局规则必填 / layout-rule requirements', async () => {
    await call(layoutRules.POST, { token: a.token, body: { name: '合格须填公司', entity: 'LEAD', conditions: [{ field: 'status', op: 'EQUALS', value: 'QUALIFIED' }], requireFields: ['company'] } });
    const withCo = (await call(leads.POST, { token: a.token, body: { name: '有公司', company: '甲' } })).json;
    const noCo = (await call(leads.POST, { token: a.token, body: { name: '无公司' } })).json;
    const r = (await call(leadBulk.POST, { token: a.token, body: { action: 'update', ids: [withCo.id, noCo.id], field: 'status', value: 'QUALIFIED' } })).json;
    expect(r.succeeded).toEqual([withCo.id]);
    expect(r.failed.map((f: { id: string; code: string }) => [f.id, f.code])).toEqual([[noCo.id, 'VALIDATION_ERROR']]);
  });
});
