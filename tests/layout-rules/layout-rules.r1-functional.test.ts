/**
 * 布局规则 第一轮：功能测试（规则校验：字段、比较方式、取值、目标、条件字段不能做目标、至少一个目标；权限、名称唯一、
 * 对象不可改、审计；必填：商机输单时描述必填（新建与修改按写入后的值）、自定义下拉与勾选做条件、自定义字段做必填、
 * 多条规则、规则停用后不要求、对用户隐藏或只读的字段不要求、客户与联系人；只读用户只看启用的规则；字段目录）。
 * Layout rules round 1: functional tests.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as accountContacts from '@/app/api/accounts/[id]/contacts/route';
import * as contactItem from '@/app/api/contacts/[id]/route';
import * as customFields from '@/app/api/custom-fields/route';
import * as dealItem from '@/app/api/deals/[id]/route';
import * as deals from '@/app/api/deals/route';
import * as fieldPerms from '@/app/api/field-permissions/route';
import * as leads from '@/app/api/leads/route';
import * as fieldsRoute from '@/app/api/layout-rules/fields/route';
import * as ruleItem from '@/app/api/layout-rules/[id]/route';
import * as rules from '@/app/api/layout-rules/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
let mgr: Awaited<ReturnType<typeof addUser>>;
let rep: Awaited<ReturnType<typeof addUser>>;
let acc: { id: string };

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
  mgr = await addUser(a.org.id, 'MANAGER', '经理');
  rep = await addUser(a.org.id, 'SALES', '销售');
  acc = (await call(accounts.POST, { token: a.token, body: { name: '客户', ownerId: rep.user.id } })).json;
});

const rule = (body: object, token = a.token) => call(rules.POST, { token, body: { name: '输单原因', entity: 'DEAL', conditions: [{ field: 'stage', op: 'EQUALS', value: 'CLOSED_LOST' }], requireFields: ['description'], ...body } });
const newDeal = (body: object, token = a.token) => call(deals.POST, { token, body: { name: '商机', accountId: acc.id, amount: '100', ...body } });
const patchDeal = (id: string, body: object, token = a.token) => call(dealItem.PATCH, { token, params: { id }, body, method: 'PATCH' });

describe('layout rules R1', () => {
  it('规则校验、权限、唯一、审计 / validation, permissions, uniqueness, audit', async () => {
    const bad: [object, Record<string, string[]>][] = [
      [{ conditions: [] }, {}],
      [{ conditions: [{ field: 'nope', op: 'EQUALS', value: 'x' }] }, { 'conditions.0.field': ['invalid_field'] }],
      [{ conditions: [{ field: 'name', op: 'EQUALS', value: 'x' }] }, { 'conditions.0.op': ['invalid_op'] }],
      [{ conditions: [{ field: 'stage', op: 'EQUALS' }] }, { 'conditions.0.value': ['required'] }],
      [{ conditions: [{ field: 'stage', op: 'IS_EMPTY', value: 'x' }] }, { 'conditions.0.value': ['not_allowed'] }],
      [{ conditions: [{ field: 'stage', op: 'EQUALS', value: 'LOST' }] }, { 'conditions.0.value': ['invalid_value'] }],
      [{ requireFields: ['amount'] }, { 'requireFields.0': ['invalid_field'] }],
      [{ requireFields: [], showFields: [] }, { showFields: ['required'] }],
      [{ requireFields: ['description', 'description'] }, { requireFields: ['duplicate'] }],
      [{ conditions: [{ field: 'description', op: 'IS_EMPTY' }], requireFields: ['description'] }, { 'requireFields.0': ['is_condition'] }],
      [{ entity: 'CONTACT', conditions: [{ field: 'isPrimary', op: 'EQUALS', value: 'yes' }], requireFields: ['email'] }, { 'conditions.0.value': ['invalid_value'] }],
    ];
    for (const [body, details] of bad) {
      const r = await rule(body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      if (Object.keys(details).length) expect(r.json.error.details).toEqual(details);
    }
    expect((await rule({}, rep.token)).status).toBe(403);
    const ok = await rule({}, mgr.token);
    expect(ok.status).toBe(201);
    expect((await rule({ name: ' 输单原因 ' })).json.error.details).toEqual({ name: ['taken'] });
    // 对象不可改；只启停 / the entity is fixed; toggling only
    expect((await call(ruleItem.PATCH, { token: a.token, params: { id: ok.json.id }, body: { entity: 'LEAD' }, method: 'PATCH' })).json.error.details).toEqual({ entity: ['immutable'] });
    expect((await call(ruleItem.PATCH, { token: a.token, params: { id: ok.json.id }, body: { isActive: false }, method: 'PATCH' })).json.isActive).toBe(false);
    expect((await call(ruleItem.PATCH, { token: a.token, params: { id: ok.json.id }, body: { requireFields: ['amount'] }, method: 'PATCH' })).status).toBe(400);
    // 销售只看到启用的规则 / sales only see active rules
    expect((await call(rules.GET, { token: rep.token, query: { entity: 'DEAL' } })).json.items).toEqual([]);
    expect((await call(rules.GET, { token: mgr.token, query: { entity: 'DEAL' } })).json.items).toHaveLength(1);
    expect((await call(ruleItem.DELETE, { token: a.token, params: { id: ok.json.id }, method: 'DELETE' })).status).toBe(204);
    const logs = await prisma.auditLog.findMany({ where: { organizationId: a.org.id, entityType: 'layoutrule' }, orderBy: { createdAt: 'asc' } });
    expect(logs.map((l) => l.action)).toEqual(['layoutrule.create', 'layoutrule.update', 'layoutrule.delete']);
    const b = await createTenant('B');
    expect((await call(rules.GET, { token: b.token, query: {} })).json.items).toEqual([]);
  });

  it('商机输单时描述必填（新建与修改）/ description required when a deal is lost', async () => {
    await rule({});
    expect((await newDeal({ stage: 'CLOSED_LOST' })).json.error.details).toEqual({ description: ['layout_required'] });
    expect((await newDeal({ stage: 'CLOSED_LOST', description: '   ' })).json.error.details).toEqual({ description: ['layout_required'] });
    expect((await newDeal({ stage: 'CLOSED_LOST', description: '价格太高' })).status).toBe(201);
    const d = (await newDeal({ stage: 'PROPOSAL' })).json;
    // 修改为输单：按写入后的值判断 / moving to lost checks the written values
    expect((await patchDeal(d.id, { stage: 'CLOSED_LOST' })).json.error.details).toEqual({ description: ['layout_required'] });
    expect((await patchDeal(d.id, { stage: 'CLOSED_LOST', description: '预算取消' })).status).toBe(200);
    // 之后清空描述也不行 / clearing it later is refused too
    expect((await patchDeal(d.id, { description: null })).status).toBe(400);
    // 规则停用后不要求 / an inactive rule does not apply
    await prisma.layoutRule.updateMany({ data: { isActive: false } });
    expect((await patchDeal(d.id, { description: null })).status).toBe(200);
  });

  it('自定义字段做条件与目标、多条规则 / custom fields as conditions and targets, several rules', async () => {
    const reason = (await call(customFields.POST, { token: a.token, body: { entity: 'DEAL', label: '输单原因', type: 'PICKLIST', options: ['价格', '竞品', '其他'] } })).json;
    const other = (await call(customFields.POST, { token: a.token, body: { entity: 'DEAL', label: '其他说明', type: 'TEXT' } })).json;
    const strategic = (await call(customFields.POST, { token: a.token, body: { entity: 'DEAL', label: '战略客户', type: 'CHECKBOX' } })).json;
    expect((await rule({ requireFields: [`custom.${reason.key}`] })).status).toBe(201);
    expect((await rule({ name: '其他须说明', conditions: [{ field: `custom.${reason.key}`, op: 'EQUALS', value: '其他' }], requireFields: [`custom.${other.key}`] })).status).toBe(201);
    expect((await rule({ name: '战略客户写日期', conditions: [{ field: `custom.${strategic.key}`, op: 'EQUALS', value: 'true' }], requireFields: ['expectedCloseDate'] })).status).toBe(201);
    expect((await newDeal({ stage: 'CLOSED_LOST' })).json.error.details).toEqual({ [`custom.${reason.key}`]: ['layout_required'] });
    expect((await newDeal({ stage: 'CLOSED_LOST', custom: { [reason.key]: '其他' } })).json.error.details).toEqual({ [`custom.${other.key}`]: ['layout_required'] });
    expect((await newDeal({ stage: 'CLOSED_LOST', custom: { [reason.key]: '其他', [other.key]: '项目暂停' } })).status).toBe(201);
    expect((await newDeal({ custom: { [strategic.key]: true } })).json.error.details).toEqual({ expectedCloseDate: ['layout_required'] });
    expect((await newDeal({ custom: { [strategic.key]: false } })).status).toBe(201);
    expect((await newDeal({ custom: { [strategic.key]: true }, expectedCloseDate: '2027-01-31' })).status).toBe(201);
    // 字段目录 / catalogue
    const cat = (await call(fieldsRoute.GET, { token: rep.token, query: { entity: 'DEAL' } })).json;
    expect(cat.conditions[`custom.${reason.key}`]).toMatchObject({ type: 'enum', values: ['价格', '竞品', '其他'], label: '输单原因', ops: ['EQUALS', 'NOT_EQUALS', 'IS_EMPTY', 'NOT_EMPTY'] });
    expect(cat.conditions[`custom.${other.key}`].ops).toEqual(['IS_EMPTY', 'NOT_EMPTY']);
    expect(cat.targets.map((x: { key: string }) => x.key)).toEqual(expect.arrayContaining(['expectedCloseDate', 'description', 'campaignId', `custom.${reason.key}`]));
    expect(cat.conditions.score).toBeUndefined();
  });

  it('对用户隐藏或只读的字段不要求；客户与联系人 / hidden or read-only fields are not required; accounts and contacts', async () => {
    await rule({ name: '线索邮箱', entity: 'LEAD', conditions: [{ field: 'source', op: 'EQUALS', value: 'WEBSITE' }], requireFields: ['email', 'phone'] });
    expect((await call(leads.POST, { token: rep.token, body: { name: '线索', source: 'WEBSITE' } })).json.error.details).toEqual({ email: ['layout_required'], phone: ['layout_required'] });
    // 电话对销售隐藏、邮箱只读：都不要求 / phone hidden, email read-only for sales: neither required
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'LEAD', role: 'SALES', rules: { phone: 'HIDDEN', email: 'READ_ONLY' } }, method: 'PUT' });
    expect((await call(leads.POST, { token: rep.token, body: { name: '线索', source: 'WEBSITE' } })).status).toBe(201);
    // 管理员仍需填写 / admins still must fill them
    expect((await call(leads.POST, { token: a.token, body: { name: '线索', source: 'WEBSITE' } })).status).toBe(400);
    // 客户：行业为 IT 时网站必填 / accounts: website required for IT
    await rule({ name: 'IT 写网站', entity: 'ACCOUNT', conditions: [{ field: 'industry', op: 'EQUALS', value: 'IT' }], requireFields: ['website'] });
    expect((await call(accounts.POST, { token: a.token, body: { name: '科技公司', industry: 'IT' } })).json.error.details).toEqual({ website: ['layout_required'] });
    // 联系人：主要联系人必须有邮箱 / contacts: primary contacts need an email
    await rule({ name: '主要联系人邮箱', entity: 'CONTACT', conditions: [{ field: 'isPrimary', op: 'EQUALS', value: 'true' }], requireFields: ['email'] });
    expect((await call(accountContacts.POST, { token: a.token, params: { id: acc.id }, body: { name: '张三', isPrimary: true } })).json.error.details).toEqual({ email: ['layout_required'] });
    const c = (await call(accountContacts.POST, { token: a.token, params: { id: acc.id }, body: { name: '李四' } })).json;
    expect((await call(contactItem.PATCH, { token: a.token, params: { id: c.id }, body: { isPrimary: true }, method: 'PATCH' })).status).toBe(400);
    expect((await call(contactItem.PATCH, { token: a.token, params: { id: c.id }, body: { isPrimary: true, email: 'ls@example.com' }, method: 'PATCH' })).status).toBe(200);
  });
});
