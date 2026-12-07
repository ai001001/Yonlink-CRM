/**
 * 查找字段 第一轮：功能测试（定义：必须选择关联对象、其他类型不能带、创建后不可改、自定义模块不支持、公式不能引用；
 * 取值：保存记录 ID、格式不对、不存在、其他组织的记录、看不到的记录、必填、清除、未改变的旧值不再检查；名称接口：
 * 只返回可见记录、数量与格式校验；导出显示名称，删除后为空）。
 * Lookup fields round 1: functional tests (definitions: a linked entity is required, other types refuse it, it is
 * fixed after creation, custom modules refuse lookups, formulas cannot reference them; values: ids stored, bad
 * format, missing, other tenants' and invisible records refused, required, cleared, unchanged old values not
 * re-checked; names endpoint: visible records only, count and format checks; exports show names, blank once deleted).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accountContacts from '@/app/api/accounts/[id]/contacts/route';
import * as accountItem from '@/app/api/accounts/[id]/route';
import * as accounts from '@/app/api/accounts/route';
import * as fieldItem from '@/app/api/custom-fields/[id]/route';
import * as fields from '@/app/api/custom-fields/route';
import * as moduleFields from '@/app/api/custom-modules/[id]/fields/route';
import * as modules from '@/app/api/custom-modules/route';
import * as dealExport from '@/app/api/deals/export/route';
import * as dealItem from '@/app/api/deals/[id]/route';
import * as deals from '@/app/api/deals/route';
import * as lookup from '@/app/api/lookup/route';
import { parseCsv } from '@/server/csv';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const details = (r: { json: { error?: { details?: unknown } } }) => r.json.error?.details;
const newField = (body: object, token = a.token) => call(fields.POST, { token, body: { entity: 'DEAL', label: '介绍客户', type: 'LOOKUP', lookupEntity: 'ACCOUNT', ...body } });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('lookup fields R1 definitions', () => {
  it('关联对象、不可改、模块与公式 / linked entity, immutability, modules and formulas', async () => {
    const f = await newField({});
    expect(f.status).toBe(201);
    expect(f.json).toMatchObject({ type: 'LOOKUP', lookupEntity: 'ACCOUNT', options: [] });
    expect(details(await newField({ label: 'x1', lookupEntity: undefined }))).toEqual({ lookupEntity: ['required'] });
    expect(details(await newField({ label: 'x2', type: 'TEXT' }))).toEqual({ lookupEntity: ['not_allowed'] });
    expect((await newField({ label: 'x3', lookupEntity: 'USER' })).status).toBe(400);
    // 创建后不可改 / fixed after creation
    expect((await call(fieldItem.PATCH, { token: a.token, params: { id: f.json.id }, body: { lookupEntity: 'CONTACT' }, method: 'PATCH' })).status).toBe(400);
    expect((await call(fieldItem.PATCH, { token: a.token, params: { id: f.json.id }, body: { label: '推荐客户', required: true }, method: 'PATCH' })).json).toMatchObject({ label: '推荐客户', required: true, lookupEntity: 'ACCOUNT' });
    // 自定义模块不支持；公式不能引用 / modules refuse lookups; formulas cannot reference them
    const mod = (await call(modules.POST, { token: a.token, body: { name: '合同' } })).json;
    expect(details(await call(moduleFields.POST, { token: a.token, params: { id: mod.id }, body: { label: '客户', type: 'LOOKUP' } }))).toEqual({ type: ['not_allowed'] });
    const formula = await call(fields.POST, { token: a.token, body: { entity: 'DEAL', label: '公式', type: 'FORMULA', formulaResultType: 'TEXT', formulaExpression: `{${f.json.key}}` } });
    expect(details(formula)).toEqual({ formulaExpression: [`unknown_field:${f.json.key}`] });
  });
});

describe('lookup fields R1 values', () => {
  it('保存、校验、可见范围、必填、清除与旧值 / storing, validation, visibility, required, clearing and old values', async () => {
    const f = (await newField({})).json;
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '主客户' } })).json;
    const ref = (await call(accounts.POST, { token: a.token, body: { name: '介绍方' } })).json;
    const mk = (custom: object, token = a.token, accountId = acc.id) => call(deals.POST, { token, body: { name: '商机', accountId, custom } });
    const ok = await mk({ [f.key]: ref.id.toUpperCase() });
    expect(ok.status).toBe(201);
    expect(ok.json.custom).toEqual({ [f.key]: ref.id });
    expect(details(await mk({ [f.key]: 'not-a-uuid' }))).toEqual({ [`custom.${f.key}`]: ['invalid'] });
    expect(details(await mk({ [f.key]: '00000000-0000-4000-8000-000000000000' }))).toEqual({ [`custom.${f.key}`]: ['lookup_not_found'] });
    const b = await createTenant('B');
    const bAcc = (await call(accounts.POST, { token: b.token, body: { name: '他组织客户' } })).json;
    expect(details(await mk({ [f.key]: bAcc.id }))).toEqual({ [`custom.${f.key}`]: ['lookup_not_found'] });

    // 销售看不到他人的客户：不能关联 / a rep cannot link an account they cannot see
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const mine = (await call(accounts.POST, { token: rep.token, body: { name: '自己的客户' } })).json;
    expect(details(await mk({ [f.key]: ref.id }, rep.token, mine.id))).toEqual({ [`custom.${f.key}`]: ['lookup_not_found'] });
    const repDeal = await mk({ [f.key]: mine.id }, rep.token, mine.id);
    expect(repDeal.status).toBe(201);
    // 管理员把销售的商机关联到销售看不到的客户；销售修改其他字段（不改查找值）不受影响 / unchanged old values are not re-checked
    await call(dealItem.PATCH, { token: a.token, params: { id: repDeal.json.id }, body: { custom: { [f.key]: ref.id } }, method: 'PATCH' });
    expect((await call(dealItem.PATCH, { token: rep.token, params: { id: repDeal.json.id }, body: { name: '改名', custom: { [f.key]: ref.id } }, method: 'PATCH' })).status).toBe(200);
    // 名称接口：销售看不到“介绍方”/ the names endpoint hides it from the rep
    expect((await call(lookup.GET, { token: rep.token, query: { entity: 'ACCOUNT', ids: `${ref.id},${mine.id}` } })).json.names).toEqual({ [mine.id]: '自己的客户' });
    expect((await call(lookup.GET, { token: a.token, query: { entity: 'ACCOUNT', ids: `${ref.id},${bAcc.id}` } })).json.names).toEqual({ [ref.id]: '介绍方' });
    expect((await call(lookup.GET, { token: a.token, query: { entity: 'ACCOUNT', ids: 'x' } })).status).toBe(400);
    expect((await call(lookup.GET, { token: a.token, query: { entity: 'ACCOUNT', ids: Array.from({ length: 101 }, () => crypto.randomUUID()).join(',') } })).status).toBe(400);

    // 必填与清除 / required and clearing
    await call(fieldItem.PATCH, { token: a.token, params: { id: f.id }, body: { required: true }, method: 'PATCH' });
    expect(details(await mk({}))).toEqual({ [`custom.${f.key}`]: ['required'] });
    await call(fieldItem.PATCH, { token: a.token, params: { id: f.id }, body: { required: false }, method: 'PATCH' });
    expect((await call(dealItem.PATCH, { token: a.token, params: { id: ok.json.id }, body: { custom: { [f.key]: null } }, method: 'PATCH' })).json.custom).toEqual({});

    // 联系人查找 / contact lookups
    const cf = (await newField({ label: '技术对接人', lookupEntity: 'CONTACT' })).json;
    const c = (await call(accountContacts.POST, { token: a.token, params: { id: acc.id }, body: { name: '王工' } })).json;
    expect((await mk({ [cf.key]: c.id })).status).toBe(201);
    expect((await call(lookup.GET, { token: a.token, query: { entity: 'CONTACT', ids: c.id } })).json.names).toEqual({ [c.id]: '王工' });

    // 导出显示名称；被关联的记录删除后为空 / exports show names; blank once the record is deleted
    const exportCol = async () => {
      const res = await dealExport.GET(new Request('http://localhost/api/x', { headers: { authorization: `Bearer ${a.token}` } }), { params: Promise.resolve({}) });
      const rows = parseCsv((await res.text()).replace(/^﻿/, ''));
      const i = rows[0]!.indexOf('介绍客户');
      return rows.slice(1).map((r) => r[i] ?? '');
    };
    expect(await exportCol()).toContain('介绍方');
    expect((await call(accountItem.DELETE, { token: a.token, params: { id: ref.id }, method: 'DELETE' })).status).toBe(204);
    expect(await exportCol()).not.toContain('介绍方');
  });
});
