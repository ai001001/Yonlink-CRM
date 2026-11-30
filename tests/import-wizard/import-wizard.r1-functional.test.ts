/**
 * 导入向导 第一轮：功能测试（Excel 读取：本系统导出的文件、共享字符串与内联字符串、缺失单元格、实体、日期序列号、损坏文件与超大条目；
 * 分析：表头、样例、建议对应与可选字段；手工对应：改名的表头、未知字段、重复字段、越界列、缺必填列；Excel 导入与“导出再导入”；
 * 重复处理“更新”：只写有值的字段、自定义字段合并、文件内重复只更新一次、无权修改的记录、改负责人需指派权限、审计；
 * 导入记录与撤销：记录批次、撤销放入回收站、不能重复撤销、超期、他人与管理员、有商机的客户跳过）。
 * Import wizard round 1: functional tests.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accountImport from '@/app/api/accounts/import/route';
import * as accounts from '@/app/api/accounts/route';
import * as customFields from '@/app/api/custom-fields/route';
import * as deals from '@/app/api/deals/route';
import * as undo from '@/app/api/imports/[id]/undo/route';
import * as imports from '@/app/api/imports/route';
import * as analyze from '@/app/api/leads/import/analyze/route';
import * as leadExport from '@/app/api/leads/export/route';
import * as leadImport from '@/app/api/leads/import/route';
import * as leads from '@/app/api/leads/route';
import { prisma } from '@/server/db';
import { excelSerialToDate, readXlsx } from '@/server/xlsx-read';
import { toXlsx, zip } from '@/server/xlsx';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const b64 = (buf: Buffer) => buf.toString('base64');
const importLeads = (body: object, token = a.token) => call(leadImport.POST, { token, body: { dryRun: false, ...body } });

/** 手工构造的 Excel：共享字符串、布尔、缺失单元格、实体与空行 / a hand-made workbook: shared strings, booleans, gaps, entities, blank rows */
function handMade(): Buffer {
  const workbook = '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="A" sheetId="1" r:id="rId9"/></sheets></workbook>';
  const rels = '<Relationships><Relationship Id="rId9" Type="worksheet" Target="worksheets/data.xml"/></Relationships>';
  const shared = '<sst><si><t>姓名</t></si><si><r><t>邮</t></r><r><t>箱</t></r></si><si><t>张三 &amp; 李四</t></si></sst>';
  const sheet =
    '<worksheet><sheetData>' +
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="inlineStr"><is><t>勾选</t></is></c></row>' +
    '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="C2"><v>13800000000</v></c><c r="D2" t="b"><v>1</v></c></row>' +
    '<row r="4"><c r="B4" t="inlineStr"><is><t>x@example.com</t></is></c></row>' +
    '<row r="5"/>' +
    '</sheetData></worksheet>';
  return zip([
    { name: 'xl/workbook.xml', data: Buffer.from(workbook) },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(rels) },
    { name: 'xl/sharedStrings.xml', data: Buffer.from(shared) },
    { name: 'xl/worksheets/data.xml', data: Buffer.from(sheet) },
  ]);
}

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('import wizard R1 Excel reading', () => {
  it('本系统导出的文件、手工文件、日期、损坏与超大 / own exports, hand-made files, dates, corrupt and oversized files', () => {
    const own = toXlsx([{ name: '线索', rows: [['姓名', '金额'], ['张三', { value: 12.5, format: 'money' }], ['李四', null]] }]);
    expect(readXlsx(own)).toEqual([['姓名', '金额'], ['张三', '12.5'], ['李四']]);
    expect(readXlsx(handMade())).toEqual([['姓名', '邮箱', '', '勾选'], ['张三 & 李四', '', '13800000000', '1'], [], ['', 'x@example.com']]);
    expect(excelSerialToDate('45658')).toBe('2025-01-01');
    expect(excelSerialToDate('2025-01-01')).toBeNull();
    expect(excelSerialToDate('0')).toBeNull();
    expect(() => readXlsx(Buffer.from('not a zip at all, just text'))).toThrow();
    // 声明的解压大小超过上限：拒绝（防压缩炸弹）/ a declared unzipped size over the cap is refused (zip bomb guard)
    const big = zip([{ name: 'xl/workbook.xml', data: Buffer.from('<workbook/>') }]);
    const cd = big.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    big.writeUInt32LE(40_000_000, cd + 24);
    expect(() => readXlsx(big)).toThrow(/Invalid Excel file/);
  });
});

describe('import wizard R1 analysis and mapping', () => {
  it('分析、手工对应、校验 / analysis, manual mapping, validation', async () => {
    const cf = (await call(customFields.POST, { token: a.token, body: { entity: 'LEAD', label: '预算', type: 'NUMBER' } })).json;
    const csv = '姓名,Email,预算,备注列\n张三,z@example.com,100,无关\n李四,l@example.com,,x';
    const r = (await call(analyze.POST, { token: a.token, body: { csv } })).json;
    expect(r).toMatchObject({ headers: ['姓名', 'Email', '预算', '备注列'], rows: 2, maxRows: 2000 });
    expect(r.sample).toEqual([['张三', 'z@example.com', '100', '无关'], ['李四', 'l@example.com', '', 'x']]);
    expect(r.mapping).toEqual({ '0': 'name', '1': 'email', '2': `custom.${cf.key}`, '3': null });
    expect(r.fields.find((f: { key: string }) => f.key === 'name')).toMatchObject({ label: '姓名', required: true });
    expect(r.fields.map((f: { key: string }) => f.key)).toContain(`custom.${cf.key}`);
    expect((await call(analyze.POST, { token: a.token, body: { xlsx: b64(handMade()) } })).json.headers).toEqual(['姓名', '邮箱', '', '勾选']);
    expect((await call(analyze.POST, { token: a.token, body: {} })).status).toBe(400);
    expect((await call(analyze.POST, { token: a.token, body: { csv, xlsx: b64(handMade()) } })).status).toBe(400);
    // 手工对应：表头不认识也能导入 / manual mapping imports unrecognised headers
    const odd = '客户联系人,电邮地址,随便\n王五,w@example.com,x';
    expect((await importLeads({ csv: odd, dryRun: true })).json.error.details.csv[0]).toMatch(/^missing_column:/);
    const ok = await importLeads({ csv: odd, mapping: { '0': 'name', '1': 'email', '2': null } });
    expect(ok.json).toMatchObject({ created: 1, unknownColumns: ['随便'] });
    expect(await prisma.lead.findFirstOrThrow({ where: { email: 'w@example.com' } })).toMatchObject({ name: '王五' });
    const bad: [object, Record<string, string[]>][] = [
      [{ '0': 'name', '1': 'mystery' }, { 'mapping.1': ['unknown_field'] }],
      [{ '0': 'name', '1': 'name' }, { 'mapping.1': ['duplicate'] }],
      [{ '0': 'name', '9': 'email' }, { 'mapping.9': ['no_column'] }],
    ];
    for (const [mapping, details] of bad) expect((await importLeads({ csv: odd, mapping, dryRun: true })).json.error.details).toEqual(details);
    expect((await importLeads({ csv: odd, mapping: { '1': 'email' }, dryRun: true })).json.error.details.csv[0]).toMatch(/^missing_column:/);
  });

  it('Excel 导入与“导出再导入” / Excel imports and export → import round trips', async () => {
    const cf = (await call(customFields.POST, { token: a.token, body: { entity: 'LEAD', label: '签约日', type: 'DATE' } })).json;
    // 日期列为 Excel 序列号 / the date column holds an Excel serial
    const book = toXlsx([{ name: 'S', rows: [['姓名', '邮箱', '签约日'], ['赵六', 'z6@example.com', { value: 45658, format: 'int' }]] }]);
    const r = await importLeads({ xlsx: b64(book), fileName: '名单.xlsx' });
    expect(r.json).toMatchObject({ created: 1, batchId: expect.any(String) });
    expect((await prisma.lead.findFirstOrThrow({ where: { email: 'z6@example.com' } })).custom).toEqual({ [cf.key]: '2025-01-01' });
    // 导出为 Excel 后导入另一个组织，记录一致 / export to Excel, import into another organization, records match
    await call(leads.POST, { token: a.token, body: { name: '钱七', company: '甲公司', email: 'q7@example.com', phone: '021-1' } });
    const res = await leadExport.GET(new Request('http://localhost/x?format=xlsx', { headers: { authorization: `Bearer ${a.token}` } }), { params: Promise.resolve({}) });
    const file = Buffer.from(await res.arrayBuffer());
    const b = await createTenant('B');
    // 负责人邮箱属于 A 组织，在 B 组织中找不到：按建议对应时报错，把该列设为“不导入”后成功
    // owner emails belong to A and are unknown in B: the suggested mapping fails, skipping that column succeeds
    expect((await call(leadImport.POST, { token: b.token, body: { xlsx: b64(file), dryRun: true } })).json.errors.map((e: { reason: string }) => e.reason)).toEqual(['owner_not_found', 'owner_not_found']);
    const suggested = (await call(analyze.POST, { token: b.token, body: { xlsx: b64(file) } })).json.mapping as Record<string, string | null>;
    const mapping = Object.fromEntries(Object.entries(suggested).map(([k, v]) => [k, v === 'ownerEmail' ? null : v]));
    const back = await call(leadImport.POST, { token: b.token, body: { xlsx: b64(file), mapping, dryRun: false } });
    expect(back.json).toMatchObject({ created: 2, errors: [] });
    expect(await prisma.lead.findFirstOrThrow({ where: { organizationId: b.org.id, email: 'q7@example.com' } })).toMatchObject({ name: '钱七', company: '甲公司', phone: '021-1' });
  });
});

describe('import wizard R1 updates', () => {
  it('更新已有记录 / updating existing records', async () => {
    const cf = (await call(customFields.POST, { token: a.token, body: { entity: 'LEAD', label: '预算', type: 'NUMBER' } })).json;
    const tag = (await call(customFields.POST, { token: a.token, body: { entity: 'LEAD', label: '备注二', type: 'TEXT' } })).json;
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const mine = (await call(leads.POST, { token: a.token, body: { name: '原名', company: '原公司', email: 'u1@example.com', phone: '111', custom: { [tag.key]: '保留' } } })).json;
    await call(leads.POST, { token: a.token, body: { name: '销售的', email: 'u2@example.com', ownerId: rep.user.id } });
    const csv = '姓名,邮箱,公司,电话,预算\n新名,U1@example.com,,222,500\n重复,u1@example.com,再改,333,\n新线索,new@example.com,,,';
    const dry = (await importLeads({ csv, duplicates: 'update', dryRun: true })).json;
    expect(dry).toMatchObject({ valid: 2, created: 0, updated: 0, duplicates: [{ row: 2, value: 'u1@example.com' }, { row: 3, value: 'u1@example.com' }] });
    const r = (await importLeads({ csv, duplicates: 'update' })).json;
    expect(r).toMatchObject({ created: 1, updated: 1 });
    // 空单元格不清空，已有自定义值保留 / empty cells do not clear values; existing custom values stay
    expect(await prisma.lead.findUniqueOrThrow({ where: { id: mine.id } })).toMatchObject({ name: '新名', company: '原公司', phone: '222', email: 'u1@example.com', custom: { [tag.key]: '保留', [cf.key]: '500' } });
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: 'lead.update', entityId: mine.id } });
    expect(log.changes).toMatchObject({ fields: { name: ['原名', '新名'] }, via: 'lead.import', customKeys: [cf.key] });
    // 销售：不能更新他人的记录，不能借更新改负责人 / reps cannot update others' records or reassign through updates
    const repCsv = `姓名,邮箱,负责人邮箱\n改别人的,u1@example.com,\n改自己的,u2@example.com,${a.user.email}`;
    const repRes = (await importLeads({ csv: repCsv, duplicates: 'update', dryRun: true }, rep.token)).json;
    expect(repRes.errors).toEqual([
      { row: 2, field: 'email', reason: 'record_not_editable' },
      { row: 3, field: 'ownerEmail', reason: 'owner_forbidden' },
    ]);
    const self = (await importLeads({ csv: `姓名,邮箱,负责人邮箱\n改自己的,u2@example.com,${rep.user.email}`, duplicates: 'update' }, rep.token)).json;
    expect(self).toMatchObject({ updated: 1, errors: [] });
  });
});

describe('import wizard R1 history and undo', () => {
  it('导入记录、撤销、重复撤销、超期、权限、有商机的客户 / history, undo, repeat, expiry, permission, accounts with deals', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const r = (await importLeads({ csv: '姓名,邮箱\n甲,a1@example.com\n乙,a2@example.com', fileName: '线索.csv' }, rep.token)).json;
    const list = (await call(imports.GET, { token: rep.token })).json;
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ id: r.batchId, entity: 'leads', fileName: '线索.csv', duplicatePolicy: 'skip', total: 2, created: 2, updated: 0, skipped: 0, failed: 0, canUndo: true, user: { id: rep.user.id } });
    expect(await prisma.importBatchRecord.count({ where: { batchId: r.batchId, action: 'CREATED' } })).toBe(2);
    // 他人看不到也不能撤销；管理员能看到 / others neither see nor undo it; admins see it
    const other = await addUser(a.org.id, 'SALES', 'other');
    expect((await call(imports.GET, { token: other.token })).json.items).toEqual([]);
    expect((await call(undo.POST, { token: other.token, params: { id: r.batchId } })).status).toBe(404);
    expect((await call(imports.GET, { token: a.token })).json.items).toHaveLength(1);
    // 撤销：放入回收站；不能重复 / undo into the recycle bin, once
    const one = await prisma.lead.findFirstOrThrow({ where: { email: 'a1@example.com' } });
    await prisma.lead.delete({ where: { id: one.id } });
    const u = await call(undo.POST, { token: rep.token, params: { id: r.batchId } });
    expect(u.json).toEqual({ removed: 1, skipped: { gone: 1 } });
    expect(await prisma.lead.count({ where: { organizationId: a.org.id } })).toBe(0);
    expect(await prisma.recycleBinItem.count({ where: { organizationId: a.org.id, entityType: 'lead' } })).toBe(1);
    expect((await call(undo.POST, { token: rep.token, params: { id: r.batchId } })).json.error.details).toEqual({ batch: ['already_undone'] });
    expect((await call(imports.GET, { token: rep.token })).json.items[0]).toMatchObject({ undoneCount: 1, canUndo: false });
    // 超过 7 天不能撤销；管理员可撤销他人的 / past 7 days no undo; admins may undo others' batches
    const r2 = (await importLeads({ csv: '姓名\n丙' }, rep.token)).json;
    await prisma.importBatch.update({ where: { id: r2.batchId }, data: { createdAt: new Date(Date.now() - 8 * 86_400_000) } });
    expect((await call(undo.POST, { token: a.token, params: { id: r2.batchId } })).json.error.details).toEqual({ batch: ['expired'] });
    // 客户：有商机的跳过 / accounts: those with deals are skipped
    const ra = (await call(accountImport.POST, { token: a.token, body: { csv: '客户名称\n甲客户\n乙客户', dryRun: false } })).json;
    const acc = await prisma.account.findFirstOrThrow({ where: { name: '甲客户' } });
    await call(deals.POST, { token: a.token, body: { name: '商机', accountId: acc.id } });
    expect((await call(undo.POST, { token: a.token, params: { id: ra.batchId } })).json).toEqual({ removed: 1, skipped: { in_use: 1 } });
    expect((await call(accounts.GET, { token: a.token })).json.items.map((x: { name: string }) => x.name)).toEqual(['甲客户']);
    const logs = (await prisma.auditLog.findMany({ where: { organizationId: a.org.id, action: { endsWith: 'import_undo' } } })).map((l) => l.changes);
    expect(logs).toHaveLength(2);
  });
});
