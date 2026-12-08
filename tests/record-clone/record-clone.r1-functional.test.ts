/**
 * 复制记录 第一轮：功能测试（表单预填：名称加后缀、只读与隐藏字段不预填、没有指派权限不带负责人、已转化改为新线索、
 * 自定义字段同样过滤；新建带复制来源：四个对象都写入审计、来源须可见；商机复制产品明细：快照原样复制、金额为合计、
 * 停用的产品跳过、币种不一致 400、不勾选时不复制）。
 * Record clone round 1: functional tests (prefill: name suffix, read-only and hidden fields left out, no owner without
 * owner.assign, converted leads become new, custom fields filtered likewise; creates with a clone source: audited for
 * all four entities, the source must be visible; deal line items: snapshots copied, amount = total, inactive products
 * skipped, currency mismatch 400, nothing copied when not asked).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accountContacts from '@/app/api/accounts/[id]/contacts/route';
import * as accounts from '@/app/api/accounts/route';
import * as dealItems from '@/app/api/deals/[id]/items/route';
import * as deals from '@/app/api/deals/route';
import * as leads from '@/app/api/leads/route';
import * as productItem from '@/app/api/products/[id]/route';
import * as products from '@/app/api/products/route';
import { setFieldAccess } from '@/lib/field-access';
import { cloneValues } from '@/lib/clone';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const details = (r: { json: { error?: { details?: unknown } } }) => r.json.error?.details;
const auditOf = (id: string, action: string) => prisma.auditLog.findFirstOrThrow({ where: { entityId: id, action } });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
  setFieldAccess({});
});

describe('record clone R1 prefill', () => {
  it('后缀、字段权限、负责人与状态 / suffix, field permissions, owner and status', () => {
    const lead = { id: 'x', name: '张三', company: '星河', phone: '138', email: 'z@example.com', status: 'CONVERTED', source: 'WEBSITE', ownerId: 'u1', convertedAt: '2026-01-01', custom: { cf_aaaaaaaa: '甲', cf_bbbbbbbb: '乙' } };
    expect(cloneValues('LEAD', lead, true)).toEqual({ name: '张三（副本）', company: '星河', phone: '138', email: 'z@example.com', status: 'NEW', source: 'WEBSITE', ownerId: 'u1', custom: { cf_aaaaaaaa: '甲', cf_bbbbbbbb: '乙' } });
    // 没有指派权限：不带负责人；电话只读、cf_bbbbbbbb 隐藏：不预填 / no owner.assign; read-only phone and hidden custom key left out
    setFieldAccess({ LEAD: { phone: 'READ_ONLY', 'custom.cf_bbbbbbbb': 'HIDDEN' } });
    const v = cloneValues('LEAD', lead, false);
    expect(v).not.toHaveProperty('ownerId');
    expect(v).not.toHaveProperty('phone');
    expect(v.custom).toEqual({ cf_aaaaaaaa: '甲' });
    // 商机：客户、金额、管道等可复制，不含 ID / deals: account, amount, pipeline copy; ids do not
    const deal = { id: 'd', name: '大单', accountId: 'acc', amount: '100', currency: 'USD', stage: 'PROPOSAL', pipelineId: 'p', expectedCloseDate: '2027-01-01T00:00:00.000Z', score: 50, custom: {} };
    expect(cloneValues('DEAL', deal, false)).toEqual({ name: '大单（副本）', accountId: 'acc', amount: '100', currency: 'USD', stage: 'PROPOSAL', pipelineId: 'p', expectedCloseDate: '2027-01-01T00:00:00.000Z', custom: {} });
    // 名称上限 / name cap
    expect(String(cloneValues('CONTACT', { name: '长'.repeat(100) }, false).name)).toHaveLength(100);
  });
});

describe('record clone R1 server', () => {
  it('复制来源与审计 / clone source and audit', async () => {
    const lead = (await call(leads.POST, { token: a.token, body: { name: '原线索' } })).json;
    const copy = await call(leads.POST, { token: a.token, body: { name: '原线索（副本）', clonedFrom: lead.id } });
    expect(copy.status).toBe(201);
    expect((await auditOf(copy.json.id, 'lead.create')).changes).toMatchObject({ clonedFrom: lead.id });
    // 来源须可见：不存在、其他组织、看不到的 / the source must be visible
    expect(details(await call(leads.POST, { token: a.token, body: { name: 'x', clonedFrom: '00000000-0000-4000-8000-000000000000' } }))).toEqual({ clonedFrom: ['not_found'] });
    const b = await createTenant('B');
    expect(details(await call(leads.POST, { token: b.token, body: { name: 'x', clonedFrom: lead.id } }))).toEqual({ clonedFrom: ['not_found'] });
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    expect(details(await call(leads.POST, { token: rep.token, body: { name: 'x', clonedFrom: lead.id } }))).toEqual({ clonedFrom: ['not_found'] });
    // 客户与联系人 / accounts and contacts
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '原客户', website: 'https://a.example' } })).json;
    const accCopy = (await call(accounts.POST, { token: a.token, body: { name: '原客户（副本）', website: 'https://a.example', clonedFrom: acc.id } })).json;
    expect((await auditOf(accCopy.id, 'account.create')).changes).toMatchObject({ clonedFrom: acc.id });
    const c = (await call(accountContacts.POST, { token: a.token, params: { id: acc.id }, body: { name: '原联系人', isPrimary: true } })).json;
    const cCopy = (await call(accountContacts.POST, { token: a.token, params: { id: acc.id }, body: { name: '原联系人（副本）', clonedFrom: c.id } })).json;
    expect((await auditOf(cCopy.id, 'contact.create')).changes).toMatchObject({ clonedFrom: c.id });
    // 来源对象必须一致：用联系人 ID 复制线索 / the source must be the same entity
    expect(details(await call(leads.POST, { token: a.token, body: { name: 'x', clonedFrom: c.id } }))).toEqual({ clonedFrom: ['not_found'] });
  });

  it('商机复制产品明细 / deals copy line items', async () => {
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
    const p1 = (await call(products.POST, { token: a.token, body: { sku: 'P-1', name: '增压器', unitPrice: '100' } })).json;
    const p2 = (await call(products.POST, { token: a.token, body: { sku: 'P-2', name: '密封圈', unitPrice: '10' } })).json;
    const src = (await call(deals.POST, { token: a.token, body: { name: '原商机', accountId: acc.id } })).json;
    await call(dealItems.POST, { token: a.token, params: { id: src.id }, body: { productId: p1.id, quantity: '3', discountPercent: '10' } });
    await call(dealItems.POST, { token: a.token, params: { id: src.id }, body: { productId: p2.id, quantity: '5' } });
    // 第二个产品停用后不复制 / the deactivated product is skipped
    await call(productItem.PATCH, { token: a.token, params: { id: p2.id }, body: { isActive: false }, method: 'PATCH' });
    const copy = await call(deals.POST, { token: a.token, body: { name: '原商机（副本）', accountId: acc.id, amount: '999', clonedFrom: src.id, copyItemsFrom: src.id } });
    expect(copy.status).toBe(201);
    const items = await prisma.dealLineItem.findMany({ where: { dealId: copy.json.id } });
    expect(items.map((i) => [i.productName, i.quantity.toString(), i.discountPercent.toString(), i.lineTotal.toString()])).toEqual([['增压器', '3', '10', '270']]);
    expect((await prisma.deal.findUniqueOrThrow({ where: { id: copy.json.id } })).amount.toString()).toBe('270');
    expect((await auditOf(copy.json.id, 'deal.create')).changes).toMatchObject({ clonedFrom: src.id, copiedItems: 1 });
    // 原商机的明细不变 / the source is unchanged
    expect(await prisma.dealLineItem.count({ where: { dealId: src.id } })).toBe(2);
    // 币种不一致 / currency mismatch
    expect(details(await call(deals.POST, { token: a.token, body: { name: 'x', accountId: acc.id, currency: 'USD', copyItemsFrom: src.id } }))).toEqual({ copyItemsFrom: ['currency_mismatch'] });
    // 不勾选时不复制 / nothing copied when not asked
    const plain = (await call(deals.POST, { token: a.token, body: { name: '只复制字段', accountId: acc.id, amount: '50', clonedFrom: src.id } })).json;
    expect(await prisma.dealLineItem.count({ where: { dealId: plain.id } })).toBe(0);
    expect(plain.amount).toBe('50');
  });
});
