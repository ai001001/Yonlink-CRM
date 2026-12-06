/**
 * 联系人与商机导入 第二轮：集成测试（销售代表只能挂到可见的客户；只读共享可导入商机但不能导入联系人，读写共享可以；
 * 只读角色不能导入；字段权限与必填自定义字段；Excel 中的日期序列号与数字；导出再导入；撤销时有销售订单的商机、被工单或
 * 商机联系人角色使用的联系人跳过；撤销的商机可从回收站恢复；跨组织隔离）。
 * Contact & deal import round 2: integration tests (sales reps attach only to visible accounts; read sharing allows
 * deals but not contacts, read/write sharing allows both; read-only users cannot import; field permissions and
 * required custom fields; Excel date serials and numbers; export then import; undo skips deals with sales orders and
 * contacts used by tickets or deal contact roles; undone deals can be restored; tenant isolation).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as contactExport from '@/app/api/contacts/export/route';
import * as contactImport from '@/app/api/contacts/import/route';
import * as customFields from '@/app/api/custom-fields/route';
import * as dealRoles from '@/app/api/deals/[id]/contact-roles/route';
import * as dealItems from '@/app/api/deals/[id]/items/route';
import * as dealExport from '@/app/api/deals/export/route';
import * as dealImport from '@/app/api/deals/import/route';
import * as deals from '@/app/api/deals/route';
import * as fieldPerms from '@/app/api/field-permissions/route';
import * as undo from '@/app/api/imports/[id]/undo/route';
import * as imports from '@/app/api/imports/route';
import * as pipelines from '@/app/api/pipelines/route';
import * as products from '@/app/api/products/route';
import * as quoteStatus from '@/app/api/quotes/[id]/status/route';
import * as quotes from '@/app/api/quotes/route';
import * as restore from '@/app/api/recycle-bin/[id]/restore/route';
import * as orders from '@/app/api/sales-orders/route';
import * as sharingItem from '@/app/api/sharing-rules/[id]/route';
import * as sharing from '@/app/api/sharing-rules/route';
import * as tickets from '@/app/api/tickets/route';
import { prisma } from '@/server/db';
import { toXlsx } from '@/server/xlsx';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const importContacts = (body: object, token = a.token) => call(contactImport.POST, { token, body: { dryRun: false, ...body } });
const importDeals = (body: object, token = a.token) => call(dealImport.POST, { token, body: { dryRun: false, ...body } });
const newAccount = async (name: string, ownerId?: string, token = a.token) => (await call(accounts.POST, { token, body: { name, ownerId } })).json as { id: string };

/** 调用导出路由取 CSV 文本 / call an export route for its CSV text */
async function exportCsv(handler: typeof dealExport.GET) {
  const res = await handler(new Request('http://localhost/api/x', { headers: { authorization: `Bearer ${a.token}` } }), { params: Promise.resolve({}) });
  return res.text();
}

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('contact & deal import R2 permissions', () => {
  it('可见范围、共享规则、只读角色与字段权限 / visibility, sharing rules, read-only users and field permissions', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const owner = await addUser(a.org.id, 'SALES', 'owner');
    await newAccount('别人的客户', owner.user.id);
    await newAccount('自己的客户', rep.user.id);
    const contacts = '姓名,所属客户\n甲,别人的客户\n乙,自己的客户';
    const dealsCsv = '商机名称,关联客户\n甲,别人的客户\n乙,自己的客户';
    // 看不到的客户视为不存在 / invisible accounts count as missing
    expect((await importContacts({ csv: contacts, dryRun: true }, rep.token)).json.errors).toEqual([{ row: 2, field: 'accountName', reason: 'account_not_found' }]);
    expect((await importDeals({ csv: dealsCsv, dryRun: true }, rep.token)).json.errors).toEqual([{ row: 2, field: 'accountName', reason: 'account_not_found' }]);
    // 只读共享：可建商机，不能加联系人 / read sharing: deals yes, contacts no
    const rule = (await call(sharing.POST, { token: a.token, body: { name: '只读', entity: 'ACCOUNT', sourceUserId: owner.user.id, targetUserId: rep.user.id, access: 'READ' } })).json;
    expect((await importDeals({ csv: dealsCsv, dryRun: true }, rep.token)).json).toMatchObject({ valid: 2, errors: [] });
    expect((await importContacts({ csv: contacts, dryRun: true }, rep.token)).json.errors).toEqual([{ row: 2, field: 'accountName', reason: 'account_not_editable' }]);
    expect((await call(sharingItem.DELETE, { token: a.token, params: { id: rule.id }, method: 'DELETE' })).status).toBeLessThan(300);
    await call(sharing.POST, { token: a.token, body: { name: '读写', entity: 'ACCOUNT', sourceUserId: owner.user.id, targetUserId: rep.user.id, access: 'READ_WRITE' } });
    const ok = (await importContacts({ csv: contacts }, rep.token)).json;
    expect(ok).toMatchObject({ created: 2, errors: [] });
    // 只读角色不能导入 / read-only users cannot import
    const viewer = await addUser(a.org.id, 'READONLY', 'viewer');
    expect((await importDeals({ csv: dealsCsv }, viewer.token)).status).toBe(403);
    // 字段权限：只读字段有值的行报错 / field permissions: values in read-only fields fail
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'CONTACT', role: 'SALES', rules: { phone: 'READ_ONLY' } }, method: 'PUT' });
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'DEAL', role: 'SALES', rules: { description: 'HIDDEN' } }, method: 'PUT' });
    expect((await importContacts({ csv: '姓名,所属客户,电话\n丙,自己的客户,123\n丁,自己的客户,', dryRun: true }, rep.token)).json).toMatchObject({ valid: 1, errors: [{ row: 2, field: 'phone', reason: 'not_editable' }] });
    expect((await importDeals({ csv: '商机名称,关联客户,备注\n丙,自己的客户,说明', dryRun: true }, rep.token)).json.errors).toEqual([{ row: 2, field: 'description', reason: 'not_editable' }]);
  });

  it('必填自定义字段与 Excel / required custom fields and Excel', async () => {
    await newAccount('星河科技');
    const level = (await call(customFields.POST, { token: a.token, body: { entity: 'CONTACT', label: '级别', type: 'TEXT', required: true } })).json;
    const r = (await importContacts({ csv: '姓名,所属客户,级别\n甲,星河科技,高\n乙,星河科技,' })).json;
    expect(r).toMatchObject({ created: 1, errors: [{ row: 3, field: '级别', reason: 'required' }] });
    expect((await prisma.contact.findFirstOrThrow({ where: { name: '甲' } })).custom).toEqual({ [level.key]: '高' });
    const signed = (await call(customFields.POST, { token: a.token, body: { entity: 'DEAL', label: '签约日', type: 'DATE' } })).json;
    const book = toXlsx([
      {
        name: 'S',
        rows: [
          ['商机名称', '关联客户', '商机金额', '预计成交日期', '签约日'],
          ['甲', '星河科技', { value: 12345.6, format: 'money' }, { value: 46388, format: 'int' }, { value: 46023, format: 'int' }],
        ],
      },
    ]);
    const x = (await importDeals({ xlsx: book.toString('base64') })).json;
    expect(x).toMatchObject({ created: 1, errors: [] });
    const deal = await prisma.deal.findFirstOrThrow({ where: { organizationId: a.org.id } });
    expect(deal.amount.toString()).toBe('12345.6');
    expect(deal.expectedCloseDate?.toISOString().slice(0, 10)).toBe('2027-01-01');
    expect(deal.custom).toEqual({ [signed.key]: '2026-01-01' });
  });
});

describe('contact & deal import R2 export round trip', () => {
  it('导出的文件可直接导入 / exported files import as is', async () => {
    const acc = await newAccount('星河科技');
    await call(pipelines.POST, { token: a.token, body: { name: '续约', stages: ['QUALIFICATION', 'NEGOTIATION', 'CLOSED_WON', 'CLOSED_LOST'] } });
    await importContacts({ csv: '姓名,所属客户,职位,电话,邮箱,主要联系人\n陈经理,星河科技,总监,138,chen@example.com,是\n李四,星河科技,,,,' });
    await importDeals({ csv: '商机名称,关联客户,商机金额,币种,销售阶段,管道,预计成交日期\n甲,星河科技,1000.5,USD,商务谈判,续约,2027-01-31\n乙,星河科技,,,,,' });
    expect(await prisma.deal.count({ where: { accountId: acc.id } })).toBe(2);
    const c = (await importContacts({ csv: await exportCsv(contactExport.GET), duplicates: 'create', dryRun: true })).json;
    expect(c).toMatchObject({ total: 2, valid: 2, errors: [] });
    const d = (await importDeals({ csv: await exportCsv(dealExport.GET), dryRun: true })).json;
    // 同一客户下同名：都按重复跳过 / same names on the same account: both skipped as duplicates
    expect(d).toMatchObject({ total: 2, valid: 0, errors: [] });
    expect(d.duplicates).toHaveLength(2);
    const created = (await importDeals({ csv: await exportCsv(dealExport.GET), duplicates: 'create' })).json;
    expect(created).toMatchObject({ created: 2 });
    const copies = await prisma.deal.findMany({ where: { accountId: acc.id, name: '甲' }, include: { pipeline: true }, orderBy: { createdAt: 'asc' } });
    expect(copies.map((x) => [x.stage, x.currency, x.amount.toString(), x.pipeline.name, x.expectedCloseDate?.toISOString().slice(0, 10)])).toEqual([
      ['NEGOTIATION', 'USD', '1000.5', '续约', '2027-01-31'],
      ['NEGOTIATION', 'USD', '1000.5', '续约', '2027-01-31'],
    ]);
  });
});

describe('contact & deal import R2 undo and isolation', () => {
  it('撤销跳过仍在使用的记录、恢复与跨组织 / undo skips records in use, restore and tenants', async () => {
    const acc = await newAccount('星河科技');
    const product = (await call(products.POST, { token: a.token, body: { sku: 'P-1', name: '产品', unitPrice: '100' } })).json;
    const d = (await importDeals({ csv: '商机名称,关联客户\n有订单,星河科技\n无订单,星河科技' })).json;
    const withOrder = await prisma.deal.findFirstOrThrow({ where: { name: '有订单' } });
    await call(dealItems.POST, { token: a.token, params: { id: withOrder.id }, body: { productId: product.id, quantity: '1' } });
    const q = (await call(quotes.POST, { token: a.token, body: { dealId: withOrder.id } })).json;
    await call(quoteStatus.POST, { token: a.token, params: { id: q.id }, body: { status: 'SENT' } });
    await call(quoteStatus.POST, { token: a.token, params: { id: q.id }, body: { status: 'ACCEPTED' } });
    expect((await call(orders.POST, { token: a.token, body: { quoteId: q.id } })).status).toBe(201);

    const c = (await importContacts({ csv: '姓名,所属客户\n有工单,星河科技\n有角色,星河科技\n空闲,星河科技' })).json;
    const ticketContact = await prisma.contact.findFirstOrThrow({ where: { name: '有工单' } });
    const roleContact = await prisma.contact.findFirstOrThrow({ where: { name: '有角色' } });
    expect((await call(tickets.POST, { token: a.token, body: { subject: '设备异响', accountId: acc.id, contactId: ticketContact.id } })).status).toBe(201);
    const other = (await call(deals.POST, { token: a.token, body: { name: '手工商机', accountId: acc.id } })).json;
    expect((await call(dealRoles.POST, { token: a.token, params: { id: other.id }, body: { contactId: roleContact.id, role: 'EVALUATOR' } })).status).toBe(201);

    // 其他组织看不到也不能撤销 / other tenants neither see nor undo
    const b = await createTenant('B');
    expect((await call(imports.GET, { token: b.token })).json.items).toEqual([]);
    expect((await call(undo.POST, { token: b.token, params: { id: d.batchId } })).status).toBe(404);

    expect((await call(undo.POST, { token: a.token, params: { id: d.batchId } })).json).toEqual({ removed: 1, skipped: { in_use: 1 } });
    expect((await call(undo.POST, { token: a.token, params: { id: c.batchId } })).json).toEqual({ removed: 1, skipped: { in_use: 2 } });
    expect((await prisma.contact.findMany({ where: { accountId: acc.id }, orderBy: { name: 'asc' } })).map((x) => x.name).sort()).toEqual(['有工单', '有角色'].sort());
    // 撤销的商机可恢复 / the undone deal can be restored
    const item = await prisma.recycleBinItem.findFirstOrThrow({ where: { organizationId: a.org.id, entityType: 'deal' } });
    expect((await call(restore.POST, { token: a.token, params: { id: item.id } })).status).toBe(200);
    expect(await prisma.deal.count({ where: { name: '无订单' } })).toBe(1);

    // 另一个组织的同名客户与邮箱互不影响 / same names and emails in another tenant do not interfere
    await newAccount('星河科技', undefined, b.token);
    const bc = (await importContacts({ csv: '姓名,所属客户,邮箱\n乙方,星河科技,x@example.com' }, b.token)).json;
    expect(bc).toMatchObject({ created: 1, errors: [] });
    expect((await importContacts({ csv: '姓名,所属客户,邮箱\n甲方,星河科技,x@example.com' })).json).toMatchObject({ created: 1, duplicates: [] });
    expect(await prisma.contact.count({ where: { email: 'x@example.com', organizationId: a.org.id, accountId: acc.id } })).toBe(1);
  });
});
