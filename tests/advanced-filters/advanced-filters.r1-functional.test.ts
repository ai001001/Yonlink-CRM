/**
 * 高级筛选 第一轮：功能测试（文本、下拉、数字、日期、负责人、自定义字段的各种比较；多个条件全部满足；与原有筛选同时生效；
 * 可见范围不被扩大；隐藏字段不能作条件；输入校验；视图保存与导出生效）。
 * Advanced filters round 1: functional tests (text, picklist, number, date, owner and custom-field operators; all
 * conditions must hold; combined with the existing filters; visibility is never widened; hidden fields are refused;
 * input checks; saved views and exports honour adv).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as fields from '@/app/api/custom-fields/route';
import * as dealExport from '@/app/api/deals/export/route';
import * as deals from '@/app/api/deals/route';
import * as fieldPerms from '@/app/api/field-permissions/route';
import * as leads from '@/app/api/leads/route';
import * as views from '@/app/api/views/route';
import { parseCsv } from '@/server/csv';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
type Cond = { field: string; op: string; value?: string; value2?: string };
const leadNames = async (adv: Cond[], token = a.token, extra: Record<string, string> = {}) =>
  ((await call(leads.GET, { token, query: { adv: JSON.stringify(adv), pageSize: '100', ...extra } })).json.items as { name: string }[]).map((l) => l.name).sort();
const details = (r: { json: { error?: { details?: unknown } } }) => r.json.error?.details;

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('advanced filters R1', () => {
  it('线索：文本、下拉、数字、日期、负责人 / leads: text, picklist, number, date, owner', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const add = (body: object, token = a.token) => call(leads.POST, { token, body }).then((r) => r.json);
    const l1 = await add({ name: '张伟', company: '星河科技', email: 'zw@xinghe.com', source: 'WEBSITE', status: 'CONTACTED' });
    const l2 = await add({ name: '李娜', company: '星辰贸易', source: 'EXHIBITION' });
    const l3 = await add({ name: '王强', status: 'QUALIFIED' }, rep.token);
    // 评分由数据库触发器按评分规则计算（没有规则时为 0），这里只改创建时间 / scores come from a trigger (0 without rules); only the creation time is set
    await prisma.lead.update({ where: { id: l1.id }, data: { createdAt: new Date('2026-01-10T08:00:00Z') } });
    await prisma.lead.update({ where: { id: l2.id }, data: { createdAt: new Date('2026-03-05T08:00:00Z') } });

    // 文本 / text
    expect(await leadNames([{ field: 'company', op: 'CONTAINS', value: '星' }])).toEqual(['李娜', '张伟'].sort());
    expect(await leadNames([{ field: 'company', op: 'STARTS_WITH', value: '星辰' }])).toEqual(['李娜'].sort());
    expect(await leadNames([{ field: 'email', op: 'EQUALS', value: 'ZW@XINGHE.COM' }])).toEqual(['张伟'].sort());
    expect(await leadNames([{ field: 'company', op: 'IS_EMPTY' }])).toEqual(['王强'].sort());
    expect(await leadNames([{ field: 'company', op: 'NOT_EMPTY' }])).toEqual(['李娜', '张伟'].sort());
    // 下拉 / picklists
    expect(await leadNames([{ field: 'source', op: 'EQUALS', value: 'WEBSITE' }])).toEqual(['张伟'].sort());
    expect(await leadNames([{ field: 'source', op: 'NOT_EQUALS', value: 'WEBSITE' }])).toEqual(['李娜', '王强'].sort());
    expect(await leadNames([{ field: 'status', op: 'NOT_EQUALS', value: 'NEW' }])).toEqual(['张伟', '王强'].sort());
    // 数字（金额比较见商机用例）/ numbers (amount comparisons are in the deal case)
    expect(await leadNames([{ field: 'score', op: 'EQUALS', value: '0' }])).toEqual(['张伟', '李娜', '王强'].sort());
    expect(await leadNames([{ field: 'score', op: 'GT', value: '0' }])).toEqual([]);
    expect(await leadNames([{ field: 'score', op: 'BETWEEN', value: '-1', value2: '1' }])).toEqual(['张伟', '李娜', '王强'].sort());
    // 日期 / dates
    expect(await leadNames([{ field: 'createdAt', op: 'BEFORE', value: '2026-02-01' }])).toEqual(['张伟'].sort());
    expect(await leadNames([{ field: 'createdAt', op: 'BETWEEN', value: '2026-01-10', value2: '2026-03-05' }])).toEqual(['李娜', '张伟'].sort());
    expect(await leadNames([{ field: 'createdAt', op: 'AFTER', value: '2026-03-05' }])).toEqual(['王强'].sort());
    expect(await leadNames([{ field: 'createdAt', op: 'LAST_DAYS', value: '7' }])).toEqual(['王强'].sort());
    // 负责人 / owner
    expect(await leadNames([{ field: 'ownerId', op: 'EQUALS', value: rep.user.id }])).toEqual(['王强'].sort());
    expect(await leadNames([{ field: 'ownerId', op: 'ME' }], rep.token)).toEqual(['王强'].sort());
    // 多个条件全部满足；与原有筛选同时生效 / all conditions hold; combined with existing filters
    expect(await leadNames([{ field: 'company', op: 'CONTAINS', value: '星' }, { field: 'createdAt', op: 'BEFORE', value: '2026-02-01' }])).toEqual(['张伟'].sort());
    expect(await leadNames([{ field: 'company', op: 'CONTAINS', value: '星' }], a.token, { source: 'EXHIBITION' })).toEqual(['李娜'].sort());
    // 可见范围不被扩大 / visibility is never widened
    expect(await leadNames([{ field: 'score', op: 'EQUALS', value: '0' }], rep.token)).toEqual(['王强'].sort());
  });

  it('自定义字段、隐藏字段与校验 / custom fields, hidden fields and validation', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const pick = (await call(fields.POST, { token: a.token, body: { entity: 'LEAD', label: '级别', type: 'PICKLIST', options: ['A', 'B'] } })).json;
    const flag = (await call(fields.POST, { token: a.token, body: { entity: 'LEAD', label: '重点', type: 'CHECKBOX' } })).json;
    const multi = (await call(fields.POST, { token: a.token, body: { entity: 'LEAD', label: '行业', type: 'MULTI_PICKLIST', options: ['制造', '零售'] } })).json;
    const note = (await call(fields.POST, { token: a.token, body: { entity: 'LEAD', label: '备注项', type: 'TEXT' } })).json;
    await call(leads.POST, { token: a.token, body: { name: 'A级', custom: { [pick.key]: 'A', [flag.key]: true, [multi.key]: ['制造', '零售'], [note.key]: '关注降价' } } });
    await call(leads.POST, { token: a.token, body: { name: 'B级', custom: { [pick.key]: 'B', [multi.key]: ['零售'] } } });
    await call(leads.POST, { token: a.token, body: { name: '未分级' } });
    const k = (f: { key: string }) => `custom.${f.key}`;
    expect(await leadNames([{ field: k(pick), op: 'EQUALS', value: 'A' }])).toEqual(['A级'].sort());
    expect(await leadNames([{ field: k(flag), op: 'EQUALS', value: 'true' }])).toEqual(['A级'].sort());
    expect(await leadNames([{ field: k(multi), op: 'EQUALS', value: '零售' }])).toEqual(['A级', 'B级'].sort());
    expect(await leadNames([{ field: k(note), op: 'CONTAINS', value: '降价' }])).toEqual(['A级'].sort());
    expect(await leadNames([{ field: k(pick), op: 'IS_EMPTY' }])).toEqual(['未分级'].sort());
    expect(await leadNames([{ field: k(pick), op: 'NOT_EMPTY' }])).toEqual(['A级', 'B级'].sort());

    // 隐藏字段不能作条件 / hidden fields are refused
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'LEAD', role: 'SALES', rules: { email: 'HIDDEN', [k(pick)]: 'HIDDEN' } }, method: 'PUT' });
    const q = (adv: unknown, token = rep.token) => call(leads.GET, { token, query: { adv: JSON.stringify(adv) } });
    expect(details(await q([{ field: 'email', op: 'CONTAINS', value: 'x' }]))).toEqual({ 'adv.0.field': ['hidden_field'] });
    expect(details(await q([{ field: k(pick), op: 'EQUALS', value: 'A' }]))).toEqual({ 'adv.0.field': ['hidden_field'] });

    // 校验 / validation
    expect(details(await call(leads.GET, { token: a.token, query: { adv: '{bad' } }))).toEqual({ adv: ['invalid_json'] });
    expect(details(await q([{ field: 'nope', op: 'EQUALS', value: 'x' }], a.token))).toEqual({ 'adv.0.field': ['invalid_field'] });
    expect(details(await q([{ field: 'score', op: 'CONTAINS', value: '1' }], a.token))).toEqual({ 'adv.0.op': ['invalid_op'] });
    expect(details(await q([{ field: 'score', op: 'GT', value: 'abc' }], a.token))).toEqual({ 'adv.0.value': ['invalid_number'] });
    expect(details(await q([{ field: 'createdAt', op: 'BETWEEN', value: '2026-01-01' }], a.token))).toEqual({ 'adv.0.value2': ['required'] });
    expect(details(await q([{ field: 'createdAt', op: 'BEFORE', value: '2026-13-40' }], a.token))).toEqual({ 'adv.0.value': ['invalid_date'] });
    expect(details(await q([{ field: 'company', op: 'IS_EMPTY', value: 'x' }], a.token))).toEqual({ 'adv.0.value': ['not_allowed'] });
    expect(details(await q([{ field: 'ownerId', op: 'EQUALS', value: 'me' }], a.token))).toEqual({ 'adv.0.value': ['invalid_user'] });
    expect(details(await q(Array(11).fill({ field: 'name', op: 'IS_EMPTY' }), a.token))).toEqual({ adv: ['invalid'] });
    expect((await q([], a.token)).status).toBe(200);
  });

  it('客户与商机、视图与导出 / accounts and deals, views and exports', async () => {
    const acc1 = (await call(accounts.POST, { token: a.token, body: { name: '大客户', industry: 'MANUFACTURING', website: 'https://big.example.com' } })).json;
    await call(accounts.POST, { token: a.token, body: { name: '小客户' } });
    const accNames = async (adv: Cond[]) => ((await call(accounts.GET, { token: a.token, query: { adv: JSON.stringify(adv) } })).json.items as { name: string }[]).map((x) => x.name);
    expect(await accNames([{ field: 'industry', op: 'EQUALS', value: 'MANUFACTURING' }])).toEqual(['大客户']);
    expect(await accNames([{ field: 'website', op: 'IS_EMPTY' }])).toEqual(['小客户']);

    await call(deals.POST, { token: a.token, body: { name: '百万单', accountId: acc1.id, amount: '1000000', expectedCloseDate: '2027-01-15' } });
    await call(deals.POST, { token: a.token, body: { name: '小单', accountId: acc1.id, amount: '5000' } });
    const dealQ = async (adv: Cond[]) => (await call(deals.GET, { token: a.token, query: { adv: JSON.stringify(adv) } })).json;
    const big = await dealQ([{ field: 'amount', op: 'GT', value: '100000' }]);
    expect(big.items.map((x: { name: string }) => x.name)).toEqual(['百万单']);
    // 金额合计按筛选结果 / sums follow the filter
    expect(big.sums).toEqual([{ currency: 'CNY', amount: '1000000' }]);
    expect((await dealQ([{ field: 'expectedCloseDate', op: 'IS_EMPTY' }])).items.map((x: { name: string }) => x.name)).toEqual(['小单']);

    // 视图保存 adv / views keep adv
    const adv = JSON.stringify([{ field: 'amount', op: 'GT', value: '100000' }]);
    const v = await call(views.POST, { token: a.token, body: { entity: 'deals', name: '大单', filters: { adv } } });
    expect(v.status).toBe(201);
    expect(v.json.filters).toEqual({ adv });
    // 导出按 adv 筛选 / exports honour adv
    const res = await dealExport.GET(new Request(`http://localhost/api/x?adv=${encodeURIComponent(adv)}`, { headers: { authorization: `Bearer ${a.token}` } }), { params: Promise.resolve({}) });
    const rows = parseCsv((await res.text()).replace(/^﻿/, ''));
    expect(rows.slice(1).map((r) => r[0])).toEqual(['百万单']);
  });
});
