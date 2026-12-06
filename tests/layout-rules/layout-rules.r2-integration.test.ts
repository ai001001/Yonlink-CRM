/**
 * 布局规则 第二轮：集成测试（系统写入不检查：线索导入、线索转化、工作流改阶段；批量改负责人时不满足规则的记录
 * 报错、其余成功；自定义字段停用后，以它为条件的规则不成立、以它为目标的不要求；租户隔离）。
 * Layout rules round 2: integration tests.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as customFieldItem from '@/app/api/custom-fields/[id]/route';
import * as customFields from '@/app/api/custom-fields/route';
import * as dealBulk from '@/app/api/deals/bulk/route';
import * as dealItem from '@/app/api/deals/[id]/route';
import * as deals from '@/app/api/deals/route';
import * as convert from '@/app/api/leads/[id]/convert/route';
import * as leadImport from '@/app/api/leads/import/route';
import * as leads from '@/app/api/leads/route';
import * as rules from '@/app/api/layout-rules/route';
import * as workflows from '@/app/api/workflows/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
let acc: { id: string };

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
  acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
});

const rule = (body: object) => call(rules.POST, { token: a.token, body: { name: '规则', entity: 'DEAL', conditions: [{ field: 'stage', op: 'EQUALS', value: 'CLOSED_LOST' }], requireFields: ['description'], ...body } });

describe('layout rules R2', () => {
  it('系统写入不检查：导入、转化、工作流 / system writes are not checked', async () => {
    await rule({ name: '线索公司', entity: 'LEAD', conditions: [{ field: 'source', op: 'EQUALS', value: 'WEBSITE' }], requireFields: ['company'] });
    await rule({ name: '商机描述', conditions: [{ field: 'stage', op: 'EQUALS', value: 'NEGOTIATION' }], requireFields: ['description'] });
    // 导入不检查 / imports are not checked
    const imported = await call(leadImport.POST, { token: a.token, body: { csv: '姓名,线索来源\n导入线索,WEBSITE\n', dryRun: false } });
    expect(imported.json).toMatchObject({ created: 1 });
    // 工作流把阶段改为商务谈判：不检查 / a workflow moving the stage is not checked
    await call(workflows.POST, { token: a.token, body: { name: '直接谈判', entity: 'DEAL', trigger: 'CREATE', actions: [{ type: 'UPDATE_FIELD', field: 'stage', value: 'NEGOTIATION' }] } });
    const d = await call(deals.POST, { token: a.token, body: { name: '工作流商机', accountId: acc.id, amount: '100' } });
    expect(d.status).toBe(201);
    expect(d.json.stage).toBe('NEGOTIATION');
    // 线索转化生成的商机不检查 / deals created by lead conversion are not checked
    const lead = (await call(leads.POST, { token: a.token, body: { name: '待转化', company: '公司' } })).json;
    const conv = await call(convert.POST, { token: a.token, params: { id: lead.id }, body: { account: { mode: 'new' }, deal: { name: '转化商机', amount: '50', stage: 'NEGOTIATION' } } });
    expect(conv.status, JSON.stringify(conv.json)).toBe(200);
    expect(conv.json.deal).toMatchObject({ name: '转化商机' });
    expect((await prisma.deal.findUniqueOrThrow({ where: { id: conv.json.deal.id } })).description).toBeNull();
  });

  it('批量改负责人：不满足的记录报错 / bulk reassignment reports records that fail', async () => {
    const other = await addUser(a.org.id, 'SALES', '新负责人');
    const ok = (await call(deals.POST, { token: a.token, body: { name: '有描述', accountId: acc.id, amount: '1', stage: 'CLOSED_LOST', description: '原因' } })).json;
    const old = (await call(deals.POST, { token: a.token, body: { name: '旧的输单', accountId: acc.id, amount: '1', stage: 'CLOSED_LOST' } })).json;
    // 规则在记录之后建立 / the rule is created after the records
    await rule({});
    const r = await call(dealBulk.POST, { token: a.token, body: { action: 'assign', ids: [ok.id, old.id], ownerId: other.user.id } });
    expect(r.status).toBe(200);
    expect(r.json.succeeded).toEqual([ok.id]);
    expect(r.json.failed).toEqual([expect.objectContaining({ id: old.id })]);
    // 补上描述后可以修改 / adding the description allows the change
    expect((await call(dealItem.PATCH, { token: a.token, params: { id: old.id }, body: { ownerId: other.user.id, description: '补充原因' }, method: 'PATCH' })).status).toBe(200);
  });

  it('自定义字段停用后的表现、租户隔离 / inactive custom fields, isolation', async () => {
    const flag = (await call(customFields.POST, { token: a.token, body: { entity: 'DEAL', label: '重点', type: 'CHECKBOX' } })).json;
    const note = (await call(customFields.POST, { token: a.token, body: { entity: 'DEAL', label: '说明', type: 'TEXT' } })).json;
    await rule({ name: '重点写说明', conditions: [{ field: `custom.${flag.key}`, op: 'EQUALS', value: 'true' }], requireFields: [`custom.${note.key}`] });
    await rule({ name: '输单写说明', requireFields: [`custom.${note.key}`] });
    expect((await call(deals.POST, { token: a.token, body: { name: '重点', accountId: acc.id, amount: '1', custom: { [flag.key]: true } } })).status).toBe(400);
    // 条件字段停用：该规则不成立 / an inactive condition field: the rule does not hold
    await call(customFieldItem.PATCH, { token: a.token, params: { id: flag.id }, body: { isActive: false }, method: 'PATCH' });
    expect((await call(deals.POST, { token: a.token, body: { name: '重点', accountId: acc.id, amount: '1' } })).status).toBe(201);
    // 目标字段停用：不再要求 / an inactive target field is no longer required
    await call(customFieldItem.PATCH, { token: a.token, params: { id: note.id }, body: { isActive: false }, method: 'PATCH' });
    expect((await call(deals.POST, { token: a.token, body: { name: '输单', accountId: acc.id, amount: '1', stage: 'CLOSED_LOST' } })).status).toBe(201);
    // 其他组织的规则不影响本组织 / other organizations' rules do not apply
    const b = await createTenant('B');
    await call(rules.POST, { token: b.token, body: { name: 'B 规则', entity: 'DEAL', conditions: [{ field: 'stage', op: 'EQUALS', value: 'PROPOSAL' }], requireFields: ['description'] } });
    expect((await call(deals.POST, { token: a.token, body: { name: 'A 方案', accountId: acc.id, amount: '1', stage: 'PROPOSAL' } })).status).toBe(201);
    expect(await prisma.layoutRule.count({ where: { organizationId: a.org.id } })).toBe(2);
  });
});
