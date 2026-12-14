/**
 * 批量修改任意字段 第一轮：功能测试（线索、客户、商机的标准字段与自定义字段批量修改；清空；不在白名单的字段、公式与自动编号
 * 字段、不合法的值整批拒绝；逐条检查：看不到或不能编辑的记录失败、其余成功；审计逐条记录）。
 * Mass update round 1: functional tests (standard and custom fields on leads, accounts and deals; clearing;
 * non-whitelisted, formula and auto-number fields and invalid values reject the whole batch; per-record checks:
 * invisible or non-editable records fail while the rest succeed; each change is audited).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accountBulk from '@/app/api/accounts/bulk/route';
import * as accounts from '@/app/api/accounts/route';
import * as fields from '@/app/api/custom-fields/route';
import * as dealBulk from '@/app/api/deals/bulk/route';
import * as deals from '@/app/api/deals/route';
import * as leadBulk from '@/app/api/leads/bulk/route';
import * as leads from '@/app/api/leads/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const details = (r: { json: { error?: { details?: unknown } } }) => r.json.error?.details;
const bulk = (route: typeof leadBulk, body: object, token = a.token) => call(route.POST, { token, body: { action: 'update', ...body } });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('mass update R1', () => {
  it('线索：标准与自定义字段 / leads: standard and custom fields', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const level = (await call(fields.POST, { token: a.token, body: { entity: 'LEAD', label: '级别', type: 'PICKLIST', options: ['A', 'B'] } })).json;
    const l1 = (await call(leads.POST, { token: a.token, body: { name: '甲', company: '旧公司' } })).json;
    const l2 = (await call(leads.POST, { token: a.token, body: { name: '乙' } })).json;
    const repLead = (await call(leads.POST, { token: rep.token, body: { name: '销售的' } })).json;
    const ids = [l1.id, l2.id];
    expect((await bulk(leadBulk, { ids, field: 'company', value: '新公司' })).json).toEqual({ succeeded: ids, failed: [] });
    expect((await prisma.lead.findMany({ where: { id: { in: ids } } })).map((l) => l.company)).toEqual(['新公司', '新公司']);
    await bulk(leadBulk, { ids, field: 'source', value: 'EXHIBITION' });
    await bulk(leadBulk, { ids, field: `custom.${level.key}`, value: 'A' });
    const after = await prisma.lead.findMany({ where: { id: { in: ids } } });
    expect(after.map((l) => [l.source, (l.custom as Record<string, string>)[level.key]])).toEqual([['EXHIBITION', 'A'], ['EXHIBITION', 'A']]);
    // 清空 / clearing
    await bulk(leadBulk, { ids, field: 'company', value: null });
    expect((await prisma.lead.findMany({ where: { id: { in: ids } } })).every((l) => l.company === null)).toBe(true);
    // 审计逐条记录 / audited per record
    expect(await prisma.auditLog.count({ where: { action: 'lead.update', entityId: l1.id } })).toBe(4);

    // 逐条检查：销售只能改自己的 / per record: reps change their own only
    const r = (await bulk(leadBulk, { ids: [repLead.id, l1.id], field: 'title', value: '经理' }, rep.token)).json;
    expect(r.succeeded).toEqual([repLead.id]);
    expect(r.failed.map((f: { id: string; code: string }) => [f.id, f.code])).toEqual([[l1.id, 'NOT_FOUND']]);

    // 整批拒绝 / whole-batch rejections
    expect(details(await bulk(leadBulk, { ids, field: 'name', value: 'x' }))).toEqual({ field: ['invalid_field'] });
    expect(details(await bulk(leadBulk, { ids, field: 'ownerId', value: rep.user.id }))).toEqual({ field: ['invalid_field'] });
    expect(details(await bulk(leadBulk, { ids, field: 'custom.nope', value: 'x' }))).toEqual({ field: ['invalid_field'] });
    expect((await bulk(leadBulk, { ids, field: 'email', value: 'not-an-email' })).status).toBe(400);
    expect((await bulk(leadBulk, { ids, field: 'status', value: 'CONVERTED' })).status).toBe(400);
    expect((await bulk(leadBulk, { ids, field: `custom.${level.key}`, value: 'C' })).json.failed.map((f: { code: string }) => f.code)).toEqual(['VALIDATION_ERROR', 'VALIDATION_ERROR']);
    expect((await prisma.lead.findMany({ where: { id: { in: ids } } })).every((l) => (l.custom as Record<string, string>)[level.key] === 'A')).toBe(true);
  });

  it('客户与商机；公式与自动编号 / accounts and deals; formula and auto-number', async () => {
    const auto = (await call(fields.POST, { token: a.token, body: { entity: 'ACCOUNT', label: '编号', type: 'AUTO_NUMBER' } })).json;
    const formula = (await call(fields.POST, { token: a.token, body: { entity: 'DEAL', label: '税额', type: 'FORMULA', formulaExpression: '{amount} * 0.13', formulaResultType: 'NUMBER' } })).json;
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
    expect((await bulk(accountBulk, { ids: [acc.id], field: 'industry', value: 'RETAIL' })).json.succeeded).toEqual([acc.id]);
    expect((await prisma.account.findUniqueOrThrow({ where: { id: acc.id } })).industry).toBe('RETAIL');
    expect(details(await bulk(accountBulk, { ids: [acc.id], field: `custom.${auto.key}`, value: 'X' }))).toEqual({ field: ['invalid_field'] });

    const d1 = (await call(deals.POST, { token: a.token, body: { name: '一', accountId: acc.id } })).json;
    const d2 = (await call(deals.POST, { token: a.token, body: { name: '二', accountId: acc.id } })).json;
    expect((await bulk(dealBulk, { ids: [d1.id, d2.id], field: 'expectedCloseDate', value: '2027-03-31' })).json.failed).toEqual([]);
    expect((await bulk(dealBulk, { ids: [d1.id, d2.id], field: 'amount', value: '8800' })).json.failed).toEqual([]);
    const rows = await prisma.deal.findMany({ where: { id: { in: [d1.id, d2.id] } } });
    expect(rows.map((d) => [d.expectedCloseDate?.toISOString().slice(0, 10), d.amount.toString()])).toEqual([['2027-03-31', '8800'], ['2027-03-31', '8800']]);
    expect(details(await bulk(dealBulk, { ids: [d1.id], field: `custom.${formula.key}`, value: '1' }))).toEqual({ field: ['invalid_field'] });
    expect((await bulk(dealBulk, { ids: [d1.id], field: 'expectedCloseDate', value: '2027-02-30' })).status).toBe(400);
    // 其他组织的记录：逐条 404 / other tenants' records fail per record
    const b = await createTenant('B');
    expect((await bulk(dealBulk, { ids: [d1.id], field: 'description', value: 'x' }, b.token)).json.failed.map((f: { code: string }) => f.code)).toEqual(['NOT_FOUND']);
  });
});
