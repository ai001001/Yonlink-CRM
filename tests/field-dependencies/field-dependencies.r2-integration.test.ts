/**
 * 字段依赖 第二轮：集成测试（组织自定义的行业选项可作父值；系统写入不检查（导入）；与布局规则同时生效；父或子字段
 * 停用后依赖不生效；删除子字段的选项后不能再选；租户隔离）。
 * Field dependencies round 2: integration tests.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accountImport from '@/app/api/accounts/import/route';
import * as accounts from '@/app/api/accounts/route';
import * as customFieldItem from '@/app/api/custom-fields/[id]/route';
import * as customFields from '@/app/api/custom-fields/route';
import * as deps from '@/app/api/field-dependencies/route';
import * as layoutRules from '@/app/api/layout-rules/route';
import * as picklistItem from '@/app/api/picklists/[field]/route';
import * as picklists from '@/app/api/picklists/route';
import { prisma } from '@/server/db';
import { call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

const field = async (label: string, options: string[]) => (await call(customFields.POST, { token: a.token, body: { entity: 'ACCOUNT', label, type: 'PICKLIST', options } })).json as { id: string; key: string };
const account = (body: object, token = a.token) => call(accounts.POST, { token, body: { name: '客户', ...body } });

describe('field dependencies R2', () => {
  it('自定义行业选项作父值、导入不检查、与布局规则同时生效 / custom industry options, imports, layout rules', async () => {
    // 新增自定义行业“新能源” / add a custom industry option
    const current = (await call(picklists.GET, { token: a.token })).json.fields.INDUSTRY as { value: string; label: string | null; isActive: boolean; probability: number | null }[];
    const put = await call(picklistItem.PUT, { token: a.token, params: { field: 'INDUSTRY' }, body: { values: [...current.map((o) => ({ value: o.value, label: o.label, isActive: o.isActive, probability: o.probability })), { label: '新能源', isActive: true }] }, method: 'PUT' });
    expect(put.status).toBe(200);
    const ev = (put.json.items as { value: string; label: string | null }[]).find((o) => o.label === '新能源')!.value;
    const sub = await field('细分行业', ['电池', '光伏', '机床']);
    const d = await call(deps.POST, { token: a.token, body: { entity: 'ACCOUNT', parentField: 'industry', childField: `custom.${sub.key}`, mapping: { [ev]: ['电池', '光伏'] } } });
    expect(d.status, JSON.stringify(d.json)).toBe(201);
    expect((await account({ industry: ev, custom: { [sub.key]: '机床' } })).status).toBe(400);
    expect((await account({ industry: ev, custom: { [sub.key]: '电池' } })).status).toBe(201);
    // 导入不检查 / imports are not checked
    const imp = await call(accountImport.POST, { token: a.token, body: { csv: `客户名称,细分行业\n导入客户,机床\n`, dryRun: false } });
    expect(imp.json).toMatchObject({ created: 1 });
    // 与布局规则同时生效：新能源时细分行业必填，且须在可选项内 / together with a layout rule: required and restricted
    await call(layoutRules.POST, { token: a.token, body: { name: '新能源写细分', entity: 'ACCOUNT', conditions: [{ field: 'industry', op: 'EQUALS', value: ev }], requireFields: [`custom.${sub.key}`] } });
    expect((await account({ industry: ev })).json.error.details).toEqual({ [`custom.${sub.key}`]: ['layout_required'] });
    expect((await account({ industry: ev, custom: { [sub.key]: '机床' } })).json.error.details).toEqual({ [`custom.${sub.key}`]: ['dependency_invalid'] });
    expect((await account({ industry: ev, custom: { [sub.key]: '光伏' } })).status).toBe(201);
  });

  it('字段停用、删除选项、租户隔离 / inactive fields, removed options, isolation', async () => {
    const tier = await field('客户等级', ['A', 'B']);
    const svc = await field('服务包', ['金牌', '银牌', '铜牌']);
    await call(deps.POST, { token: a.token, body: { entity: 'ACCOUNT', parentField: `custom.${tier.key}`, childField: `custom.${svc.key}`, mapping: { A: ['金牌'], B: ['银牌', '铜牌'] } } });
    expect((await account({ custom: { [tier.key]: 'A', [svc.key]: '铜牌' } })).status).toBe(400);
    // 父字段停用：依赖不生效 / an inactive parent: not applied
    await call(customFieldItem.PATCH, { token: a.token, params: { id: tier.id }, body: { isActive: false }, method: 'PATCH' });
    expect((await account({ custom: { [svc.key]: '铜牌' } })).status).toBe(201);
    await call(customFieldItem.PATCH, { token: a.token, params: { id: tier.id }, body: { isActive: true }, method: 'PATCH' });
    // 删除子字段选项“铜牌”：不能再选（自定义字段校验）/ removing the child option: it can no longer be chosen
    await call(customFieldItem.PATCH, { token: a.token, params: { id: svc.id }, body: { options: ['金牌', '银牌'] }, method: 'PATCH' });
    expect((await account({ custom: { [tier.key]: 'B', [svc.key]: '铜牌' } })).status).toBe(400);
    expect((await account({ custom: { [tier.key]: 'B', [svc.key]: '银牌' } })).status).toBe(201);
    // 其他组织不受影响 / other organizations are unaffected
    const b = await createTenant('B');
    expect((await call(deps.GET, { token: b.token, query: { entity: 'ACCOUNT' } })).json.items).toEqual([]);
    expect(await prisma.fieldDependency.count({ where: { organizationId: a.org.id } })).toBe(1);
  });
});
