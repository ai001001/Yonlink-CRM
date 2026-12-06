/**
 * 公式字段 第二轮：集成测试（导出按记录计算公式，结果与页面使用的同一计算一致；字段权限隐藏了公式引用的字段时导出为空，
 * 隐藏公式字段本身时不导出该列；停用被引用的字段后公式为空；布局规则的条件与目标、导入的可选字段不含公式字段；
 * 字段权限可隐藏公式字段；跨组织不能读取或修改；并发：新建公式与删除被引用的字段串行，不会留下失效的引用）。
 * Formula fields round 2: integration tests (exports compute formulas per record with the same evaluator as the pages;
 * hiding a referenced field blanks the value, hiding the formula drops the column; deactivating a referenced field
 * blanks the formula; layout rule conditions and targets and import fields exclude formulas; field permissions can hide
 * formulas; tenants cannot read or change them; concurrency: creating a formula and deleting a referenced field are
 * serialised, leaving no dangling reference).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as accountExport from '@/app/api/accounts/export/route';
import * as fieldItem from '@/app/api/custom-fields/[id]/route';
import * as fields from '@/app/api/custom-fields/route';
import * as dealExport from '@/app/api/deals/export/route';
import * as deals from '@/app/api/deals/route';
import * as fieldPerms from '@/app/api/field-permissions/route';
import * as dealAnalyze from '@/app/api/deals/import/analyze/route';
import * as layoutFields from '@/app/api/layout-rules/fields/route';
import { parseCsv } from '@/server/csv';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const newField = (body: object, token = a.token) => call(fields.POST, { token, body: { entity: 'DEAL', type: 'FORMULA', formulaResultType: 'NUMBER', ...body } });
const patchField = (id: string, body: object) => call(fieldItem.PATCH, { token: a.token, params: { id }, body, method: 'PATCH' });

/** 导出为表格（表头 + 行）/ export as a table */
async function exportTable(handler: typeof dealExport.GET, token = a.token) {
  const res = await handler(new Request('http://localhost/api/x', { headers: { authorization: `Bearer ${token}` } }), { params: Promise.resolve({}) });
  const rows = parseCsv((await res.text()).replace(/^﻿/, ''));
  const header = rows[0]!;
  return { header, col: (name: string) => rows.slice(1).map((r) => r[header.indexOf(name)] ?? null) };
}

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('formula fields R2 exports and field permissions', () => {
  it('导出计算、隐藏引用与隐藏公式、停用字段 / export values, hidden references, hidden formulas, inactive fields', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const rate = (await call(fields.POST, { token: a.token, body: { entity: 'DEAL', label: '折扣率', type: 'NUMBER' } })).json;
    await newField({ label: '折后金额', formulaExpression: `{amount} * (1 - IFBLANK({${rate.key}}, 0))`, formulaDecimals: 2 });
    const tax = (await newField({ label: '税额', formulaExpression: 'ROUND({amount} * 0.13, 2)' })).json;
    await newField({ label: '大单', formulaExpression: '{amount} >= 100000', formulaResultType: 'BOOLEAN' });
    await newField({ label: '跟进日', formulaExpression: 'ADDDAYS({expectedCloseDate}, -7)', formulaResultType: 'DATE' });
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '星河科技', ownerId: rep.user.id } })).json;
    await call(deals.POST, { token: a.token, body: { name: '甲', accountId: acc.id, amount: '200000', expectedCloseDate: '2027-03-31', ownerId: rep.user.id, custom: { [rate.key]: '0.05' } } });
    await call(deals.POST, { token: a.token, body: { name: '乙', accountId: acc.id, amount: '1234.56', ownerId: rep.user.id } });
    const t = await exportTable(dealExport.GET);
    expect(t.header.slice(-5)).toEqual(['折扣率', '折后金额', '税额', '大单', '跟进日']);
    const byName = (col: string) => Object.fromEntries(t.col('商机名称').map((n, i) => [n, t.col(col)[i]]));
    expect(byName('折后金额')).toEqual({ 甲: '190000.00', 乙: '1234.56' });
    expect(byName('税额')).toEqual({ 甲: '26000.00', 乙: '160.49' });
    expect(byName('大单')).toEqual({ 甲: '是', 乙: '否' });
    expect(byName('跟进日')).toEqual({ 甲: '2027-03-24', 乙: '' });

    // 经理看不到“折扣率”：引用它的公式导出为空；隐藏“税额”则不导出该列（销售不能导出）
    // managers without the discount rate: formulas using it are blank; hidden formula: no column (sales reps cannot export)
    const mgr = await addUser(a.org.id, 'MANAGER', 'mgr');
    const put = await call(fieldPerms.PUT, { token: a.token, body: { entity: 'DEAL', role: 'MANAGER', rules: { [`custom.${rate.key}`]: 'HIDDEN', [`custom.${tax.key}`]: 'HIDDEN' } }, method: 'PUT' });
    expect(put.status).toBe(200);
    const s = await exportTable(dealExport.GET, mgr.token);
    expect(s.header).not.toContain('税额');
    expect(s.header).not.toContain('折扣率');
    expect(s.col('折后金额')).toEqual(['', '']);
    expect([...s.col('大单')].sort()).toEqual(['否', '是']);
    // 管理员不受影响 / admins are unaffected
    expect((await exportTable(dealExport.GET)).col('税额').sort()).toEqual(['160.49', '26000.00']);

    // 停用被引用的字段：公式为空 / deactivating a referenced field blanks the formula
    await patchField(rate.id, { isActive: false });
    expect((await exportTable(dealExport.GET)).col('折后金额')).toEqual(['', '']);
  });

  it('客户上的文本公式引用自定义字段 / a text formula on accounts using a custom field', async () => {
    const budget = (await call(fields.POST, { token: a.token, body: { entity: 'ACCOUNT', label: '预算', type: 'NUMBER' } })).json;
    await newField({ entity: 'ACCOUNT', label: '规模', formulaResultType: 'TEXT', formulaExpression: `IF(ISBLANK({${budget.key}}), "未填写", IF({${budget.key}} >= 300, "大客户", "普通客户")) & "/" & {name}` });
    for (const [name, b] of [
      ['甲', '500'],
      ['乙', '100'],
      ['丙', null],
    ] as const) {
      await call(accounts.POST, { token: a.token, body: { name, ...(b ? { custom: { [budget.key]: b } } : {}) } });
    }
    const t = await exportTable(accountExport.GET);
    const map = Object.fromEntries(t.col('客户名称').map((n, i) => [n, t.col('规模')[i]]));
    expect(map).toEqual({ 甲: '大客户/甲', 乙: '普通客户/乙', 丙: '未填写/丙' });
  });
});

describe('formula fields R2 other modules, tenants and concurrency', () => {
  it('布局规则、导入、跨组织与并发 / layout rules, import, tenants and concurrency', async () => {
    const tax = (await newField({ label: '税额', formulaExpression: '{amount} * 0.13' })).json;
    const cat = (await call(layoutFields.GET, { token: a.token, query: { entity: 'DEAL' } })).json;
    expect(Object.keys(cat.conditions)).not.toContain(`custom.${tax.key}`);
    expect(cat.targets.map((x: { key: string }) => x.key)).not.toContain(`custom.${tax.key}`);
    const an = (await call(dealAnalyze.POST, { token: a.token, body: { csv: '商机名称,税额\nx,1' } })).json;
    expect(an.fields.map((f: { key: string }) => f.key)).not.toContain(`custom.${tax.key}`);
    expect(an.mapping).toEqual({ '0': 'name', '1': null });
    // 字段权限可以设置公式字段 / field permissions list formula fields
    const perms = (await call(fieldPerms.GET, { token: a.token, query: { entity: 'DEAL' } })).json;
    expect(perms.fields.map((f: { field: string }) => f.field)).toContain(`custom.${tax.key}`);

    // 其他组织看不到也不能修改 / other tenants neither see nor change it
    const b = await createTenant('B');
    expect((await call(fields.GET, { token: b.token, query: { entity: 'DEAL' } })).json.items).toEqual([]);
    expect((await call(fieldItem.PATCH, { token: b.token, params: { id: tax.id }, body: { formulaExpression: '1' }, method: 'PATCH' })).status).toBe(404);
    // B 组织的公式不能引用 A 组织的字段 / B cannot reference A's fields
    const rate = (await call(fields.POST, { token: a.token, body: { entity: 'DEAL', label: '折扣率', type: 'NUMBER' } })).json;
    expect((await newField({ label: '跨组织', formulaExpression: `{${rate.key}}` }, b.token)).json.error.details).toEqual({ formulaExpression: [`unknown_field:${rate.key}`] });

    // 并发：新建引用字段的公式与删除该字段串行，结果总是一致 / concurrent formula creation and field deletion stay consistent
    const [created, deleted] = await Promise.all([newField({ label: '折后', formulaExpression: `{amount} * {${rate.key}}` }), call(fieldItem.DELETE, { token: a.token, params: { id: rate.id }, method: 'DELETE' })]);
    const fieldLeft = await prisma.customField.findFirst({ where: { id: rate.id } });
    const formulaLeft = await prisma.customField.findFirst({ where: { organizationId: a.org.id, label: '折后' } });
    if (created.status === 201) {
      // 公式先建：删除被拒绝 / formula first: deletion refused
      expect(deleted.status).toBe(409);
      expect(fieldLeft).not.toBeNull();
    } else {
      // 删除在先：公式因字段不存在被拒绝 / deletion first: the formula is refused
      expect(deleted.status).toBe(200);
      expect(created.json.error.details).toEqual({ formulaExpression: [`unknown_field:${rate.key}`] });
      expect(formulaLeft).toBeNull();
    }
  });
});
