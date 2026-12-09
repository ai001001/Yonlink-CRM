/**
 * 更多字段类型 第一轮：功能测试（多选下拉、货币、百分比、自动编号、关联用户的定义校验；取值规范化与错误码；自动编号由数据库
 * 按前缀与位数顺序生成、提交的值被忽略、编辑保持原值、回收站恢复保持原值、导入也编号、各组织各自计数；关联用户须为本组织
 * 启用的用户；自定义模块不支持这些类型；导出显示多选与用户名称）。
 * More field types round 1: functional tests (definition checks for multi-select, currency, percent, auto-number and
 * user fields; value normalization and error codes; auto-numbers come from the database in sequence with prefix and
 * padding, submitted values are ignored, edits keep the value, restores keep it, imports are numbered, each organization
 * counts separately; users must be active users of the organization; custom modules refuse these types; exports show
 * multi-select values and user names).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as fieldItem from '@/app/api/custom-fields/[id]/route';
import * as fields from '@/app/api/custom-fields/route';
import * as moduleFields from '@/app/api/custom-modules/[id]/fields/route';
import * as modules from '@/app/api/custom-modules/route';
import * as leadExport from '@/app/api/leads/export/route';
import * as leadImport from '@/app/api/leads/import/route';
import * as leadItem from '@/app/api/leads/[id]/route';
import * as leads from '@/app/api/leads/route';
import * as restoreRoute from '@/app/api/recycle-bin/[id]/restore/route';
import * as bin from '@/app/api/recycle-bin/route';
import { prisma } from '@/server/db';
import { parseCsv } from '@/server/csv';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const details = (r: { json: { error?: { details?: unknown } } }) => r.json.error?.details;
const newField = (body: object, token = a.token) => call(fields.POST, { token, body: { entity: 'LEAD', ...body } });
const newLead = (body: object, token = a.token) => call(leads.POST, { token, body });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('more field types R1', () => {
  it('定义校验 / definition checks', async () => {
    // 多选须有选项；其他新类型不能有选项 / multi-selects need options; the other new types cannot have them
    expect(details(await newField({ label: '行业', type: 'MULTI_PICKLIST' }))).toMatchObject({ options: expect.any(Array) });
    const multi = await newField({ label: '行业', type: 'MULTI_PICKLIST', options: ['制造', '零售', '金融'] });
    expect(multi.status).toBe(201);
    expect((await newField({ label: '预算', type: 'CURRENCY', options: ['x'] })).status).toBe(400);

    // 自动编号：设置只用于自动编号，不能必填；默认空前缀、从 1、4 位 / auto settings only for auto-numbers, never required
    expect((await newField({ label: '编号', type: 'TEXT', autoPrefix: 'X-' })).status).toBe(400);
    expect((await newField({ label: '编号', type: 'AUTO_NUMBER', required: true })).status).toBe(400);
    expect((await newField({ label: '编号', type: 'AUTO_NUMBER', autoPrefix: 'A B' })).status).toBe(400);
    expect((await newField({ label: '编号', type: 'AUTO_NUMBER', autoDigits: 11 })).status).toBe(400);
    const plain = (await newField({ label: '默认编号', type: 'AUTO_NUMBER' })).json;
    expect(plain).toMatchObject({ type: 'AUTO_NUMBER', autoPrefix: '', autoNext: 1, autoDigits: 4, required: false });
    const auto = (await newField({ label: '线索编号', type: 'AUTO_NUMBER', autoPrefix: 'XS-', autoStart: 98, autoDigits: 3 })).json;
    expect(auto).toMatchObject({ autoPrefix: 'XS-', autoNext: 98, autoDigits: 3 });

    // 修改：前缀与位数可改，不能设必填；其他类型不能改自动编号设置 / edits: prefix and digits, never required
    expect((await call(fieldItem.PATCH, { token: a.token, params: { id: auto.id }, body: { required: true }, method: 'PATCH' })).status).toBe(400);
    expect((await call(fieldItem.PATCH, { token: a.token, params: { id: multi.json.id }, body: { autoDigits: 5 }, method: 'PATCH' })).status).toBe(400);
    const patched = await call(fieldItem.PATCH, { token: a.token, params: { id: plain.id }, body: { autoPrefix: 'P', autoDigits: 2 }, method: 'PATCH' });
    expect(patched.json).toMatchObject({ autoPrefix: 'P', autoDigits: 2, autoNext: 1 });
    expect(await prisma.auditLog.count({ where: { action: 'customfield.update', entityId: plain.id } })).toBe(1);

    // 自定义模块不支持新类型 / custom modules refuse the new types
    const mod = (await call(modules.POST, { token: a.token, body: { name: '合同' } })).json;
    for (const type of ['MULTI_PICKLIST', 'CURRENCY', 'PERCENT', 'AUTO_NUMBER', 'USER']) {
      const r = await call(moduleFields.POST, { token: a.token, params: { id: mod.id }, body: { label: type, type, ...(type === 'MULTI_PICKLIST' ? { options: ['a'] } : {}) } });
      expect(details(r)).toEqual({ type: ['not_allowed'] });
    }
  });

  it('取值规范化 / value normalization', async () => {
    const multi = (await newField({ label: '行业', type: 'MULTI_PICKLIST', options: ['制造', '零售', '金融'] })).json;
    const money = (await newField({ label: '预算', type: 'CURRENCY' })).json;
    const pct = (await newField({ label: '折扣', type: 'PERCENT' })).json;

    // 多选：数组或分隔字符串，去重并按选项顺序；货币与百分比保留两位 / arrays or separated text, deduped in option order; 2 decimals
    const lead = await newLead({ name: '多选线索', custom: { [multi.key]: '金融；制造,金融', [money.key]: '1,234.5', [pct.key]: -12 } });
    expect(lead.status).toBe(201);
    expect(lead.json.custom).toEqual({ [multi.key]: ['制造', '金融'], [money.key]: '1234.50', [pct.key]: '-12.00' });
    const arr = await newLead({ name: '数组线索', custom: { [multi.key]: ['零售', '制造', '零售'] } });
    expect(arr.json.custom).toEqual({ [multi.key]: ['制造', '零售'] });

    // 错误码 / error codes
    expect(details(await newLead({ name: 'x', custom: { [multi.key]: ['电商'] } }))).toEqual({ [`custom.${multi.key}`]: ['invalid_option'] });
    expect(details(await newLead({ name: 'x', custom: { [money.key]: '1.234' } }))).toEqual({ [`custom.${money.key}`]: expect.any(Array) });
    expect((await newLead({ name: 'x', custom: { [pct.key]: 'abc' } })).status).toBe(400);
    expect((await newLead({ name: 'x', custom: { [money.key]: '12345678901234567' } })).status).toBe(400);

    // 空数组清空 / an empty array clears the value
    const cleared = await call(leadItem.PATCH, { token: a.token, params: { id: lead.json.id }, body: { custom: { [multi.key]: [] } }, method: 'PATCH' });
    expect(cleared.json.custom).toEqual({ [money.key]: '1234.50', [pct.key]: '-12.00' });

    // 必填的多选：空数组不算填写 / a required multi-select: an empty array is not a value
    await call(fieldItem.PATCH, { token: a.token, params: { id: multi.id }, body: { required: true }, method: 'PATCH' });
    expect(details(await newLead({ name: 'x', custom: { [multi.key]: [] } }))).toMatchObject({ [`custom.${multi.key}`]: expect.any(Array) });
  });

  it('自动编号 / auto-numbers', async () => {
    const auto = (await newField({ label: '线索编号', type: 'AUTO_NUMBER', autoPrefix: 'XS-', autoStart: 98, autoDigits: 3 })).json;
    const n1 = (await newLead({ name: '一号' })).json;
    const n2 = (await newLead({ name: '二号', custom: { [auto.key]: 'XS-999' } })).json;
    expect(n1.custom[auto.key]).toBe('XS-098');
    // 提交的值被忽略（复制时会带上原值）/ submitted values are ignored (clones carry them)
    expect(n2.custom[auto.key]).toBe('XS-099');
    // 超过位数时不截断 / no truncation past the digits
    const n3 = (await newLead({ name: '三号' })).json;
    expect(n3.custom[auto.key]).toBe('XS-100');
    expect((await prisma.customField.findUniqueOrThrow({ where: { id: auto.id } })).autoNext).toBe(101n);

    // 编辑不改变编号，提交的值也被忽略 / edits keep the number, submitted values are ignored
    const edited = await call(leadItem.PATCH, { token: a.token, params: { id: n1.id }, body: { company: '甲公司', custom: { [auto.key]: 'XS-000' } }, method: 'PATCH' });
    expect(edited.json.custom[auto.key]).toBe('XS-098');

    // 改前缀与位数只影响之后的记录 / changing prefix and digits affects later records only
    await call(fieldItem.PATCH, { token: a.token, params: { id: auto.id }, body: { autoPrefix: 'L', autoDigits: 5 }, method: 'PATCH' });
    expect((await newLead({ name: '四号' })).json.custom[auto.key]).toBe('L00101');
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: n2.id } })).custom).toEqual({ [auto.key]: 'XS-099' });

    // 删除后从回收站恢复，编号保持不变且不占用新号 / a restore keeps the number and takes no new one
    await call(leadItem.DELETE, { token: a.token, params: { id: n3.id }, method: 'DELETE' });
    const item = (await call(bin.GET, { token: a.token })).json.items[0];
    expect((await call(restoreRoute.POST, { token: a.token, params: { id: item.id } })).status).toBe(200);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: n3.id } })).custom).toEqual({ [auto.key]: 'XS-100' });
    expect((await prisma.customField.findUniqueOrThrow({ where: { id: auto.id } })).autoNext).toBe(102n);

    // 导入的记录也编号；导入不接受自动编号列 / imports are numbered; the auto-number column is not importable
    const imp = await call(leadImport.POST, { token: a.token, body: { csv: '姓名,线索编号\n导入甲,X-1\n导入乙,X-2', dryRun: false } });
    expect(imp.status).toBe(200);
    const imported = await prisma.lead.findMany({ where: { name: { startsWith: '导入' } }, orderBy: { name: 'asc' } });
    expect(imported.map((l) => (l.custom as Record<string, string>)[auto.key]).sort()).toEqual(['L00102', 'L00103']);

    // 停用后新记录不编号；其他组织各自计数 / inactive fields number nothing; organizations count separately
    await call(fieldItem.PATCH, { token: a.token, params: { id: auto.id }, body: { isActive: false }, method: 'PATCH' });
    expect((await newLead({ name: '五号' })).json.custom).toEqual({});
    const b = await createTenant('B');
    const bAuto = (await newField({ label: '编号', type: 'AUTO_NUMBER' }, b.token)).json;
    expect((await newLead({ name: 'B 一号' }, b.token)).json.custom).toEqual({ [bAuto.key]: '0001' });
  });

  it('关联用户与导出 / users and exports', async () => {
    const user = (await newField({ label: '技术支持', type: 'USER' })).json;
    const multi = (await newField({ label: '行业', type: 'MULTI_PICKLIST', options: ['制造', '零售'] })).json;
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const b = await createTenant('B');

    // 须为本组织启用的用户 / must be an active user of the organization
    expect(details(await newLead({ name: 'x', custom: { [user.key]: b.user.id } }))).toEqual({ [`custom.${user.key}`]: ['user_not_found'] });
    expect(details(await newLead({ name: 'x', custom: { [user.key]: 'nope' } }))).toEqual({ [`custom.${user.key}`]: expect.any(Array) });
    const lead = await newLead({ name: '用户线索', custom: { [user.key]: rep.user.id.toUpperCase(), [multi.key]: ['零售', '制造'] } });
    expect(lead.json.custom[user.key]).toBe(rep.user.id);

    // 用户停用后，未改变的旧值不再检查；改成停用用户被拒绝 / unchanged old values are not re-checked; switching to an inactive user is refused
    await prisma.user.update({ where: { id: rep.user.id }, data: { isActive: false } });
    expect((await call(leadItem.PATCH, { token: a.token, params: { id: lead.json.id }, body: { company: '乙公司', custom: { [user.key]: rep.user.id } }, method: 'PATCH' })).status).toBe(200);
    const other = (await newLead({ name: '另一条' })).json;
    expect(details(await call(leadItem.PATCH, { token: a.token, params: { id: other.id }, body: { custom: { [user.key]: rep.user.id } }, method: 'PATCH' }))).toEqual({ [`custom.${user.key}`]: ['user_not_found'] });

    // 导出：用户显示名称，多选用分号连接 / exports: user names, multi-select joined with semicolons
    const res = await leadExport.GET(new Request('http://localhost/api/x', { headers: { authorization: `Bearer ${a.token}` } }), { params: Promise.resolve({}) });
    const rows = parseCsv((await res.text()).replace(/^﻿/, ''));
    const header = rows[0]!;
    const row = rows.find((r) => r.includes('用户线索'))!;
    expect(row[header.indexOf('技术支持')]).toBe(rep.user.name);
    expect(row[header.indexOf('行业')]).toBe('制造; 零售');
  });
});
