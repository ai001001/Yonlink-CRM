/**
 * 更多字段类型 第二轮：集成测试（复制记录取新的自动编号、多选与用户照常复制；布局规则不能以多选/用户为条件、不能要求
 * 自动编号，多选可被要求填写，货币可作数字条件；字段权限：只读的货币不能修改，隐藏或只读的自动编号仍生成且不阻止新建；
 * 公式引用货币与百分比，不能引用多选与用户；演示客户按顺序编号，新建的客户接续）。
 * More field types round 2: integration tests (clones get a new auto-number while multi-select and user values copy;
 * layout rules cannot use multi-selects or users as conditions nor require auto-numbers, multi-selects can be required,
 * currency works as a number condition; field security: read-only currency cannot change, hidden or read-only
 * auto-numbers are still generated and never block creates; formulas reference currency and percent but not
 * multi-selects or users; demo accounts are numbered in order and new ones continue).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as fields from '@/app/api/custom-fields/route';
import * as fieldPerms from '@/app/api/field-permissions/route';
import * as layoutRules from '@/app/api/layout-rules/route';
import * as leadItem from '@/app/api/leads/[id]/route';
import * as leads from '@/app/api/leads/route';
import { formulaFieldTypes, formulaValue } from '@/lib/formula';
import { prisma } from '@/server/db';
import { seedDemo } from '../../prisma/seed-demo';
import { DEMO_AUTO_NUMBER_FIELD, DEMO_ORG_NAME } from '../../prisma/demo-data';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const details = (r: { json: { error?: { details?: unknown } } }) => r.json.error?.details;
const newField = (body: object) => call(fields.POST, { token: a.token, body: { entity: 'LEAD', ...body } }).then((r) => r.json as { id: string; key: string });
const rule = (body: object) => call(layoutRules.POST, { token: a.token, body: { name: '规则', entity: 'LEAD', ...body } });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('more field types R2', () => {
  it('复制记录 / clones', async () => {
    const auto = await newField({ label: '编号', type: 'AUTO_NUMBER', autoPrefix: 'XS-' });
    const multi = await newField({ label: '行业', type: 'MULTI_PICKLIST', options: ['制造', '零售'] });
    const user = await newField({ label: '技术支持', type: 'USER' });
    const src = (await call(leads.POST, { token: a.token, body: { name: '原线索', custom: { [multi.key]: ['零售'], [user.key]: a.user.id } } })).json;
    expect(src.custom[auto.key]).toBe('XS-0001');
    // 复制表单原样带上自定义值（含编号）/ the clone form carries the custom values as they are (number included)
    const copy = await call(leads.POST, { token: a.token, body: { name: '原线索（副本）', clonedFrom: src.id, custom: src.custom } });
    expect(copy.status).toBe(201);
    expect(copy.json.custom).toEqual({ [auto.key]: 'XS-0002', [multi.key]: ['零售'], [user.key]: a.user.id });
  });

  it('布局规则 / layout rules', async () => {
    const auto = await newField({ label: '编号', type: 'AUTO_NUMBER' });
    const multi = await newField({ label: '行业', type: 'MULTI_PICKLIST', options: ['制造', '零售'] });
    const user = await newField({ label: '技术支持', type: 'USER' });
    const money = await newField({ label: '预算', type: 'CURRENCY' });

    expect(details(await rule({ conditions: [{ field: `custom.${multi.key}`, op: 'NOT_EMPTY' }], requireFields: ['company'] }))).toEqual({ 'conditions.0.field': ['invalid_field'] });
    expect(details(await rule({ conditions: [{ field: `custom.${user.key}`, op: 'NOT_EMPTY' }], requireFields: ['company'] }))).toEqual({ 'conditions.0.field': ['invalid_field'] });
    expect(details(await rule({ conditions: [{ field: `custom.${auto.key}`, op: 'NOT_EMPTY' }], requireFields: ['company'] }))).toEqual({ 'conditions.0.field': ['invalid_field'] });
    expect(details(await rule({ conditions: [{ field: 'company', op: 'NOT_EMPTY' }], requireFields: [`custom.${auto.key}`] }))).toEqual({ 'requireFields.0': ['invalid_field'] });

    // 有预算时行业必填；空数组不算填写 / with a budget the industry is required; an empty array is no value
    expect((await rule({ conditions: [{ field: `custom.${money.key}`, op: 'NOT_EMPTY' }], requireFields: [`custom.${multi.key}`, `custom.${user.key}`] })).status).toBe(201);
    const refused = await call(leads.POST, { token: a.token, body: { name: 'x', custom: { [money.key]: '100', [multi.key]: [] } } });
    expect(details(refused)).toEqual({ [`custom.${multi.key}`]: ['layout_required'], [`custom.${user.key}`]: ['layout_required'] });
    const ok = await call(leads.POST, { token: a.token, body: { name: 'y', custom: { [money.key]: '100', [multi.key]: ['制造'], [user.key]: a.user.id } } });
    expect(ok.status).toBe(201);
    expect((await call(leads.POST, { token: a.token, body: { name: 'z' } })).status).toBe(201);
  });

  it('字段权限 / field security', async () => {
    const auto = await newField({ label: '编号', type: 'AUTO_NUMBER' });
    const money = await newField({ label: '预算', type: 'CURRENCY' });
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'LEAD', role: 'SALES', rules: { [`custom.${auto.key}`]: 'HIDDEN', [`custom.${money.key}`]: 'READ_ONLY' } }, method: 'PUT' });

    // 隐藏的编号照常生成，响应中不显示；复制带回的编号不算写入 / hidden numbers are generated but not returned; numbers sent back are no writes
    const lead = await call(leads.POST, { token: rep.token, body: { name: '销售线索', custom: { [auto.key]: '9999' } } });
    expect(lead.status).toBe(201);
    expect(lead.json.custom).toEqual({});
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.json.id } })).custom).toEqual({ [auto.key]: '0001' });

    // 只读的货币不能修改 / read-only currency cannot change
    expect((await call(leadItem.PATCH, { token: rep.token, params: { id: lead.json.id }, body: { custom: { [money.key]: '5' } }, method: 'PATCH' })).status).toBe(403);
    await call(leadItem.PATCH, { token: a.token, params: { id: lead.json.id }, body: { custom: { [money.key]: '5' } }, method: 'PATCH' });
    // 提交原值不算修改（格式不同但规范化后相同）/ sending the same value is no change (same after normalization)
    expect((await call(leadItem.PATCH, { token: rep.token, params: { id: lead.json.id }, body: { company: '甲', custom: { [money.key]: '5.00' } }, method: 'PATCH' })).status).toBe(200);
  });

  it('公式引用 / formula references', async () => {
    const money = await newField({ label: '预算', type: 'CURRENCY' });
    const pct = await newField({ label: '折扣', type: 'PERCENT' });
    const multi = await newField({ label: '行业', type: 'MULTI_PICKLIST', options: ['制造'] });
    const user = await newField({ label: '技术支持', type: 'USER' });
    const f = await call(fields.POST, { token: a.token, body: { entity: 'LEAD', label: '折后', type: 'FORMULA', formulaExpression: `{${money.key}} * (100 - {${pct.key}}) / 100`, formulaResultType: 'NUMBER' } });
    expect(f.status).toBe(201);
    for (const k of [multi.key, user.key]) {
      const r = await call(fields.POST, { token: a.token, body: { entity: 'LEAD', label: `引用${k}`, type: 'FORMULA', formulaExpression: `{${k}}`, formulaResultType: 'TEXT' } });
      expect(r.status).toBe(400);
    }
    const defs = await prisma.customField.findMany({ where: { organizationId: a.org.id, entity: 'LEAD' }, select: { key: true, type: true } });
    const types = formulaFieldTypes('LEAD', defs);
    expect(formulaValue(f.json, { custom: { [money.key]: '1000.00', [pct.key]: '12.50' } }, types, { today: '2026-12-09' })).toBe('875.00');
  });

  it('演示数据：客户编号连续，新建接续 / demo: account numbers are contiguous and new ones continue', async () => {
    await seedDemo({ reset: true });
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const def = await prisma.customField.findFirstOrThrow({ where: { organizationId: org.id, label: DEMO_AUTO_NUMBER_FIELD.label } });
    const rows = await prisma.account.findMany({ where: { organizationId: org.id }, select: { custom: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    const numbers = rows.map((r) => (r.custom as Record<string, string>)[def.key]);
    expect(numbers).toEqual(rows.map((_, i) => `KH-${String(i + 1).padStart(4, '0')}`));
    expect(def.autoNext).toBe(BigInt(rows.length + 1));
    const admin = await prisma.user.findFirstOrThrow({ where: { organizationId: org.id, role: 'ADMIN' } });
    const created = await prisma.account.create({ data: { organizationId: org.id, name: '【演示】编号测试', ownerId: admin.id } });
    expect((created.custom as Record<string, string>)[def.key]).toBe(`KH-${String(rows.length + 1).padStart(4, '0')}`);
  });
});
