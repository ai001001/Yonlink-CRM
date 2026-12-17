/**
 * 自定义按钮 第一轮：功能测试（新建、修改、删除与审计；URL 模板校验：协议、主机部分不能有合并字段、未知字段、花括号；
 * 名称唯一与数量上限；只有 customfield.manage 可维护；生成链接：合并字段取值与 URL 编码、日期与自定义字段、角色过滤、
 * 停用不显示、记录不可见 404、组织隔离）。
 * Custom buttons round 1: functional tests (create, update, delete with audit; template checks: scheme, merge fields in
 * the host, unknown fields, braces; unique labels and the limit; only customfield.manage maintains; rendering: values
 * and URL encoding, dates and custom fields, role filter, inactive hidden, invisible records 404, tenant isolation).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as fields from '@/app/api/custom-fields/route';
import * as one from '@/app/api/custom-buttons/[id]/route';
import * as render from '@/app/api/custom-buttons/render/route';
import * as route from '@/app/api/custom-buttons/route';
import * as deals from '@/app/api/deals/route';
import * as leads from '@/app/api/leads/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const create = (body: object, token = a.token) => call(route.POST, { token, body: { entity: 'LEAD', label: '查询', urlTemplate: 'https://example.com/q?x={{name}}', ...body } });
const links = (entity: string, recordId: string, token = a.token) => call(render.GET, { token, query: { entity, recordId } });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('custom buttons R1', () => {
  it('增删改与审计 / CRUD and audit', async () => {
    const r = await create({ label: '企业查询', roles: ['SALES'], position: 2 });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ entity: 'LEAD', label: '企业查询', roles: ['SALES'], isActive: true, position: 2 });
    const list = (await call(route.GET, { token: a.token, query: { entity: 'LEAD' } })).json;
    expect(list.items).toHaveLength(1);
    expect(list.mergeFields.standard).toContain('email');
    expect((await call(one.PATCH, { token: a.token, params: { id: r.json.id }, body: { isActive: false, label: '改名' }, method: 'PATCH' })).json).toMatchObject({ isActive: false, label: '改名' });
    expect((await call(one.PATCH, { token: a.token, params: { id: r.json.id }, body: { entity: 'DEAL' }, method: 'PATCH' })).status).toBe(400);
    expect((await call(one.DELETE, { token: a.token, params: { id: r.json.id }, method: 'DELETE' })).status).toBe(204);
    const actions = (await prisma.auditLog.findMany({ where: { entityType: 'custombutton' }, orderBy: { createdAt: 'asc' } })).map((x) => x.action);
    expect(actions).toEqual(['custombutton.create', 'custombutton.update', 'custombutton.delete']);
  });

  it('模板校验、唯一与上限 / template checks, uniqueness and limit', async () => {
    const err = async (urlTemplate: string) => (await create({ label: `t${Math.random()}`, urlTemplate })).json.error?.details?.urlTemplate;
    expect(await err('javascript:alert(1)')).toEqual(['scheme']);
    expect(await err('ftp://example.com')).toEqual(['scheme']);
    expect(await err('https://{{website}}/x')).toEqual(['host_placeholder']);
    expect(await err('https://evil{{name}}.com/x')).toEqual(['host_placeholder']);
    expect(await err('https:///x')).toEqual(['host_placeholder']);
    expect(await err('https://example.com/{{nope}}')).toEqual(['unknown_field']);
    expect(await err('https://example.com/{{custom.nope}}')).toEqual(['unknown_field']);
    expect(await err('https://example.com/{{name}')).toEqual(['syntax']);
    expect(await err('https://example.com/}{name')).toEqual(['syntax']);
    for (const body of [{ label: '' }, { label: 'x'.repeat(41) }, { entity: 'CONTACT' }, { roles: ['BOSS'] }, { roles: ['SALES', 'SALES'] }, { position: -1 }, { onClick: 'x' }]) expect((await create(body)).status).toBe(400);
    expect((await create({ label: 'Same' })).status).toBe(201);
    expect((await create({ label: 'same' })).json.error.details).toEqual({ label: ['taken'] });
    expect((await create({ entity: 'DEAL', label: 'same' })).status).toBe(201);
    for (let i = 0; i < 9; i++) await create({ label: `L${i}` });
    expect((await create({ label: '第 11 个' })).json.error.details).toEqual({ buttons: ['limit'] });
    // 权限 / permissions
    const mgr = await addUser(a.org.id, 'MANAGER', 'mgr');
    expect((await create({ label: '经理的' }, mgr.token)).status).toBe(403);
    expect((await call(route.GET, { token: mgr.token })).status).toBe(403);
  });

  it('生成链接 / rendering', async () => {
    const tier = (await call(fields.POST, { token: a.token, body: { entity: 'DEAL', label: '级别', type: 'TEXT' } })).json;
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const lead = (await call(leads.POST, { token: rep.token, body: { name: '张 三&李四', email: 'z@example.com' } })).json;
    await create({ label: '搜索', urlTemplate: 'https://example.com/search?q={{name}}&mail={{email}}&co={{company}}' });
    await create({ label: '只给经理', roles: ['MANAGER'] });
    await create({ label: '停用的', isActive: false });
    const r = (await links('LEAD', lead.id, rep.token)).json;
    expect(r.map((x: { label: string }) => x.label)).toEqual(['搜索']);
    expect(r[0].url).toBe('https://example.com/search?q=%E5%BC%A0%20%E4%B8%89%26%E6%9D%8E%E5%9B%9B&mail=z%40example.com&co=');
    // 商机：日期、金额与自定义字段 / deals: date, amount and custom fields
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
    const deal = (await call(deals.POST, { token: a.token, body: { name: '单', accountId: acc.id, amount: '1234.5', expectedCloseDate: '2027-03-31', custom: { [tier.key]: 'A/B' } } })).json;
    await create({ entity: 'DEAL', label: '报价', urlTemplate: `https://example.com/d/{{id}}?amt={{amount}}&close={{expectedCloseDate}}&tier={{custom.${tier.key}}}` });
    expect((await links('DEAL', deal.id)).json[0].url).toBe(`https://example.com/d/${deal.id}?amt=1234.5&close=2027-03-31&tier=A%2FB`);
    // 不可见的记录与其他组织 / invisible records and other tenants
    const other = await addUser(a.org.id, 'SALES', 'other');
    expect((await links('LEAD', lead.id, other.token)).status).toBe(404);
    const b = await createTenant('B');
    expect((await links('LEAD', lead.id, b.token)).status).toBe(404);
    expect((await call(render.GET, { token: a.token, query: { entity: 'CONTACT', recordId: lead.id } })).status).toBe(400);
    expect((await call(render.GET, { query: { entity: 'LEAD', recordId: lead.id } })).status).toBe(401);
  });
});
