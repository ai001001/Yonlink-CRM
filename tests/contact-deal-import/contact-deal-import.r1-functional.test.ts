/**
 * 联系人与商机导入 第一轮：功能测试（模板与分析；联系人：按客户名称挂接、找不到与同名客户、主要联系人、是/否取值、邮箱查重的
 * 跳过与仍然创建、不支持“更新”与分配规则、预检不写入、导入记录与审计；商机：阶段标签与代码、管道按名称、阶段不属于管道、
 * 停用的管道与阶段、默认阶段、金额千分位、币种、日期格式、负责人邮箱、客户 + 名称查重；撤销：商机放入回收站、联系人直接删除）。
 * Contact & deal import round 1: functional tests (template and analysis; contacts: attach by account name, unknown
 * and ambiguous accounts, primary contact, yes/no values, email duplicates skipped or created, "update" and the
 * assignment rules refused, dry run, history and audit; deals: stage labels and codes, pipelines by name, stages
 * outside the pipeline, inactive pipelines and stages, the default stage, thousands separators, currency, date
 * formats, owner email, account + name duplicates; undo: deals to the recycle bin, contacts deleted).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as contactAnalyze from '@/app/api/contacts/import/analyze/route';
import * as contactImport from '@/app/api/contacts/import/route';
import * as contactTemplate from '@/app/api/contacts/import/template/route';
import * as dealAnalyze from '@/app/api/deals/import/analyze/route';
import * as dealImport from '@/app/api/deals/import/route';
import * as dealTemplate from '@/app/api/deals/import/template/route';
import * as undo from '@/app/api/imports/[id]/undo/route';
import * as imports from '@/app/api/imports/route';
import * as picklistItem from '@/app/api/picklists/[field]/route';
import * as picklists from '@/app/api/picklists/route';
import * as pipelines from '@/app/api/pipelines/route';
import * as pipelineItem from '@/app/api/pipelines/[id]/route';
import { prisma } from '@/server/db';
import { parseCsv } from '@/server/csv';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
let acc: { id: string };
const importContacts = (body: object, token = a.token) => call(contactImport.POST, { token, body: { dryRun: false, ...body } });
const importDeals = (body: object, token = a.token) => call(dealImport.POST, { token, body: { dryRun: false, ...body } });
const newAccount = async (name: string, token = a.token) => (await call(accounts.POST, { token, body: { name } })).json as { id: string };

/** 调用返回 CSV 的路由 / call a route returning CSV */
async function getCsv(handler: typeof contactTemplate.GET, query: Record<string, string> = {}) {
  const url = new URL('http://localhost/api/x');
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  const res = await handler(new Request(url, { headers: { authorization: `Bearer ${a.token}` } }), { params: Promise.resolve({}) });
  const text = await res.text();
  return { status: res.status, text, rows: parseCsv(text) };
}

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
  acc = await newAccount('星河科技');
});

describe('contact & deal import R1 template and analysis', () => {
  it('模板与建议对应 / templates and the suggested mapping', async () => {
    const ct = await getCsv(contactTemplate.GET);
    expect(ct.rows[0]).toEqual(['姓名', '所属客户', '职位', '电话', '邮箱', '主要联系人']);
    const dt = await getCsv(dealTemplate.GET, { lang: 'en-US' });
    expect(dt.rows[0]).toEqual(['Deal name', 'Account', 'Amount', 'Currency', 'Stage', 'Pipeline', 'Expected close date', 'Owner email', 'Notes']);
    // 模板可直接导入（示例行的客户存在时）/ templates import as is (once the sample account exists)
    await newAccount('杭州远望制造有限公司');
    await newAccount('Example Manufacturing Co.');
    for (const [tpl, imp] of [
      [ct, contactImport.POST],
      [dt, dealImport.POST],
    ] as const) {
      const r = (await call(imp, { token: a.token, body: { csv: tpl.text, dryRun: true } })).json;
      expect(r).toMatchObject({ total: 1, valid: 1, errors: [], unknownColumns: [] });
    }
    const c = (await call(contactAnalyze.POST, { token: a.token, body: { csv: '姓名,所属客户,Email,Primary contact\n甲,星河科技,j@example.com,是' } })).json;
    expect(c.mapping).toEqual({ '0': 'name', '1': 'accountName', '2': 'email', '3': 'isPrimary' });
    expect(c.fields.filter((f: { required: boolean }) => f.required).map((f: { key: string }) => f.key)).toEqual(['name', 'accountName']);
    const d = (await call(dealAnalyze.POST, { token: a.token, body: { csv: '商机名称,关联客户,销售阶段,管道,备注列\nx,y,z,w,v' } })).json;
    expect(d.mapping).toEqual({ '0': 'name', '1': 'accountName', '2': 'stage', '3': 'pipelineName', '4': null });
  });
});

describe('contact & deal import R1 contacts', () => {
  it('挂接客户、错误、主要联系人、查重、预检与导入记录 / accounts, errors, primary, duplicates, dry run, history', async () => {
    await call(contactImport.POST, { token: a.token, body: { csv: '姓名,所属客户\n旧,星河科技', dryRun: false } });
    const old = await prisma.contact.findFirstOrThrow({ where: { name: '旧' } });
    await prisma.contact.update({ where: { id: old.id }, data: { isPrimary: true, email: 'dup@example.com' } });
    await newAccount('同名');
    await newAccount('同名');
    const csv = [
      '姓名,所属客户,职位,邮箱,主要联系人',
      '陈经理, 星河科技 ,总监,chen@example.com,是', // 2：大小写与空格不影响 / spacing is ignored
      '李四,不存在的客户,,,', // 3
      '王五,同名,,,', // 4
      ',星河科技,,,', // 5
      '赵六,,,,', // 6
      '钱七,星河科技,,bad-email,也许', // 7
      '孙八,星河科技,,dup@example.com,否', // 8 重复 / duplicate
      '周九,星河科技,,chen@example.com,', // 9 文件内重复 / duplicate within the file
    ].join('\n');
    const dry = (await call(contactImport.POST, { token: a.token, body: { csv } })).json;
    expect(dry).toMatchObject({ dryRun: true, total: 8, valid: 1, created: 0 });
    expect(dry.duplicates).toEqual([
      { row: 8, value: 'dup@example.com' },
      { row: 9, value: 'chen@example.com' },
    ]);
    expect(dry.errors).toEqual([
      { row: 3, field: 'accountName', reason: 'account_not_found' },
      { row: 4, field: 'accountName', reason: 'account_ambiguous' },
      { row: 5, field: 'name', reason: 'required' },
      { row: 6, field: 'accountName', reason: 'required' },
      { row: 7, field: 'isPrimary', reason: 'invalid_value' },
      { row: 7, field: 'email', reason: 'invalid_email' },
    ]);
    expect(await prisma.contact.count({ where: { organizationId: a.org.id } })).toBe(1);

    const r = (await importContacts({ csv, duplicates: 'create', fileName: '联系人.csv' })).json;
    expect(r).toMatchObject({ dryRun: false, valid: 3, created: 3 });
    const chen = await prisma.contact.findFirstOrThrow({ where: { name: '陈经理' } });
    expect(chen).toMatchObject({ accountId: acc.id, title: '总监', email: 'chen@example.com', isPrimary: true });
    // 新的主要联系人取消原有的 / the new primary clears the old one
    expect((await prisma.contact.findUniqueOrThrow({ where: { id: old.id } })).isPrimary).toBe(false);
    expect(await prisma.contact.count({ where: { organizationId: a.org.id, email: 'chen@example.com' } })).toBe(2);
    const batch = (await call(imports.GET, { token: a.token })).json.items[0];
    expect(batch).toMatchObject({ id: r.batchId, entity: 'contacts', fileName: '联系人.csv', duplicatePolicy: 'create', total: 8, created: 3, skipped: 0, failed: 5, canUndo: true });
    const logs = await prisma.auditLog.findMany({ where: { organizationId: a.org.id, action: { in: ['contact.create', 'contact.import'] }, createdAt: { gte: chen.createdAt } } });
    expect(logs.filter((l) => l.action === 'contact.create').every((l) => (l.changes as { via?: string }).via === 'contact.import')).toBe(true);
    expect(logs.find((l) => l.action === 'contact.import')?.changes).toMatchObject({ total: 8, created: 3, batchId: r.batchId });
  });

  it('不支持“更新”与分配规则 / "update" and the assignment rules are refused', async () => {
    const u = await importContacts({ csv: '姓名,所属客户\n甲,星河科技', duplicates: 'update' });
    expect(u.status).toBe(400);
    expect(u.json.error.details).toEqual({ duplicates: ['not_supported'] });
    expect((await importDeals({ csv: '商机名称,关联客户\n甲,星河科技', owner: 'rules' })).json.error.details).toEqual({ owner: ['leads_only'] });
    expect((await importDeals({ csv: '商机名称\n甲' })).json.error.details).toEqual({ csv: ['missing_column:关联客户'] });
  });
});

describe('contact & deal import R1 deals', () => {
  it('阶段、管道、金额、币种、日期、负责人与查重 / stages, pipelines, amounts, currency, dates, owners, duplicates', async () => {
    const renewal = (await call(pipelines.POST, { token: a.token, body: { name: '续约', stages: ['QUALIFICATION', 'NEGOTIATION', 'CLOSED_WON', 'CLOSED_LOST'] } })).json;
    const old = (await call(pipelines.POST, { token: a.token, body: { name: '旧管道', stages: ['QUALIFICATION', 'CLOSED_WON', 'CLOSED_LOST'] } })).json;
    await call(pipelineItem.PATCH, { token: a.token, params: { id: old.id }, body: { isActive: false }, method: 'PATCH' });
    // 阶段改名并停用一个 / rename one stage and deactivate another
    const stages = (await call(picklists.GET, { token: a.token })).json.fields.DEAL_STAGE as { value: string; label: string | null; isActive: boolean; probability: number | null }[];
    await call(picklistItem.PUT, {
      token: a.token,
      params: { field: 'DEAL_STAGE' },
      method: 'PUT',
      body: { values: stages.map((o) => ({ value: o.value, label: o.value === 'PROPOSAL' ? '方案报价' : o.label, isActive: o.value !== 'NEEDS_ANALYSIS', probability: o.probability })) },
    });
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const csv = [
      '商机名称,关联客户,商机金额,币种,销售阶段,管道,预计成交日期,负责人邮箱',
      '甲,星河科技,"1,200,000.50",usd,方案报价,,2027/3/5,', // 2
      '乙,星河科技,,,Negotiation,续约,2027-04-30,', // 3
      '丙,星河科技,,,,续约,,', // 4：默认阶段 / default stage
      '丁,星河科技,,,PROPOSAL,续约,,', // 5 不属于管道 / not in the pipeline
      '戊,星河科技,,,需求分析,,,', // 6 停用的阶段 / inactive stage
      '己,星河科技,,,,旧管道,,', // 7 停用的管道 / inactive pipeline
      '庚,星河科技,,,,不存在,,', // 8
      '辛,星河科技,abc,GBP,不存在的阶段,,2027-02-30,', // 9
      `壬,星河科技,,,,,,${rep.user.email.toUpperCase()}`, // 10
      '癸,星河科技,,,,,,nobody@example.com', // 11
      '甲,星河科技,,,,,,', // 12 文件内重复 / duplicate within the file
    ].join('\n');
    const r = (await importDeals({ csv })).json;
    expect(r).toMatchObject({ total: 11, valid: 4, created: 4 });
    expect(r.duplicates).toEqual([{ row: 12, value: '星河科技 / 甲' }]);
    expect(r.errors).toEqual([
      { row: 5, field: 'stage', reason: 'not_in_pipeline' },
      { row: 6, field: 'stage', reason: 'inactive_option' },
      { row: 7, field: 'pipelineName', reason: 'inactive_option' },
      { row: 8, field: 'pipelineName', reason: 'pipeline_not_found' },
      { row: 9, field: 'stage', reason: 'invalid_value' },
      { row: 9, field: 'amount', reason: 'invalid' },
      { row: 9, field: 'currency', reason: 'invalid_value' },
      { row: 9, field: 'expectedCloseDate', reason: 'invalid' },
      { row: 11, field: 'ownerEmail', reason: 'owner_not_found' },
    ]);
    const byName = Object.fromEntries((await prisma.deal.findMany({ where: { organizationId: a.org.id }, include: { pipeline: true } })).map((d) => [d.name, d]));
    expect(byName['甲']).toMatchObject({ amount: expect.anything(), currency: 'USD', stage: 'PROPOSAL', ownerId: a.user.id, accountId: acc.id });
    expect(byName['甲']!.amount.toString()).toBe('1200000.5');
    expect(byName['甲']!.expectedCloseDate?.toISOString().slice(0, 10)).toBe('2027-03-05');
    expect(byName['甲']!.pipeline.isDefault).toBe(true);
    expect(byName['乙']).toMatchObject({ stage: 'NEGOTIATION', pipelineId: renewal.id });
    expect(byName['丙']).toMatchObject({ stage: 'QUALIFICATION', pipelineId: renewal.id, currency: 'CNY' });
    expect(byName['壬']).toMatchObject({ ownerId: rep.user.id });
    // 再导入：同一客户下的同名商机跳过；其他客户下的同名可导入 / again: same name on the same account skipped, other accounts fine
    await newAccount('远望制造');
    const again = (await importDeals({ csv: '商机名称,关联客户\n甲,星河科技\n甲,远望制造' })).json;
    expect(again).toMatchObject({ valid: 1, created: 1, duplicates: [{ row: 2, value: '星河科技 / 甲' }] });
    // 销售代表不能指派给他人 / sales reps cannot assign to others
    const forbidden = (await importDeals({ csv: `商机名称,关联客户,负责人邮箱\n子,星河科技,${a.user.email}` }, rep.token)).json;
    expect(forbidden.errors).toEqual(expect.arrayContaining([{ row: 2, field: 'ownerEmail', reason: 'owner_forbidden' }]));
  });
});

describe('contact & deal import R1 undo', () => {
  it('商机放入回收站，联系人直接删除 / deals go to the recycle bin, contacts are deleted', async () => {
    const d = (await importDeals({ csv: '商机名称,关联客户\n甲,星河科技\n乙,星河科技' })).json;
    expect((await call(undo.POST, { token: a.token, params: { id: d.batchId } })).json).toEqual({ removed: 2, skipped: {} });
    expect(await prisma.deal.count({ where: { organizationId: a.org.id } })).toBe(0);
    expect(await prisma.recycleBinItem.count({ where: { organizationId: a.org.id, entityType: 'deal' } })).toBe(2);
    const c = (await importContacts({ csv: '姓名,所属客户\n甲,星河科技' })).json;
    expect((await call(undo.POST, { token: a.token, params: { id: c.batchId } })).json).toEqual({ removed: 1, skipped: {} });
    expect(await prisma.contact.count({ where: { organizationId: a.org.id } })).toBe(0);
    expect(await prisma.recycleBinItem.count({ where: { organizationId: a.org.id } })).toBe(2);
    const logs = await prisma.auditLog.findMany({ where: { organizationId: a.org.id, action: { in: ['deal.import_undo', 'contact.import_undo', 'contact.delete'] } } });
    expect(logs.map((l) => l.action).sort()).toEqual(['contact.delete', 'contact.import_undo', 'deal.import_undo']);
  });
});
