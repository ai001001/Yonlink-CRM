/**
 * 字段依赖 第一轮：功能测试（校验：父子字段、父值、子选项、重复、映射为空、父子相同、子字段已有依赖；权限、审计、
 * 字段目录；生效：标准父字段（客户行业）与自定义父字段（自定义下拉）、新建与修改按写入后的值、父字段为空或该值
 * 未设置时不限制、改父值后旧子值被拒、停用后不限制；子字段对用户只读时不检查；线索、商机、联系人）。
 * Field dependencies round 1: functional tests.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accountItem from '@/app/api/accounts/[id]/route';
import * as accounts from '@/app/api/accounts/route';
import * as accountContacts from '@/app/api/accounts/[id]/contacts/route';
import * as customFields from '@/app/api/custom-fields/route';
import * as deals from '@/app/api/deals/route';
import * as depItem from '@/app/api/field-dependencies/[id]/route';
import * as deps from '@/app/api/field-dependencies/route';
import * as depFields from '@/app/api/field-dependencies/fields/route';
import * as fieldPerms from '@/app/api/field-permissions/route';
import * as leads from '@/app/api/leads/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
let mgr: Awaited<ReturnType<typeof addUser>>;
let rep: Awaited<ReturnType<typeof addUser>>;

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
  mgr = await addUser(a.org.id, 'MANAGER', '经理');
  rep = await addUser(a.org.id, 'SALES', '销售');
});

const field = async (entity: string, label: string, options: string[]) => (await call(customFields.POST, { token: a.token, body: { entity, label, type: 'PICKLIST', options } })).json as { id: string; key: string };
const dep = (body: object, token = a.token) => call(deps.POST, { token, body });

describe('field dependencies R1', () => {
  it('校验、权限、审计、字段目录 / validation, permissions, audit, catalogue', async () => {
    const sub = await field('ACCOUNT', '细分行业', ['汽车零部件', '机床', '软件', '硬件']);
    const text = (await call(customFields.POST, { token: a.token, body: { entity: 'ACCOUNT', label: '备注', type: 'TEXT' } })).json;
    const base = { entity: 'ACCOUNT', parentField: 'industry', childField: `custom.${sub.key}`, mapping: { MANUFACTURING: ['汽车零部件', '机床'], IT: ['软件', '硬件'] } };
    const bad: [object, Record<string, string[]>][] = [
      [{ ...base, parentField: 'name' }, { parentField: ['invalid_field'] }],
      [{ ...base, childField: 'industry' }, { childField: ['invalid_field', 'same_as_parent'] }],
      [{ ...base, childField: `custom.${text.key}` }, { childField: ['invalid_field'] }],
      [{ ...base, mapping: { NOPE: ['机床'] } }, { 'mapping.NOPE': ['invalid_parent_value'] }],
      [{ ...base, mapping: { IT: ['机床', '机床'] } }, { 'mapping.IT': ['duplicate'] }],
      [{ ...base, mapping: { IT: ['不存在'] } }, { 'mapping.IT': ['invalid_option'] }],
      [{ ...base, mapping: {} }, { mapping: ['required'] }],
      [{ ...base, parentField: `custom.${sub.key}`, mapping: { 机床: ['机床'] } }, { childField: ['same_as_parent'] }],
    ];
    for (const [body, details] of bad) {
      const r = await dep(body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.json.error.details).toEqual(details);
    }
    // 只有管理员能维护 / admins only
    for (const u of [mgr, rep]) expect((await dep(base, u.token)).status).toBe(403);
    const ok = await dep(base);
    expect(ok.status).toBe(201);
    expect((await dep(base)).json.error.details).toEqual({ childField: ['taken'] });
    // 所有用户可读启用的依赖；停用后普通用户看不到 / everyone reads active ones; inactive ones are hidden from others
    expect((await call(deps.GET, { token: rep.token, query: { entity: 'ACCOUNT' } })).json.items).toHaveLength(1);
    await call(depItem.PATCH, { token: a.token, params: { id: ok.json.id }, body: { isActive: false }, method: 'PATCH' });
    expect((await call(deps.GET, { token: rep.token, query: { entity: 'ACCOUNT' } })).json.items).toEqual([]);
    expect((await call(depItem.PATCH, { token: a.token, params: { id: ok.json.id }, body: { mapping: { IT: ['不存在'] } }, method: 'PATCH' })).status).toBe(400);
    expect((await call(depItem.PATCH, { token: a.token, params: { id: ok.json.id }, body: { mapping: { IT: ['软件'] } }, method: 'PATCH' })).json.mapping).toEqual({ IT: ['软件'] });
    expect((await call(depItem.DELETE, { token: a.token, params: { id: ok.json.id }, method: 'DELETE' })).status).toBe(204);
    const logs = await prisma.auditLog.findMany({ where: { organizationId: a.org.id, entityType: 'fielddependency' }, orderBy: { createdAt: 'asc' } });
    expect(logs.map((l) => l.action)).toEqual(['fielddependency.create', 'fielddependency.update', 'fielddependency.update', 'fielddependency.delete']);
    // 字段目录：父字段含行业（含全部选项）与自定义下拉，子字段只有自定义下拉 / catalogue
    const cat = (await call(depFields.GET, { token: a.token, query: { entity: 'ACCOUNT' } })).json;
    expect(cat.parents.industry.values).toContain('MANUFACTURING');
    expect(Object.keys(cat.children)).toEqual([`custom.${sub.key}`]);
    expect(cat.children[`custom.${sub.key}`]).toEqual({ options: ['汽车零部件', '机床', '软件', '硬件'], label: '细分行业' });
    const lead = (await call(depFields.GET, { token: a.token, query: { entity: 'LEAD' } })).json;
    expect(Object.keys(lead.parents).sort()).toEqual(['source', 'status']);
    const b = await createTenant('B');
    expect((await call(deps.GET, { token: b.token, query: {} })).json.items).toEqual([]);
  });

  it('客户行业 → 细分行业：新建与修改 / account industry → sub-industry', async () => {
    const sub = await field('ACCOUNT', '细分行业', ['汽车零部件', '机床', '软件', '硬件']);
    const d = (await dep({ entity: 'ACCOUNT', parentField: 'industry', childField: `custom.${sub.key}`, mapping: { MANUFACTURING: ['汽车零部件', '机床'], IT: ['软件', '硬件'] } })).json;
    const create = (body: object) => call(accounts.POST, { token: a.token, body: { name: '客户', ...body } });
    expect((await create({ industry: 'MANUFACTURING', custom: { [sub.key]: '软件' } })).json.error.details).toEqual({ [`custom.${sub.key}`]: ['dependency_invalid'] });
    const ok = (await create({ industry: 'MANUFACTURING', custom: { [sub.key]: '机床' } })).json;
    expect(ok.custom).toEqual({ [sub.key]: '机床' });
    // 父字段为空或该值未设置：不限制 / empty parent or unmapped value: no restriction
    expect((await create({ custom: { [sub.key]: '软件' } })).status).toBe(201);
    expect((await create({ industry: 'RETAIL', custom: { [sub.key]: '机床' } })).status).toBe(201);
    // 改父值后旧子值不再合法；同时改子值则可以 / changing the parent invalidates the old child unless the child changes too
    const patch = (body: object) => call(accountItem.PATCH, { token: a.token, params: { id: ok.id }, body, method: 'PATCH' });
    expect((await patch({ industry: 'IT' })).json.error.details).toEqual({ [`custom.${sub.key}`]: ['dependency_invalid'] });
    expect((await patch({ industry: 'IT', custom: { [sub.key]: '软件' } })).status).toBe(200);
    expect((await patch({ industry: 'IT', custom: { [sub.key]: null } })).status).toBe(200);
    // 停用后不限制 / an inactive dependency does not apply
    await call(depItem.PATCH, { token: a.token, params: { id: d.id }, body: { isActive: false }, method: 'PATCH' });
    expect((await patch({ industry: 'MANUFACTURING', custom: { [sub.key]: '软件' } })).status).toBe(200);
  });

  it('自定义父字段、线索与商机、联系人；只读子字段不检查 / custom parents, leads, deals, contacts; read-only children', async () => {
    // 线索：来源 → 渠道细分 / leads: source → channel
    const channel = await field('LEAD', '渠道细分', ['官网表单', '在线客服', '老客户', '合作伙伴']);
    await dep({ entity: 'LEAD', parentField: 'source', childField: `custom.${channel.key}`, mapping: { WEBSITE: ['官网表单', '在线客服'], REFERRAL: ['老客户', '合作伙伴'] } });
    expect((await call(leads.POST, { token: rep.token, body: { name: '线索', source: 'WEBSITE', custom: { [channel.key]: '老客户' } } })).status).toBe(400);
    expect((await call(leads.POST, { token: rep.token, body: { name: '线索', source: 'WEBSITE', custom: { [channel.key]: '在线客服' } } })).status).toBe(201);
    // 子字段对销售只读：不检查（销售无法修改）/ a read-only child for sales is not checked
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'LEAD', role: 'SALES', rules: { [`custom.${channel.key}`]: 'READ_ONLY' } }, method: 'PUT' });
    const l = (await call(leads.POST, { token: a.token, body: { name: '管理员建', source: 'WEBSITE', ownerId: rep.user.id, custom: { [channel.key]: '官网表单' } } })).json;
    const leadItem = await import('@/app/api/leads/[id]/route');
    expect((await call(leadItem.PATCH, { token: rep.token, params: { id: l.id }, body: { source: 'REFERRAL' }, method: 'PATCH' })).status).toBe(200);
    // 商机：自定义父字段 → 自定义子字段 / deals: custom parent → custom child
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
    const region = await field('DEAL', '区域', ['华东', '华南']);
    const city = await field('DEAL', '城市', ['上海', '杭州', '广州', '深圳']);
    await dep({ entity: 'DEAL', parentField: `custom.${region.key}`, childField: `custom.${city.key}`, mapping: { 华东: ['上海', '杭州'], 华南: ['广州', '深圳'] } });
    const deal = (body: object) => call(deals.POST, { token: a.token, body: { name: '商机', accountId: acc.id, amount: '1', ...body } });
    expect((await deal({ custom: { [region.key]: '华东', [city.key]: '深圳' } })).json.error.details).toEqual({ [`custom.${city.key}`]: ['dependency_invalid'] });
    expect((await deal({ custom: { [region.key]: '华南', [city.key]: '深圳' } })).status).toBe(201);
    // 联系人：自定义父字段 / contacts: custom parent
    const level = await field('CONTACT', '决策层级', ['高层', '中层']);
    const role = await field('CONTACT', '角色', ['总经理', '副总', '部门经理']);
    await dep({ entity: 'CONTACT', parentField: `custom.${level.key}`, childField: `custom.${role.key}`, mapping: { 高层: ['总经理', '副总'], 中层: ['部门经理'] } });
    expect((await call(accountContacts.POST, { token: a.token, params: { id: acc.id }, body: { name: '张三', custom: { [level.key]: '中层', [role.key]: '总经理' } } })).status).toBe(400);
    expect((await call(accountContacts.POST, { token: a.token, params: { id: acc.id }, body: { name: '张三', custom: { [level.key]: '中层', [role.key]: '部门经理' } } })).status).toBe(201);
  });
});
