/**
 * 联系人整页 + 自定义模块报表 第二轮：集成测试（仪表盘使用模块报表、模块停用后组件不可用、停用字段后报表 400、
 * 删除模块连带删除报表、汇报层级扩大模块报表范围、字段权限不影响模块报表；联系人整页：字段权限去掉时间线与详情中的
 * 隐藏字段（商机金额为核心字段不可限制）、区域只读范围可看联系人时间线、工单联系人筛选的租户隔离）。
 * Contact full page + custom module reports round 2: integration tests.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as accountContacts from '@/app/api/accounts/[id]/contacts/route';
import * as contactItem from '@/app/api/contacts/[id]/route';
import * as contactDeals from '@/app/api/contacts/[id]/deals/route';
import * as fieldItem from '@/app/api/custom-module-fields/[id]/route';
import * as moduleFields from '@/app/api/custom-modules/[id]/fields/route';
import * as moduleItem from '@/app/api/custom-modules/[id]/route';
import * as modules from '@/app/api/custom-modules/route';
import * as records from '@/app/api/custom-records/route';
import * as runSaved from '@/app/api/custom-reports/[id]/run/route';
import * as reports from '@/app/api/custom-reports/route';
import * as preview from '@/app/api/custom-reports/run/route';
import * as dashData from '@/app/api/dashboards/[id]/data/route';
import * as dashboards from '@/app/api/dashboards/route';
import * as dealRoles from '@/app/api/deals/[id]/contact-roles/route';
import * as deals from '@/app/api/deals/route';
import * as fieldPerms from '@/app/api/field-permissions/route';
import * as territories from '@/app/api/territories/route';
import * as tickets from '@/app/api/tickets/route';
import * as timeline from '@/app/api/timeline/route';
import { hashToken } from '@/server/auth';
import { prisma } from '@/server/db';
import { randomBytes } from 'node:crypto';
import { DEMO_MODULE_REPORT, DEMO_ORG_NAME, DEMO_USERS } from '../../prisma/demo-data';
import { seedDemo } from '../../prisma/seed-demo';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
let sales: Awaited<ReturnType<typeof addUser>>;

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
  sales = await addUser(a.org.id, 'SALES', '销售');
});

/** 模块、金额字段与两条记录（管理员一条、销售一条）/ a module with an amount field and two records */
async function seedModule() {
  const m = (await call(modules.POST, { token: a.token, body: { name: '合同' } })).json;
  const amount = (await call(moduleFields.POST, { token: a.token, params: { id: m.id }, body: { label: '合同金额', type: 'NUMBER' } })).json;
  await call(records.POST, { token: a.token, body: { moduleId: m.id, name: '管理员的合同', ownerId: a.user.id, custom: { [amount.key]: '100' } } });
  await call(records.POST, { token: a.token, body: { moduleId: m.id, name: '销售的合同', ownerId: sales.user.id, custom: { [amount.key]: '40' } } });
  return { m, amount };
}

describe('custom module reports R2', () => {
  it('仪表盘、停用模块与字段、删除模块 / dashboards, inactive module and field, deleted module', async () => {
    const { m, amount } = await seedModule();
    const sum = (await call(reports.POST, { token: a.token, body: { name: '合同金额', shared: true, entity: 'CUSTOM', moduleId: m.id, groupBy: { field: 'ownerId' }, measures: [{ fn: 'SUM', field: `custom.${amount.key}` }] } })).json;
    const d = (await call(dashboards.POST, { token: a.token, body: { name: '合同', shared: true, components: [{ type: 'KPI', reportId: sum.id, metric: 'MEASURE_0' }, { type: 'REPORT', reportId: sum.id }] } })).json;
    const data = async (token = a.token) => (await call(dashData.GET, { token, params: { id: d.id } })).json.components;
    expect((await data())[0]).toMatchObject({ ok: true, value: 140, report: { definition: { entity: 'CUSTOM', moduleId: m.id } } });
    // 仪表盘按查看者范围 / dashboards run as the viewer
    expect((await data(sales.token))[0]).toMatchObject({ ok: true, value: 40 });
    // 停用字段：运行报表 400 / an inactive field: running fails with 400
    await call(fieldItem.PATCH, { token: a.token, params: { id: amount.id }, body: { isActive: false }, method: 'PATCH' });
    const run = await call(runSaved.GET, { token: a.token, params: { id: sum.id } });
    expect(run.status).toBe(400);
    expect(run.json.error.details).toEqual({ 'measures.0.field': ['invalid_field'] });
    expect((await data())[0]).toMatchObject({ ok: false, error: 'failed' });
    await call(fieldItem.PATCH, { token: a.token, params: { id: amount.id }, body: { isActive: true }, method: 'PATCH' });
    // 停用模块：组件不可用 / inactive module: components unavailable
    await call(moduleItem.PATCH, { token: a.token, params: { id: m.id }, body: { isActive: false }, method: 'PATCH' });
    expect(await data()).toEqual([expect.objectContaining({ ok: false, error: 'report_unavailable' }), expect.objectContaining({ ok: false, error: 'report_unavailable' })]);
    // 删除模块（先清空记录）连带删除报表 / deleting the module (after its records) deletes its reports
    await prisma.customRecord.deleteMany({ where: { moduleId: m.id } });
    expect((await call(moduleItem.DELETE, { token: a.token, params: { id: m.id }, method: 'DELETE' })).status).toBe(204);
    expect(await prisma.customReport.count({ where: { id: sum.id } })).toBe(0);
    expect(await data()).toEqual([expect.objectContaining({ error: 'report_unavailable' }), expect.objectContaining({ error: 'report_unavailable' })]);
  });

  it('汇报层级、字段权限不影响、租户隔离 / reporting line, field rules, tenant isolation', async () => {
    const { m, amount } = await seedModule();
    const body = { entity: 'CUSTOM', moduleId: m.id, groupBy: { field: 'ownerId' }, measures: [{ fn: 'SUM', field: `custom.${amount.key}` }] };
    expect((await call(preview.POST, { token: sales.token, body })).json.totals).toEqual({ count: 1, measures: [40] });
    // 汇报层级：上级能看到下属的记录（共享规则只适用于线索、客户、商机）/ the reporting line widens the scope (sharing rules cover leads, accounts and deals only)
    const junior = await addUser(a.org.id, 'SALES', '下属');
    await prisma.user.update({ where: { id: junior.user.id }, data: { reportsToId: sales.user.id } });
    await call(records.POST, { token: a.token, body: { moduleId: m.id, name: '下属的合同', ownerId: junior.user.id, custom: { [amount.key]: '5' } } });
    expect((await call(preview.POST, { token: sales.token, body })).json.totals).toEqual({ count: 2, measures: [45] });
    expect((await call(preview.POST, { token: junior.token, body })).json.totals).toEqual({ count: 1, measures: [5] });
    // 字段权限不涉及自定义模块 / field rules do not apply to custom modules
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'DEAL', role: 'SALES', rules: { amount: 'HIDDEN' } }, method: 'PUT' });
    expect((await call(preview.POST, { token: sales.token, body })).status).toBe(200);
    // 其他组织的模块记录不会进入结果 / other organizations' records never enter the result
    const b = await createTenant('B');
    const mb = (await call(modules.POST, { token: b.token, body: { name: '合同' } })).json;
    await call(records.POST, { token: b.token, body: { moduleId: mb.id, name: 'B 的合同' } });
    expect((await call(preview.POST, { token: a.token, body: { entity: 'CUSTOM', moduleId: m.id, columns: ['name'] } })).json.total).toBe(3);
    expect((await call(reports.POST, { token: a.token, body: { name: '越权', entity: 'CUSTOM', moduleId: mb.id, columns: ['name'] } })).status).toBe(404);
  });
});

describe('demo custom module report R2', () => {
  it('演示模块报表与直接统计一致，按查看者范围 / the demo module report matches a direct sum per viewer', async () => {
    await seedDemo();
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const r = await prisma.customReport.findFirstOrThrow({ where: { organizationId: org.id, name: DEMO_MODULE_REPORT.name }, include: { module: true } });
    expect(r).toMatchObject({ entity: 'CUSTOM', shared: true, module: { name: DEMO_MODULE_REPORT.module } });
    const fields = await prisma.customModuleField.findMany({ where: { moduleId: r.moduleId! } });
    const key = (label: string) => fields.find((f) => f.label === label)!.key;
    const recs = await prisma.customRecord.findMany({ where: { moduleId: r.moduleId! } });
    const users = await prisma.user.findMany({ where: { organizationId: org.id } });
    const tokenOf = async (k: (typeof DEMO_USERS)[number]['key']) => {
      const u = users.find((x) => x.email === DEMO_USERS.find((d) => d.key === k)!.email)!;
      const token = randomBytes(32).toString('base64url');
      await prisma.session.create({ data: { userId: u.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 3600_000) } });
      return { token, id: u.id };
    };
    // 期望值由记录直接计算 / expectations computed from the records
    const expected = (ownerIds: string[] | null) => {
      const sums = new Map<string, number>();
      for (const x of recs.filter((x) => !ownerIds || ownerIds.includes(x.ownerId!))) {
        const v = x.values as Record<string, string>;
        sums.set(v[key(DEMO_MODULE_REPORT.groupBy)]!, (sums.get(v[key(DEMO_MODULE_REPORT.groupBy)]!) ?? 0) + Number(v[key(DEMO_MODULE_REPORT.sum)]));
      }
      return Object.fromEntries(sums);
    };
    const actual = async (token: string) => Object.fromEntries((await call(runSaved.GET, { token, params: { id: r.id } })).json.groups.map((g: { key: string; measures: number[] }) => [g.key, g.measures[0]]));
    const viewer = await tokenOf('viewer');
    expect(await actual(viewer.token)).toEqual(expected(null));
    const sales1 = await tokenOf('sales1');
    expect(await actual(sales1.token)).toEqual(expected([sales1.id]));
    expect(Object.keys(expected([sales1.id])).length).toBeGreaterThan(0);
  });
});

describe('contact full page R2', () => {
  it('字段权限、区域只读范围、租户隔离 / field rules, territory scope, tenant isolation', async () => {
    const owner = await addUser(a.org.id, 'SALES', '负责人');
    const ter = (await call(territories.POST, { token: a.token, body: { name: '华东', memberIds: [sales.user.id] } })).json;
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '区域客户', ownerId: owner.user.id, territoryId: ter.id } })).json;
    const c = (await call(accountContacts.POST, { token: a.token, params: { id: acc.id }, body: { name: '张三', phone: '13800000000' } })).json;
    await call(contactItem.PATCH, { token: a.token, params: { id: c.id }, body: { phone: '13900000000', title: '经理' }, method: 'PATCH' });
    const deal = (await call(deals.POST, { token: a.token, body: { name: '区域商机', accountId: acc.id, amount: '900', ownerId: owner.user.id } })).json;
    await call(dealRoles.POST, { token: a.token, params: { id: deal.id }, body: { contactId: c.id, role: 'DECISION_MAKER' } });
    // 区域成员可看联系人时间线与参与的商机 / territory members read the timeline and deals
    const tl = await call(timeline.GET, { token: sales.token, query: { entity: 'contact', id: c.id } });
    expect(tl.status).toBe(200);
    expect(tl.json.items[0].entry.changes.fields).toMatchObject({ phone: ['138******00', '139******00'] });
    expect(tl.json.items[0].entry.ip).toBeNull();
    expect((await call(contactDeals.GET, { token: sales.token, params: { id: c.id } })).json.items[0].deal).toMatchObject({ name: '区域商机', amount: '900' });
    // 字段权限：电话对销售隐藏；商机金额是核心字段，不能限制 / phone hidden from sales; deal amount is a core field and cannot be restricted
    expect((await call(fieldPerms.PUT, { token: a.token, body: { entity: 'CONTACT', role: 'SALES', rules: { phone: 'HIDDEN' } }, method: 'PUT' })).status).toBe(200);
    expect((await call(fieldPerms.PUT, { token: a.token, body: { entity: 'DEAL', role: 'SALES', rules: { amount: 'HIDDEN' } }, method: 'PUT' })).status).toBe(400);
    const masked = (await call(timeline.GET, { token: sales.token, query: { entity: 'contact', id: c.id } })).json.items[0].entry.changes.fields;
    expect(masked.phone).toBeUndefined();
    expect(masked.title).toEqual([null, '经理']);
    const dealRow = (await call(contactDeals.GET, { token: sales.token, params: { id: c.id } })).json.items[0].deal;
    expect(dealRow).toMatchObject({ name: '区域商机', amount: '900' });
    // 联系人详情中电话已隐藏，管理员不受影响 / the phone is hidden in the contact detail; admins are unaffected
    expect((await call(contactItem.GET, { token: sales.token, params: { id: c.id } })).json.phone).toBeUndefined();
    expect((await call(contactItem.GET, { token: a.token, params: { id: c.id } })).json.phone).toBe('13900000000');
    // 租户隔离：其他组织按联系人 ID 查工单为空 / tenant isolation of the ticket contact filter
    await call(tickets.POST, { token: a.token, body: { subject: 'A 的工单', accountId: acc.id, contactId: c.id } });
    const b = await createTenant('B');
    expect((await call(tickets.GET, { token: b.token, query: { contactId: c.id } })).json.items).toEqual([]);
    expect((await call(tickets.GET, { token: a.token, query: { contactId: c.id } })).json.items).toHaveLength(1);
  });
});
