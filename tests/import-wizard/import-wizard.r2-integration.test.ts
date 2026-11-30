/**
 * 导入向导 第二轮：集成测试（更新时字段权限仍然生效；共享规则的读写共享允许更新；客户按名称更新、联系人列在更新时不使用；
 * 撤销后可从回收站恢复；并发撤销只有一次成功；跨组织隔离；Excel 超过行数上限；Excel 中的勾选与数字）。
 * Import wizard round 2: integration tests.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accountImport from '@/app/api/accounts/import/route';
import * as accounts from '@/app/api/accounts/route';
import * as customFields from '@/app/api/custom-fields/route';
import * as fieldPerms from '@/app/api/field-permissions/route';
import * as undo from '@/app/api/imports/[id]/undo/route';
import * as imports from '@/app/api/imports/route';
import * as leadImport from '@/app/api/leads/import/route';
import * as leads from '@/app/api/leads/route';
import * as restore from '@/app/api/recycle-bin/[id]/restore/route';
import * as sharing from '@/app/api/sharing-rules/route';
import { prisma } from '@/server/db';
import { toXlsx } from '@/server/xlsx';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const importLeads = (body: object, token = a.token) => call(leadImport.POST, { token, body: { dryRun: false, ...body } });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('import wizard R2 permissions', () => {
  it('字段权限与共享规则 / field permissions and sharing rules', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const owner = await addUser(a.org.id, 'SALES', 'owner');
    await call(leads.POST, { token: a.token, body: { name: '别人的', email: 's1@example.com', phone: '111', ownerId: owner.user.id } });
    await call(leads.POST, { token: a.token, body: { name: '自己的', email: 's2@example.com', ownerId: rep.user.id } });
    // 电话只读：更新时文件中有电话的行报错 / phone read-only: rows with a phone fail on update
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'LEAD', role: 'SALES', rules: { phone: 'READ_ONLY' } }, method: 'PUT' });
    const csv = '姓名,邮箱,电话\n改名,s2@example.com,999';
    expect((await importLeads({ csv, duplicates: 'update', dryRun: true }, rep.token)).json.errors).toEqual([{ row: 2, field: 'phone', reason: 'not_editable' }]);
    expect((await importLeads({ csv: '姓名,邮箱\n改名,s2@example.com', duplicates: 'update' }, rep.token)).json).toMatchObject({ updated: 1 });
    // 读写共享后可以更新他人的记录 / read/write sharing allows updating others' records
    const other = '姓名,邮箱\n共享改名,s1@example.com';
    expect((await importLeads({ csv: other, duplicates: 'update', dryRun: true }, rep.token)).json.errors).toEqual([{ row: 2, field: 'email', reason: 'record_not_editable' }]);
    await call(sharing.POST, { token: a.token, body: { name: '共享', entity: 'LEAD', sourceUserId: owner.user.id, targetUserId: rep.user.id, access: 'READ_WRITE' } });
    expect((await importLeads({ csv: other, duplicates: 'update' }, rep.token)).json).toMatchObject({ updated: 1, errors: [] });
    expect((await prisma.lead.findFirstOrThrow({ where: { email: 's1@example.com' } })).name).toBe('共享改名');
  });
});

describe('import wizard R2 accounts, recycle bin and concurrency', () => {
  it('客户更新、恢复、并发撤销 / account updates, restore, concurrent undo', async () => {
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '甲公司', website: 'https://old.example' } })).json;
    // 按名称（不区分大小写与空白）更新；联系人列在更新时不使用 / matched by name; contact columns are not used for updates
    const r = (await call(accountImport.POST, { token: a.token, body: { csv: '客户名称,网站,联系人姓名\n 甲公司 ,https://new.example,新联系人\n乙公司,,乙联系人', duplicates: 'update', dryRun: false } })).json;
    expect(r).toMatchObject({ created: 1, updated: 1 });
    expect(await prisma.account.findUniqueOrThrow({ where: { id: acc.id } })).toMatchObject({ name: '甲公司', website: 'https://new.example' });
    expect(await prisma.contact.count({ where: { accountId: acc.id } })).toBe(0);
    expect(await prisma.contact.count({ where: { account: { name: '乙公司' } } })).toBe(1);
    // 撤销只删除新建的乙公司（连同联系人），更新的甲公司保留；可从回收站恢复 / undo removes only the created account; it can be restored
    expect((await call(undo.POST, { token: a.token, params: { id: r.batchId } })).json).toEqual({ removed: 1, skipped: {} });
    expect(await prisma.account.findFirst({ where: { name: '乙公司' } })).toBeNull();
    expect((await prisma.account.findUniqueOrThrow({ where: { id: acc.id } })).website).toBe('https://new.example');
    const item = await prisma.recycleBinItem.findFirstOrThrow({ where: { organizationId: a.org.id, entityType: 'account' } });
    expect((await call(restore.POST, { token: a.token, params: { id: item.id } })).status).toBe(200);
    expect(await prisma.contact.count({ where: { account: { name: '乙公司' } } })).toBe(1);
    // 并发撤销：只有一次成功 / concurrent undos: only one succeeds
    const r2 = (await importLeads({ csv: '姓名\n丁\n戊' })).json;
    const both = await Promise.all([call(undo.POST, { token: a.token, params: { id: r2.batchId } }), call(undo.POST, { token: a.token, params: { id: r2.batchId } })]);
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(await prisma.recycleBinItem.count({ where: { organizationId: a.org.id, entityType: 'lead' } })).toBe(2);
  });
});

describe('import wizard R2 isolation and Excel details', () => {
  it('跨组织、行数上限、勾选与数字 / tenants, the row cap, checkboxes and numbers', async () => {
    const r = (await importLeads({ csv: '姓名\n甲' })).json;
    const b = await createTenant('B');
    expect((await call(imports.GET, { token: b.token })).json.items).toEqual([]);
    expect((await call(undo.POST, { token: b.token, params: { id: r.batchId } })).status).toBe(404);
    // 另一个组织的自定义字段不能用于对应 / another organization's custom fields cannot be mapped
    const cfA = (await call(customFields.POST, { token: a.token, body: { entity: 'LEAD', label: '标记', type: 'CHECKBOX' } })).json;
    expect((await call(leadImport.POST, { token: b.token, body: { csv: '姓名,标记\n乙,是', mapping: { '0': 'name', '1': `custom.${cfA.key}` }, dryRun: true } })).json.error.details).toEqual({ 'mapping.1': ['unknown_field'] });
    // Excel：勾选用 TRUE/FALSE 单元格，数字为数字单元格 / Excel: checkboxes from booleans, numbers from numeric cells
    const cfN = (await call(customFields.POST, { token: a.token, body: { entity: 'LEAD', label: '人数', type: 'NUMBER' } })).json;
    const book = toXlsx([{ name: 'S', rows: [['姓名', '标记', '人数'], ['丙', '是', { value: 12, format: 'int' }], ['丁', '否', { value: 3.5, format: 'money' }]] }]);
    expect((await importLeads({ xlsx: book.toString('base64') })).json).toMatchObject({ created: 2, errors: [] });
    expect((await prisma.lead.findFirstOrThrow({ where: { name: '丙' } })).custom).toEqual({ [cfA.key]: true, [cfN.key]: '12' });
    expect((await prisma.lead.findFirstOrThrow({ where: { name: '丁' } })).custom).toEqual({ [cfA.key]: false, [cfN.key]: '3.5' });
    // 超过 2000 行 / over 2,000 rows
    const many = toXlsx([{ name: 'S', rows: [['姓名'], ...Array.from({ length: 2001 }, (_, i) => [`第${i}`])] }]);
    expect((await importLeads({ xlsx: many.toString('base64'), dryRun: true })).json.error.details).toEqual({ csv: ['too_many_rows'] });
  });
});
