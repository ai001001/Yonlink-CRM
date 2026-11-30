/**
 * 联系人整页 + 自定义模块报表 第一轮：功能测试（模块报表：字段目录、定义校验、明细列/筛选/排序/分页、汇总分组与指标、
 * 按查看者可见范围、保存与模块不可改、停用模块 404、导出、审计；联系人整页：时间线（修改记录）、参与的商机、
 * 按联系人查工单、不可见 404）。
 * Contact full page + custom module reports round 1: functional tests.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as accountContacts from '@/app/api/accounts/[id]/contacts/route';
import * as contactItem from '@/app/api/contacts/[id]/route';
import * as contactDeals from '@/app/api/contacts/[id]/deals/route';
import * as exportRoute from '@/app/api/custom-reports/[id]/export/route';
import * as reportItem from '@/app/api/custom-reports/[id]/route';
import * as runSaved from '@/app/api/custom-reports/[id]/run/route';
import * as fieldsRoute from '@/app/api/custom-reports/fields/route';
import * as reports from '@/app/api/custom-reports/route';
import * as preview from '@/app/api/custom-reports/run/route';
import * as moduleFields from '@/app/api/custom-modules/[id]/fields/route';
import * as moduleItem from '@/app/api/custom-modules/[id]/route';
import * as modules from '@/app/api/custom-modules/route';
import * as records from '@/app/api/custom-records/route';
import * as dealRoles from '@/app/api/deals/[id]/contact-roles/route';
import * as deals from '@/app/api/deals/route';
import * as tickets from '@/app/api/tickets/route';
import * as timeline from '@/app/api/timeline/route';
import { parseCsv } from '@/server/csv';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
let sales: Awaited<ReturnType<typeof addUser>>;

const run = (body: object, token = a.token, query: Record<string, string> = {}) => call(preview.POST, { token, body, query });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
  sales = await addUser(a.org.id, 'SALES', '销售');
});

/** 准备模块：金额（数字）、类型（下拉）、签订日期、已归档（复选）与四条记录 / a module with four fields and four records */
async function seedModule() {
  const m = (await call(modules.POST, { token: a.token, body: { name: '合同' } })).json;
  const f = async (body: object) => (await call(moduleFields.POST, { token: a.token, params: { id: m.id }, body })).json;
  const amount = await f({ label: '合同金额', type: 'NUMBER' });
  const kind = await f({ label: '合同类型', type: 'PICKLIST', options: ['年度', '单次'] });
  const signed = await f({ label: '签订日期', type: 'DATE' });
  const archived = await f({ label: '已归档', type: 'CHECKBOX' });
  const note = await f({ label: '备注', type: 'TEXT' });
  const acc = (await call(accounts.POST, { token: a.token, body: { name: '甲客户', ownerId: sales.user.id } })).json;
  const rec = async (name: string, ownerId: string, custom: object, accountId?: string) => (await call(records.POST, { token: a.token, body: { moduleId: m.id, name, ownerId, accountId, custom } })).json;
  await rec('合同一', sales.user.id, { [amount.key]: '100', [kind.key]: '年度', [signed.key]: '2026-01-15', [archived.key]: true, [note.key]: '加急' }, acc.id);
  await rec('合同二', sales.user.id, { [amount.key]: '300', [kind.key]: '年度', [signed.key]: '2026-02-10' });
  await rec('合同三', a.user.id, { [amount.key]: '50', [kind.key]: '单次', [signed.key]: '2026-02-20', [archived.key]: false });
  await rec('合同四', a.user.id, {});
  return { m, amount, kind, signed, archived, note, acc };
}

describe('custom module reports R1', () => {
  it('字段目录与定义校验 / catalogue and validation', async () => {
    const { m, amount, kind, signed, archived, note } = await seedModule();
    const cat = (await call(fieldsRoute.GET, { token: sales.token })).json;
    expect(Object.keys(cat.fields)).toEqual(['LEAD', 'ACCOUNT', 'DEAL', 'ACTIVITY']);
    expect(cat.modules).toEqual([{ id: m.id, name: '合同', fields: expect.any(Object) }]);
    const fs = cat.modules[0].fields;
    expect(Object.keys(fs)).toEqual(['name', 'ownerId', 'accountId', 'createdAt', 'updatedAt', `custom.${amount.key}`, `custom.${kind.key}`, `custom.${signed.key}`, `custom.${archived.key}`, `custom.${note.key}`]);
    expect(fs[`custom.${amount.key}`]).toEqual({ type: 'number', label: 'customReports.customField', text: '合同金额' });
    expect(fs[`custom.${kind.key}`]).toMatchObject({ type: 'enum', values: ['年度', '单次'], text: '合同类型' });
    expect(fs[`custom.${archived.key}`].type).toBe('boolean');
    const bad: object[] = [
      { entity: 'CUSTOM', columns: ['name'] },
      { entity: 'CUSTOM', moduleId: m.id, columns: ['nope'] },
      { entity: 'CUSTOM', moduleId: m.id, columns: ['custom.cf_missing'] },
      { entity: 'CUSTOM', moduleId: m.id, groupBy: { field: 'name' } },
      { entity: 'CUSTOM', moduleId: m.id, columns: ['name'], filters: [{ field: `custom.${kind.key}`, op: 'EQUALS', value: '没有' }] },
      { entity: 'CUSTOM', moduleId: m.id, columns: ['name'], filters: [{ field: `custom.${amount.key}`, op: 'GTE', value: 'abc' }] },
      { entity: 'CUSTOM', moduleId: m.id, groupBy: { field: `custom.${kind.key}` }, measures: [{ fn: 'SUM', field: `custom.${note.key}` }] },
      { entity: 'DEAL', moduleId: m.id, columns: ['name'] },
    ];
    for (const body of bad) {
      const r = await run(body);
      expect(r.status, JSON.stringify(body)).toBe(400);
    }
    // 不存在或其他组织的模块 404 / unknown module 404
    expect((await run({ entity: 'CUSTOM', moduleId: '00000000-0000-4000-8000-000000000000', columns: ['name'] })).status).toBe(404);
    const b = await createTenant('B');
    expect((await run({ entity: 'CUSTOM', moduleId: m.id, columns: ['name'] }, b.token)).status).toBe(404);
  });

  it('明细：列、筛选、排序、分页 / details', async () => {
    const { m, amount, kind, signed, archived, acc } = await seedModule();
    const base = { entity: 'CUSTOM', moduleId: m.id };
    const r = (await run({ ...base, columns: ['name', 'ownerId', 'accountId', `custom.${amount.key}`, `custom.${signed.key}`, `custom.${archived.key}`], sort: { field: `custom.${amount.key}`, dir: 'desc' } })).json;
    expect(r.kind).toBe('detail');
    expect(r.total).toBe(4);
    expect(r.rows.map((x: { values: { name: string } }) => x.values.name)).toEqual(['合同二', '合同一', '合同三', '合同四']);
    expect(r.rows[1].values).toMatchObject({ ownerId: { id: sales.user.id }, accountId: { id: acc.id, name: '甲客户' }, [`custom.${amount.key}`]: 100, [`custom.${signed.key}`]: '2026-01-15T00:00:00.000Z', [`custom.${archived.key}`]: true });
    expect(r.rows[3].values[`custom.${amount.key}`]).toBeNull();
    const names = async (filters: object[], sort?: object) => (await run({ ...base, columns: ['name'], filters, sort: sort ?? { field: 'name', dir: 'asc' } })).json.rows.map((x: { values: { name: string } }) => x.values.name);
    expect(await names([{ field: `custom.${kind.key}`, op: 'EQUALS', value: '年度' }])).toEqual(['合同一', '合同二']);
    expect(await names([{ field: `custom.${kind.key}`, op: 'NOT_EQUALS', value: '年度' }])).toEqual(['合同三', '合同四']);
    expect(await names([{ field: `custom.${amount.key}`, op: 'GTE', value: '100' }])).toEqual(['合同一', '合同二']);
    expect(await names([{ field: `custom.${amount.key}`, op: 'LTE', value: '100' }])).toEqual(['合同一', '合同三']);
    expect(await names([{ field: `custom.${signed.key}`, op: 'EMPTY' }])).toEqual(['合同四']);
    expect(await names([{ field: `custom.${signed.key}`, op: 'NOT_EMPTY' }])).toEqual(['合同一', '合同三', '合同二']);
    expect((await run({ ...base, columns: ['name'], filters: [{ field: `custom.${amount.key}`, op: 'EMPTY' }] })).status).toBe(400);
    expect(await names([{ field: `custom.${signed.key}`, op: 'GTE', value: '2026-02-01' }, { field: `custom.${signed.key}`, op: 'LTE', value: '2026-02-10' }])).toEqual(['合同二']);
    expect(await names([{ field: `custom.${archived.key}`, op: 'TRUE' }])).toEqual(['合同一']);
    // 未填写的复选框视为未勾选 / unset checkboxes count as unchecked
    expect(await names([{ field: `custom.${archived.key}`, op: 'FALSE' }])).toEqual(['合同三', '合同二', '合同四']);
    expect(await names([{ field: 'name', op: 'CONTAINS', value: '二' }])).toEqual(['合同二']);
    expect(await names([{ field: 'ownerId', op: 'EQUALS', value: 'ME' }])).toEqual(['合同三', '合同四']);
    expect(await names([{ field: 'accountId', op: 'EQUALS', value: acc.id }])).toEqual(['合同一']);
    expect(await names([{ field: 'createdAt', op: 'LAST_DAYS', value: '1' }])).toHaveLength(4);
    // 空值排在最后（两个方向）/ empty values last in both directions
    expect(await names([], { field: `custom.${signed.key}`, dir: 'asc' })).toEqual(['合同一', '合同二', '合同三', '合同四']);
    // 名称按数据库相同的排序规则（汉字按码位）/ names follow the database collation (Han by code point)
    // 分页 / paging
    const p2 = (await run({ ...base, columns: ['name'], sort: { field: 'name', dir: 'asc' } }, a.token, { page: '2', pageSize: '3' })).json;
    expect(p2).toMatchObject({ total: 4, page: 2, pageSize: 3 });
    expect(p2.rows.map((x: { values: { name: string } }) => x.values.name)).toEqual(['合同四']);
  });

  it('汇总：分组、指标、按可见范围 / summaries and visibility', async () => {
    const { m, amount, kind, signed } = await seedModule();
    const s = (await run({ entity: 'CUSTOM', moduleId: m.id, groupBy: { field: `custom.${kind.key}` }, measures: [{ fn: 'SUM', field: `custom.${amount.key}` }, { fn: 'AVG', field: `custom.${amount.key}` }], chart: 'BAR' })).json;
    expect(s.kind).toBe('summary');
    expect(s.groups).toEqual([
      { key: '年度', count: 2, measures: [400, 200] },
      { key: '单次', count: 1, measures: [50, 50] },
      { key: null, count: 1, measures: [null, null] },
    ]);
    expect(s.totals).toEqual({ count: 4, measures: [450, 150] });
    const byMonth = (await run({ entity: 'CUSTOM', moduleId: m.id, groupBy: { field: `custom.${signed.key}`, unit: 'month' }, measures: [{ fn: 'MAX', field: `custom.${amount.key}` }] })).json;
    expect(byMonth.groups.map((g: { key: string | null; count: number }) => [g.key, g.count])).toEqual([['2026-01', 1], ['2026-02', 2], [null, 1]]);
    const byOwner = (await run({ entity: 'CUSTOM', moduleId: m.id, groupBy: { field: 'ownerId' } })).json;
    expect(byOwner.groups.map((g: { name: string; count: number }) => [g.name, g.count]).sort()).toEqual([[a.user.name, 2], [sales.user.name, 2]].sort());
    // 销售代表只统计自己负责的记录 / a sales rep counts only own records
    const mine = (await run({ entity: 'CUSTOM', moduleId: m.id, groupBy: { field: `custom.${kind.key}` }, measures: [{ fn: 'SUM', field: `custom.${amount.key}` }] }, sales.token)).json;
    expect(mine.totals).toEqual({ count: 2, measures: [400] });
  });

  it('保存、模块不可改、停用模块、导出、审计 / save, immutable module, inactive module, export, audit', async () => {
    const { m, amount, kind } = await seedModule();
    const other = (await call(modules.POST, { token: a.token, body: { name: '设备' } })).json;
    const def = { entity: 'CUSTOM', moduleId: m.id, columns: ['name', `custom.${amount.key}`], filters: [], groupBy: null, measures: [], chart: 'NONE', sort: { field: 'name', dir: 'asc' } };
    const saved = await call(reports.POST, { token: a.token, body: { name: '合同明细', ...def } });
    expect(saved.status).toBe(201);
    expect(saved.json).toMatchObject({ entity: 'CUSTOM', moduleId: m.id, module: { id: m.id, name: '合同' } });
    const log = await prisma.auditLog.findFirst({ where: { organizationId: a.org.id, action: 'customreport.create' } });
    expect(log!.changes).toMatchObject({ after: { entity: 'CUSTOM', moduleId: m.id } });
    expect((await call(runSaved.GET, { token: a.token, params: { id: saved.json.id } })).json.total).toBe(4);
    // 模块不可改；不能改为内置对象 / the module is fixed
    const put = (body: object) => call(reportItem.PUT, { token: a.token, params: { id: saved.json.id }, body: { name: '合同明细', shared: false, ...def, ...body }, method: 'PUT' });
    expect((await put({ moduleId: other.id, columns: ['name'], sort: null })).json.error.details).toEqual({ entity: ['immutable'] });
    expect((await put({ entity: 'DEAL', moduleId: null, columns: ['name'], sort: null })).json.error.details).toEqual({ entity: ['immutable'] });
    expect((await put({ columns: ['name', `custom.${kind.key}`] })).status).toBe(200);
    // 导出 / export
    const get = (format: string) => exportRoute.GET(new Request(`http://localhost/api/custom-reports/${saved.json.id}/export?format=${format}`, { headers: { authorization: `Bearer ${a.token}` } }), { params: Promise.resolve({ id: saved.json.id }) });
    const csv = await get('csv');
    expect(csv.status).toBe(200);
    const rows = parseCsv((await csv.text()).replace(/^\uFEFF/, ''));
    expect(rows[0]).toEqual(['名称', '合同类型']);
    expect(rows.slice(1).map((r) => r[1])).toEqual(['年度', '单次', '年度', '']);
    const xlsx = await get('xlsx');
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers.get('content-type')).toContain('spreadsheetml');
    // 停用模块：运行 404，目录中不再出现 / inactive module: running is 404 and it leaves the catalogue
    await call(moduleItem.PATCH, { token: a.token, params: { id: m.id }, body: { isActive: false }, method: 'PATCH' });
    expect((await call(runSaved.GET, { token: a.token, params: { id: saved.json.id } })).status).toBe(404);
    expect((await call(fieldsRoute.GET, { token: a.token })).json.modules.map((x: { name: string }) => x.name)).toEqual(['设备']);
    // 内置对象不能带模块；数据库约束兜底 / built-in entities cannot carry a module; the database enforces it too
    await expect(prisma.$executeRaw`UPDATE custom_reports SET module_id = NULL WHERE id = ${saved.json.id}::uuid`).rejects.toThrow();
  });
});

describe('contact full page R1', () => {
  it('时间线、参与的商机、工单 / timeline, deals, tickets', async () => {
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '甲客户', ownerId: sales.user.id } })).json;
    const c = (await call(accountContacts.POST, { token: a.token, params: { id: acc.id }, body: { name: '张三', title: '经理' } })).json;
    await call(contactItem.PATCH, { token: a.token, params: { id: c.id }, body: { title: '总监' }, method: 'PATCH' });
    const tl = (await call(timeline.GET, { token: a.token, query: { entity: 'contact', id: c.id } })).json;
    expect(tl.items.map((x: { kind: string; entry: { action: string } }) => [x.kind, x.entry.action])).toEqual([['audit', 'contact.update'], ['audit', 'contact.create']]);
    expect(tl.hasMore).toBe(false);
    // 参与的商机：只返回可见商机 / deals: only visible ones
    const d1 = (await call(deals.POST, { token: a.token, body: { name: '销售的商机', accountId: acc.id, amount: '1000', ownerId: sales.user.id } })).json;
    const d2 = (await call(deals.POST, { token: a.token, body: { name: '管理员的商机', accountId: acc.id, amount: '2000', ownerId: a.user.id } })).json;
    await call(dealRoles.POST, { token: a.token, params: { id: d1.id }, body: { contactId: c.id, role: 'DECISION_MAKER', isPrimary: true } });
    await call(dealRoles.POST, { token: a.token, params: { id: d2.id }, body: { contactId: c.id, role: 'EVALUATOR' } });
    const all = (await call(contactDeals.GET, { token: a.token, params: { id: c.id } })).json.items;
    expect(all.map((x: { deal: { name: string }; role: string }) => [x.deal.name, x.role]).sort()).toEqual([['管理员的商机', 'EVALUATOR'], ['销售的商机', 'DECISION_MAKER']]);
    const own = (await call(contactDeals.GET, { token: sales.token, params: { id: c.id } })).json.items;
    expect(own).toEqual([expect.objectContaining({ isPrimary: true, deal: expect.objectContaining({ name: '销售的商机', amount: '1000' }) })]);
    // 按联系人查工单 / tickets by contact
    const other = (await call(accountContacts.POST, { token: a.token, params: { id: acc.id }, body: { name: '李四' } })).json;
    await call(tickets.POST, { token: a.token, body: { subject: '张三的工单', accountId: acc.id, contactId: c.id } });
    await call(tickets.POST, { token: a.token, body: { subject: '李四的工单', accountId: acc.id, contactId: other.id } });
    const list = (await call(tickets.GET, { token: a.token, query: { contactId: c.id } })).json.items;
    expect(list.map((x: { subject: string }) => x.subject)).toEqual(['张三的工单']);
    expect((await call(tickets.GET, { token: a.token, query: { contactId: 'bad' } })).status).toBe(400);
  });

  it('不可见的联系人 404 / invisible contacts are 404', async () => {
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '管理员的客户', ownerId: a.user.id } })).json;
    const c = (await call(accountContacts.POST, { token: a.token, params: { id: acc.id }, body: { name: '王五' } })).json;
    expect((await call(timeline.GET, { token: sales.token, query: { entity: 'contact', id: c.id } })).status).toBe(404);
    expect((await call(contactDeals.GET, { token: sales.token, params: { id: c.id } })).status).toBe(404);
    const b = await createTenant('B');
    expect((await call(timeline.GET, { token: b.token, query: { entity: 'contact', id: c.id } })).status).toBe(404);
    expect((await call(contactDeals.GET, { token: b.token, params: { id: c.id } })).status).toBe(404);
    expect((await call(timeline.GET, { token: a.token, query: { entity: 'customer', id: c.id } })).status).toBe(400);
  });
});
