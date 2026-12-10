/**
 * 记录锁定规则 第一轮：功能测试（规则校验、名称唯一、上限、权限与审计；赢单商机被锁定后经理与负责人不能修改、删除、
 * 改产品明细，管理员可以；豁免经理后经理可以而负责人仍不行；停用或删除规则后解锁；不满足条件的记录不受影响；锁定后不能
 * 通过修改条件字段解锁；备注仍可添加；锁定状态接口；其他组织 404）。
 * Record lock rules round 1: functional tests (rule validation, unique names, limit, permissions and audit; won deals
 * locked against managers and owners for edits, deletes and line items while admins may; exempting managers lets
 * them through but not the owner; deactivating or deleting the rule unlocks; non-matching records are unaffected; a
 * lock cannot be lifted by editing the condition field; notes still work; the status endpoint; other tenants 404).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as dealItems from '@/app/api/deals/[id]/items/route';
import * as dealItem from '@/app/api/deals/[id]/route';
import * as deals from '@/app/api/deals/route';
import * as notes from '@/app/api/notes/route';
import * as products from '@/app/api/products/route';
import * as lockItem from '@/app/api/record-locks/[id]/route';
import * as lockStatus from '@/app/api/record-locks/status/route';
import * as locks from '@/app/api/record-locks/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const details = (r: { json: { error?: { details?: unknown } } }) => r.json.error?.details;
const WON = [{ field: 'stage', op: 'EQUALS', value: 'CLOSED_WON' }];
const newRule = (body: object, token = a.token) => call(locks.POST, { token, body: { name: '赢单锁定', entity: 'DEAL', conditions: WON, ...body } });
const patchDeal = (id: string, body: object, token = a.token) => call(dealItem.PATCH, { token, params: { id }, body, method: 'PATCH' });
const status = (recordId: string, token = a.token) => call(lockStatus.GET, { token, query: { entity: 'DEAL', recordId } });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('record locks R1', () => {
  it('规则维护 / rule maintenance', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const mgr = await addUser(a.org.id, 'MANAGER', 'mgr');
    // 校验 / validation
    expect(details(await newRule({ conditions: [{ field: 'nope', op: 'EQUALS', value: 'x' }] }))).toEqual({ 'conditions.0.field': ['invalid_field'] });
    expect(details(await newRule({ conditions: [{ field: 'stage', op: 'EQUALS', value: 'NOPE' }] }))).toEqual({ 'conditions.0.value': ['invalid_value'] });
    expect(details(await newRule({ conditions: [{ field: 'name', op: 'EQUALS', value: 'x' }] }))).toEqual({ 'conditions.0.op': ['invalid_op'] });
    expect((await newRule({ conditions: [] })).status).toBe(400);
    expect((await newRule({ entity: 'CONTACT' })).status).toBe(400);
    expect((await newRule({ exemptRoles: ['ADMIN'] })).status).toBe(400);
    expect((await newRule({ exemptRoles: ['MANAGER', 'MANAGER'] })).status).toBe(400);
    expect((await newRule({ organizationId: a.org.id })).status).toBe(400);

    // 权限：销售不能维护；经理可以 / permissions: reps cannot, managers can
    expect((await newRule({}, rep.token)).status).toBe(403);
    expect((await call(locks.GET, { token: rep.token })).status).toBe(403);
    const rule = await newRule({}, mgr.token);
    expect(rule.status).toBe(201);
    expect(rule.json).toMatchObject({ name: '赢单锁定', entity: 'DEAL', exemptRoles: [], isActive: true, createdBy: { id: mgr.user.id } });
    // 名称不区分大小写唯一 / names unique case-insensitively
    expect(details(await newRule({ name: '赢单锁定' }))).toEqual({ name: ['taken'] });
    const lower = await newRule({ name: 'Won Lock' });
    expect(details(await newRule({ name: 'WON LOCK' }))).toEqual({ name: ['taken'] });

    // 修改与审计 / update and audit
    const patched = await call(lockItem.PATCH, { token: a.token, params: { id: rule.json.id }, body: { exemptRoles: ['MANAGER'], isActive: false }, method: 'PATCH' });
    expect(patched.json).toMatchObject({ exemptRoles: ['MANAGER'], isActive: false });
    expect((await call(lockItem.PATCH, { token: a.token, params: { id: rule.json.id }, body: { entity: 'LEAD' }, method: 'PATCH' })).status).toBe(400);
    expect((await call(lockItem.DELETE, { token: a.token, params: { id: lower.json.id }, method: 'DELETE' })).status).toBe(204);
    const actions = (await prisma.auditLog.findMany({ where: { entityType: 'recordlock' }, orderBy: { createdAt: 'asc' } })).map((l) => l.action);
    expect(actions).toEqual(['recordlock.create', 'recordlock.create', 'recordlock.update', 'recordlock.delete']);

    // 其他组织看不到、改不了 / other tenants cannot see or change rules
    const b = await createTenant('B');
    expect((await call(locks.GET, { token: b.token })).json.items).toEqual([]);
    expect((await call(lockItem.PATCH, { token: b.token, params: { id: rule.json.id }, body: { isActive: true }, method: 'PATCH' })).status).toBe(404);
    expect((await call(lockItem.DELETE, { token: b.token, params: { id: rule.json.id }, method: 'DELETE' })).status).toBe(404);

    // 上限 20 / limit of 20
    for (let i = 0; i < 19; i++) await newRule({ name: `规则${i}` });
    expect((await call(locks.GET, { token: a.token })).json.items).toHaveLength(20);
    expect(details(await newRule({ name: '多余' }))).toEqual({ rules: ['limit'] });
  });

  it('锁定与豁免 / locking and exemptions', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const mgr = await addUser(a.org.id, 'MANAGER', 'mgr');
    const acc = (await call(accounts.POST, { token: rep.token, body: { name: '销售客户' } })).json;
    const won = (await call(deals.POST, { token: rep.token, body: { name: '赢单商机', accountId: acc.id } })).json;
    const open = (await call(deals.POST, { token: rep.token, body: { name: '进行中商机', accountId: acc.id } })).json;
    await patchDeal(won.id, { stage: 'CLOSED_WON' }, rep.token);
    const product = (await call(products.POST, { token: a.token, body: { sku: 'P-1', name: '产品', unitPrice: '10' } })).json;
    const rule = (await newRule({})).json;

    // 负责人与经理：不能修改、删除、改明细；错误给出规则名称 / owner and manager: no edits, deletes or items; the error names the rule
    for (const token of [rep.token, mgr.token]) {
      const r = await patchDeal(won.id, { description: '改' }, token);
      expect(r.status).toBe(423);
      expect(r.json.error).toMatchObject({ code: 'RECORD_LOCKED', details: { record: ['locked'], rule: ['赢单锁定'] } });
      // 不能通过改阶段自行解锁 / the stage cannot be changed to lift the lock
      expect((await patchDeal(won.id, { stage: 'NEGOTIATION' }, token)).status).toBe(423);
      expect((await call(dealItems.POST, { token, params: { id: won.id }, body: { productId: product.id, quantity: '1' } })).status).toBe(423);
    }
    expect((await call(dealItem.DELETE, { token: mgr.token, params: { id: won.id }, method: 'DELETE' })).status).toBe(423);
    // 未满足条件的商机不受影响；备注仍可添加 / non-matching deals are unaffected; notes still work
    expect((await patchDeal(open.id, { description: '改' }, rep.token)).status).toBe(200);
    expect((await call(notes.POST, { token: rep.token, body: { dealId: won.id, content: '回款已到' } })).status).toBe(201);

    // 状态接口 / status endpoint
    expect((await status(won.id, rep.token)).json).toEqual({ locked: true, rule: { id: rule.id, name: '赢单锁定' }, approvalPending: false, canEdit: false });
    expect((await status(won.id)).json).toEqual({ locked: true, rule: { id: rule.id, name: '赢单锁定' }, approvalPending: false, canEdit: true });
    expect((await status(open.id, rep.token)).json).toEqual({ locked: false, rule: null, approvalPending: false, canEdit: true });
    const b = await createTenant('B');
    expect((await status(won.id, b.token)).status).toBe(404);

    // 管理员可以修改 / admins may edit
    expect((await patchDeal(won.id, { description: '管理员备注' })).status).toBe(200);

    // 豁免经理：经理可以，负责人仍不行 / exempt managers: managers may, the owner still may not
    await call(lockItem.PATCH, { token: a.token, params: { id: rule.id }, body: { exemptRoles: ['MANAGER'] }, method: 'PATCH' });
    expect((await patchDeal(won.id, { description: '经理修改' }, mgr.token)).status).toBe(200);
    expect((await status(won.id, mgr.token)).json.canEdit).toBe(true);
    expect((await patchDeal(won.id, { description: '销售修改' }, rep.token)).status).toBe(423);

    // 停用后解锁；删除规则同样 / deactivating unlocks; deleting too
    await call(lockItem.PATCH, { token: a.token, params: { id: rule.id }, body: { isActive: false }, method: 'PATCH' });
    expect((await patchDeal(won.id, { description: '已解锁' }, rep.token)).status).toBe(200);
    await call(lockItem.PATCH, { token: a.token, params: { id: rule.id }, body: { isActive: true }, method: 'PATCH' });
    expect((await patchDeal(won.id, { description: '再次锁定' }, rep.token)).status).toBe(423);
    await call(lockItem.DELETE, { token: a.token, params: { id: rule.id }, method: 'DELETE' });
    expect((await status(won.id, rep.token)).json.locked).toBe(false);
    expect((await call(dealItem.DELETE, { token: mgr.token, params: { id: won.id }, method: 'DELETE' })).status).toBe(204);
  });
});
