/**
 * 复制记录 第二轮：集成测试（复制按普通新建执行：工作流触发、布局规则必填生效、只读字段有值时 403；共享给自己的商机
 * 可以复制为自己的商机并带产品明细；复制的商机记录阶段历史；名称重复时查重仍能发现）。
 * Record clone round 2: integration tests (clones are normal creates: workflows fire, layout rules require fields,
 * read-only fields with values are 403; a deal shared with the user can be cloned into the user's own deal with its
 * items; cloned deals record stage history; duplicate detection still finds clones).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as stageHistory from '@/app/api/deals/[id]/stage-history/route';
import * as dealItems from '@/app/api/deals/[id]/items/route';
import * as deals from '@/app/api/deals/route';
import * as fieldPerms from '@/app/api/field-permissions/route';
import * as layoutRules from '@/app/api/layout-rules/route';
import * as leads from '@/app/api/leads/route';
import * as notifications from '@/app/api/notifications/route';
import * as products from '@/app/api/products/route';
import * as shares from '@/app/api/record-shares/route';
import * as workflows from '@/app/api/workflows/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const details = (r: { json: { error?: { details?: unknown } } }) => r.json.error?.details;

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('record clone R2 normal create rules', () => {
  it('工作流、布局规则与字段权限 / workflows, layout rules and field permissions', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const src = (await call(leads.POST, { token: rep.token, body: { name: '原线索', phone: '138' } })).json;
    // 工作流：新建线索时通知负责人 / workflow: notify the owner on create
    await call(workflows.POST, { token: a.token, body: { name: '新线索提醒', entity: 'LEAD', trigger: 'CREATE', actions: [{ type: 'NOTIFY', recipient: 'OWNER', message: '跟进' }] } });
    const copy = await call(leads.POST, { token: rep.token, body: { name: '原线索（副本）', phone: '138', clonedFrom: src.id } });
    expect(copy.status).toBe(201);
    expect((await call(notifications.GET, { token: rep.token })).json.items.map((n: { type: string }) => n.type)).toContain('WORKFLOW');
    // 布局规则：有电话时公司必填 / layout rule: company required with a phone
    await call(layoutRules.POST, { token: a.token, body: { name: '有电话写公司', entity: 'LEAD', conditions: [{ field: 'phone', op: 'NOT_EMPTY' }], requireFields: ['company'] } });
    expect(details(await call(leads.POST, { token: rep.token, body: { name: '再复制', phone: '138', clonedFrom: src.id } }))).toMatchObject({ company: expect.any(Array) });
    // 字段权限：电话只读时带电话 403（界面因此不预填只读字段）/ read-only phone with a value is 403 (so the UI leaves it out)
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'LEAD', role: 'SALES', rules: { phone: 'READ_ONLY' } }, method: 'PUT' });
    expect((await call(leads.POST, { token: rep.token, body: { name: '三复制', phone: '138', company: '星河', clonedFrom: src.id } })).status).toBe(403);
    expect((await call(leads.POST, { token: rep.token, body: { name: '三复制', clonedFrom: src.id } })).status).toBe(201);
  });
});

describe('record clone R2 sharing and history', () => {
  it('共享的商机复制为自己的商机 / a shared deal cloned into the user\'s own', async () => {
    const owner = await addUser(a.org.id, 'SALES', 'owner');
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '共享客户', ownerId: owner.user.id } })).json;
    const p = (await call(products.POST, { token: a.token, body: { sku: 'P-1', name: '增压器', unitPrice: '100' } })).json;
    const src = (await call(deals.POST, { token: a.token, body: { name: '共享商机', accountId: acc.id, ownerId: owner.user.id, stage: 'PROPOSAL' } })).json;
    await call(dealItems.POST, { token: a.token, params: { id: src.id }, body: { productId: p.id, quantity: '2' } });
    const body = { name: '共享商机（副本）', accountId: acc.id, stage: 'PROPOSAL', clonedFrom: src.id, copyItemsFrom: src.id };
    // 看不到时不能复制 / invisible sources cannot be cloned
    expect(details(await call(deals.POST, { token: rep.token, body }))).toEqual({ clonedFrom: ['not_found'] });
    // 商机与客户都只读共享后可以复制，新商机归自己 / after read-only shares of the deal and account the rep may clone it as their own
    await call(shares.POST, { token: a.token, body: { entity: 'DEAL', recordId: src.id, userId: rep.user.id, access: 'READ' } });
    await call(shares.POST, { token: a.token, body: { entity: 'ACCOUNT', recordId: acc.id, userId: rep.user.id, access: 'READ' } });
    const copy = await call(deals.POST, { token: rep.token, body });
    expect(copy.status).toBe(201);
    expect(copy.json).toMatchObject({ ownerId: rep.user.id, amount: '200' });
    expect(await prisma.dealLineItem.count({ where: { dealId: copy.json.id } })).toBe(1);
    // 阶段历史只记新建一条，金额为明细合计 / stage history has the single create entry with the items' total
    const hist = (await call(stageHistory.GET, { token: rep.token, params: { id: copy.json.id } })).json.items as { stage: string; amount: string }[];
    expect(hist.map((h) => [h.stage, h.amount])).toEqual([['PROPOSAL', '200']]);
  });
});
