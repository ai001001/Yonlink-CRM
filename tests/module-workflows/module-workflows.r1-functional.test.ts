/**
 * 自定义模块工作流 第一轮：功能测试（规则校验：须指定启用的模块、字段属于该模块、不支持无跟进与加标签、模块不可改；
 * 新建与编辑触发、字段变化（模块字段、负责人）、条件（数字、下拉、复选框、日期、文本、关联客户）；动作：更新下拉与
 * 复选框字段、指派、任务关联客户、通知指向模块记录、Webhook 不含文本字段；只触发本模块的规则；字段停用后条件不成立、
 * 更新跳过；模块停用后不执行；相对日期按模块日期字段；审计）。
 * Custom module workflows round 1: functional tests.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as fieldItem from '@/app/api/custom-module-fields/[id]/route';
import * as moduleFields from '@/app/api/custom-modules/[id]/fields/route';
import * as moduleItem from '@/app/api/custom-modules/[id]/route';
import * as modules from '@/app/api/custom-modules/route';
import * as recordItem from '@/app/api/custom-records/[id]/route';
import * as records from '@/app/api/custom-records/route';
import * as notificationsRoute from '@/app/api/notifications/route';
import * as webhooks from '@/app/api/webhooks/route';
import * as workflowItem from '@/app/api/workflows/[id]/route';
import * as workflows from '@/app/api/workflows/route';
import { prisma } from '@/server/db';
import { sweepScheduledWorkflows } from '@/server/modules/workflow-schedule';
import { addUser, call, createTenant, resetDb } from '../helpers';

const DAY = 86_400_000;
const day = (offset: number) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);

let a: Awaited<ReturnType<typeof createTenant>>;
let rep: Awaited<ReturnType<typeof addUser>>;
let mgr: Awaited<ReturnType<typeof addUser>>;

const notify = (message: string) => ({ type: 'NOTIFY', recipient: 'OWNER', message });
const rule = (body: object, token = a.token) => call(workflows.POST, { token, body: { name: '模块规则', trigger: 'CREATE', actions: [notify('提醒')], ...body } });
const newRecord = (body: object, token = a.token) => call(records.POST, { token, body: { name: '记录', ...body } });
const patchRecord = (id: string, body: object, token = a.token) => call(recordItem.PATCH, { token, params: { id }, body, method: 'PATCH' });
const notes = (recordId: string) => prisma.notification.findMany({ where: { customRecordId: recordId, type: 'WORKFLOW' }, orderBy: { createdAt: 'asc' } });
const values = async (id: string) => (await prisma.customRecord.findUniqueOrThrow({ where: { id } })).values as Record<string, unknown>;

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
  rep = await addUser(a.org.id, 'SALES', '销售');
  mgr = await addUser(a.org.id, 'MANAGER', '经理');
});

/** 合同模块：金额、类型（下拉）、已盖章（复选框）、到期日、备注（文本）/ a contracts module with five fields */
async function seedModule() {
  const m = (await call(modules.POST, { token: a.token, body: { name: '合同' } })).json;
  const f = async (body: object) => (await call(moduleFields.POST, { token: a.token, params: { id: m.id }, body })).json;
  const amount = await f({ label: '合同金额', type: 'NUMBER' });
  const kind = await f({ label: '合同类型', type: 'PICKLIST', options: ['年度', '单次'] });
  const stamped = await f({ label: '已盖章', type: 'CHECKBOX' });
  const due = await f({ label: '到期日', type: 'DATE' });
  const note = await f({ label: '备注', type: 'TEXT' });
  const k = (x: { key: string }) => `custom.${x.key}`;
  return { m, amount, kind, stamped, due, note, k };
}

describe('module workflows R1 validation', () => {
  it('规则校验：模块、字段、触发与动作限制、模块不可改 / validation', async () => {
    const { m, amount, kind, stamped, due, note, k } = await seedModule();
    const other = (await call(modules.POST, { token: a.token, body: { name: '设备' } })).json;

    const bad: [object, number][] = [
      [{ entity: 'CUSTOM' }, 400],
      [{ entity: 'LEAD', moduleId: m.id }, 400],
      [{ entity: 'CUSTOM', moduleId: m.id, trigger: 'INACTIVITY', triggerDays: 3 }, 400],
      [{ entity: 'CUSTOM', moduleId: m.id, trigger: 'FIELD_CHANGE', triggerField: 'stage' }, 400],
      [{ entity: 'CUSTOM', moduleId: m.id, trigger: 'FIELD_CHANGE', triggerField: 'custom.cf_missing' }, 400],
      [{ entity: 'CUSTOM', moduleId: m.id, trigger: 'DATE_RELATIVE', triggerField: k(amount), triggerDays: 1 }, 400],
      [{ entity: 'CUSTOM', moduleId: m.id, conditions: [{ field: k(kind), op: 'EQUALS', value: '没有' }] }, 400],
      [{ entity: 'CUSTOM', moduleId: m.id, conditions: [{ field: k(amount), op: 'GTE', value: 'abc' }] }, 400],
      [{ entity: 'CUSTOM', moduleId: m.id, conditions: [{ field: k(stamped), op: 'EQUALS', value: 'yes' }] }, 400],
      [{ entity: 'CUSTOM', moduleId: m.id, conditions: [{ field: k(due), op: 'GTE', value: '2026/01/01' }] }, 400],
      [{ entity: 'CUSTOM', moduleId: m.id, actions: [{ type: 'UPDATE_FIELD', field: k(note), value: 'x' }] }, 400],
      [{ entity: 'CUSTOM', moduleId: m.id, actions: [{ type: 'UPDATE_FIELD', field: k(kind), value: '没有' }] }, 400],
      [{ entity: 'CUSTOM', moduleId: '00000000-0000-4000-8000-000000000000' }, 404],
    ];
    // 加标签不支持（标签 ID 无关紧要，先于引用检查拒绝）/ tags are unsupported (rejected before reference checks)
    bad.push([{ entity: 'CUSTOM', moduleId: m.id, actions: [{ type: 'ADD_TAG', tagId: '00000000-0000-4000-8000-000000000000' }] }, 400]);
    for (const [body, status] of bad) expect((await rule(body)).status, JSON.stringify(body)).toBe(status);
    // 经理可维护；销售不可 / managers maintain, sales cannot
    expect((await rule({ entity: 'CUSTOM', moduleId: m.id }, rep.token)).status).toBe(403);
    const ok = await rule({ entity: 'CUSTOM', moduleId: m.id, name: '合同规则', trigger: 'FIELD_CHANGE', triggerField: k(kind), conditions: [{ field: k(amount), op: 'GTE', value: '100' }, { field: k(stamped), op: 'EQUALS', value: 'true' }], actions: [{ type: 'UPDATE_FIELD', field: k(stamped), value: 'false' }] }, mgr.token);
    expect(ok.status).toBe(201);
    expect(ok.json).toMatchObject({ entity: 'CUSTOM', moduleId: m.id, module: { name: '合同' } });
    const log = await prisma.auditLog.findFirst({ where: { organizationId: a.org.id, action: 'workflow.create' } });
    expect(log!.changes).toMatchObject({ after: { entity: 'CUSTOM', moduleId: m.id } });
    // 模块与对象不可改；字段按模块复核 / module and entity are fixed; fields are re-checked
    const put = (body: object) => call(workflowItem.PATCH, { token: a.token, params: { id: ok.json.id }, method: 'PATCH', body: { name: '合同规则', entity: 'CUSTOM', moduleId: m.id, trigger: 'CREATE', triggerField: null, triggerDays: null, conditions: [], actions: [notify('x')], isActive: true, ...body } });
    expect((await put({ moduleId: other.id })).json.error.details).toEqual({ entity: ['immutable'] });
    expect((await put({ entity: 'LEAD', moduleId: null })).json.error.details).toEqual({ entity: ['immutable'] });
    expect((await put({ conditions: [{ field: 'custom.cf_missing', op: 'IS_EMPTY' }] })).status).toBe(400);
    expect((await put({})).status).toBe(200);
    // 列表按模块筛选 / list by module
    expect((await call(workflows.GET, { token: rep.token, query: { moduleId: m.id } })).json.items).toHaveLength(1);
    expect((await call(workflows.GET, { token: rep.token, query: { moduleId: other.id } })).json.items).toHaveLength(0);
    // 数据库约束兜底 / database checks
    await expect(prisma.workflowRule.update({ where: { id: ok.json.id }, data: { moduleId: null } })).rejects.toThrow();
    await expect(prisma.workflowRule.update({ where: { id: ok.json.id }, data: { trigger: 'INACTIVITY', triggerDays: 3 } })).rejects.toThrow();
  });
});

describe('module workflows R1 execution', () => {
  it('新建与字段变化触发，条件与动作 / create and field-change firing, conditions and actions', async () => {
    const { m, amount, kind, stamped, due, note, k } = await seedModule();
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '甲客户' } })).json;
    const hook = (await call(webhooks.POST, { token: a.token, body: { name: '钩子', url: 'https://example.com/hook' } })).json;
    const r1 = await rule({
      entity: 'CUSTOM',
      moduleId: m.id,
      name: '大额合同',
      conditions: [{ field: k(amount), op: 'GTE', value: '1000' }, { field: k(kind), op: 'EQUALS', value: '年度' }, { field: 'accountId', op: 'NOT_EMPTY' }, { field: k(due), op: 'GTE', value: '2026-01-01' }, { field: k(note), op: 'CONTAINS', value: '加急' }],
      actions: [{ type: 'UPDATE_FIELD', field: k(stamped), value: 'true' }, { type: 'ASSIGN_OWNER', userId: rep.user.id }, { type: 'CREATE_TASK', subject: '审核合同', dueInDays: 2, assignTo: 'OWNER' }, notify('大额合同'), { type: 'WEBHOOK', webhookId: hook.id }],
    });
    expect(r1.status, JSON.stringify(r1.json)).toBe(201);
    // 条件不满足：不执行 / conditions fail
    const small = (await newRecord({ moduleId: m.id, accountId: acc.id, custom: { [amount.key]: '500', [kind.key]: '年度', [due.key]: '2026-06-30', [note.key]: '加急' } })).json;
    expect(await notes(small.id)).toHaveLength(0);
    // 条件满足：五个动作 / conditions hold: five actions
    const big = await newRecord({ moduleId: m.id, accountId: acc.id, custom: { [amount.key]: '5000', [kind.key]: '年度', [due.key]: '2026-06-30', [note.key]: '请加急处理' } });
    expect(big.status).toBe(201);
    // 返回工作流执行后的记录 / the response reflects workflow changes
    expect(big.json).toMatchObject({ ownerId: rep.user.id, values: { [stamped.key]: true } });
    expect((await values(big.json.id))[stamped.key]).toBe(true);
    const task = await prisma.activity.findFirstOrThrow({ where: { organizationId: a.org.id, subject: '审核合同' } });
    expect(task).toMatchObject({ accountId: acc.id, ownerId: rep.user.id });
    const n = await notes(big.json.id);
    expect(n).toEqual([expect.objectContaining({ userId: rep.user.id, title: '大额合同 · 记录' })]);
    // 通知列表带模块 ID，可打开记录 / notifications carry the module id to open the record
    const list = (await call(notificationsRoute.GET, { token: rep.token })).json.items;
    expect(list.find((x: { customRecord: { id: string } | null }) => x.customRecord?.id === big.json.id).customRecord).toEqual({ id: big.json.id, moduleId: m.id });
    const delivery = await prisma.webhookDelivery.findFirstOrThrow({ where: { webhookId: hook.id } });
    const payload = (delivery.payload as { data: { entity: string; record: Record<string, unknown> } }).data;
    expect(payload.entity).toBe('CUSTOM');
    expect(payload.record).toMatchObject({ id: big.json.id, moduleId: m.id, ownerId: rep.user.id, accountId: acc.id, [k(amount)]: '5000', [k(kind)]: '年度', [k(stamped)]: 'true', [k(due)]: '2026-06-30' });
    // Webhook 不含文本类字段 / webhook payloads exclude text-like fields
    expect(payload.record[k(note)]).toBeUndefined();
    const run = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: a.org.id, action: 'workflow.run' } });
    expect(run.changes).toMatchObject({ entity: 'CUSTOM', recordId: big.json.id, actions: [`UPDATE_FIELD ${k(stamped)}=true`, 'ASSIGN_OWNER', 'CREATE_TASK', 'NOTIFY', 'WEBHOOK'] });
    // 更新字段与指派各在记录上写一条审计 / the field update and the assignment are each audited on the record
    const upd = await prisma.auditLog.findMany({ where: { organizationId: a.org.id, action: 'customrecord.update', entityId: big.json.id, changes: { path: ['workflow'], equals: '大额合同' } }, orderBy: { createdAt: 'asc' } });
    expect(upd.map((x) => x.changes)).toEqual([expect.objectContaining({ fields: { [k(stamped)]: [null, 'true'] } }), expect.objectContaining({ fields: { ownerId: [a.user.id, rep.user.id] } })]);
    // 没有关联客户：任务不关联任何记录 / no account: the task has no link
    await rule({ entity: 'CUSTOM', moduleId: m.id, name: '任务', actions: [{ type: 'CREATE_TASK', subject: '无客户任务', dueInDays: 0, assignTo: 'OWNER' }] });
    await newRecord({ moduleId: m.id });
    expect(await prisma.activity.findFirstOrThrow({ where: { subject: '无客户任务' } })).toMatchObject({ accountId: null, leadId: null, dealId: null });
  });

  it('编辑与字段变化、只触发本模块、字段停用、模块停用 / edits, module scope, inactive field and module', async () => {
    const { m, kind, stamped, k } = await seedModule();
    const other = (await call(modules.POST, { token: a.token, body: { name: '设备' } })).json;
    await rule({ entity: 'CUSTOM', moduleId: m.id, name: '类型变化', trigger: 'FIELD_CHANGE', triggerField: k(kind), actions: [notify('类型变化')] });
    await rule({ entity: 'CUSTOM', moduleId: m.id, name: '负责人变化', trigger: 'FIELD_CHANGE', triggerField: 'ownerId', actions: [notify('换负责人')] });
    await rule({ entity: 'CUSTOM', moduleId: m.id, name: '编辑', trigger: 'UPDATE', conditions: [{ field: k(stamped), op: 'EQUALS', value: 'true' }], actions: [notify('已盖章的合同被修改')] });
    await rule({ entity: 'CUSTOM', moduleId: other.id, name: '设备规则', actions: [notify('设备')] });
    const r = (await newRecord({ moduleId: m.id, ownerId: rep.user.id, custom: { [kind.key]: '年度' } })).json;
    expect(await notes(r.id)).toHaveLength(0);
    // 改名：编辑规则条件不满足（未盖章）/ rename: the edit rule's condition fails
    await patchRecord(r.id, { name: '改名' });
    expect(await notes(r.id)).toHaveLength(0);
    // 盖章：编辑规则触发 / stamping fires the edit rule
    await patchRecord(r.id, { custom: { [kind.key]: '年度', [stamped.key]: true } });
    expect((await notes(r.id)).map((x) => x.title)).toEqual(['已盖章的合同被修改 · 改名']);
    // 类型变化 + 编辑 / kind change fires both
    await patchRecord(r.id, { custom: { [kind.key]: '单次', [stamped.key]: true } });
    expect((await notes(r.id)).map((x) => x.title.split(' · ')[0]).sort()).toEqual(['已盖章的合同被修改', '已盖章的合同被修改', '类型变化'].sort());
    // 换负责人 / owner change
    await patchRecord(r.id, { ownerId: mgr.user.id });
    expect((await notes(r.id)).filter((x) => x.title.startsWith('换负责人'))).toHaveLength(1);
    // 其他模块的规则不触发本模块 / another module's rule never fires here
    expect((await notes(r.id)).some((x) => x.title.startsWith('设备'))).toBe(false);
    const eq = (await newRecord({ moduleId: other.id })).json;
    expect((await notes(eq.id)).map((x) => x.title)).toEqual(['设备 · 记录']);
    // 字段停用：引用它的条件不成立 / an inactive field makes its condition fail
    const before = (await notes(r.id)).length;
    await call(fieldItem.PATCH, { token: a.token, params: { id: stamped.id }, body: { isActive: false }, method: 'PATCH' });
    await patchRecord(r.id, { name: '再改名' });
    expect((await notes(r.id)).length).toBe(before);
    // 模块停用：不再执行（记录只读，直接写库模拟定时触发）/ inactive modules do not run
    await call(moduleItem.PATCH, { token: a.token, params: { id: other.id }, body: { isActive: false }, method: 'PATCH' });
    const runs = await prisma.auditLog.count({ where: { action: 'workflow.run' } });
    expect((await newRecord({ moduleId: other.id })).status).toBe(409);
    expect(await prisma.auditLog.count({ where: { action: 'workflow.run' } })).toBe(runs);
  });

  it('更新动作：字段停用或选项移除时跳过 / update actions skip gone fields and options', async () => {
    const { m, kind, stamped, k } = await seedModule();
    await rule({ entity: 'CUSTOM', moduleId: m.id, name: '设类型', actions: [{ type: 'UPDATE_FIELD', field: k(kind), value: '单次' }, { type: 'UPDATE_FIELD', field: k(stamped), value: 'false' }] });
    await call(fieldItem.PATCH, { token: a.token, params: { id: kind.id }, body: { options: ['年度'] }, method: 'PATCH' });
    await call(fieldItem.PATCH, { token: a.token, params: { id: stamped.id }, body: { isActive: false }, method: 'PATCH' });
    const r = (await newRecord({ moduleId: m.id })).json;
    expect(await values(r.id)).toEqual({});
    const run = await prisma.auditLog.findFirstOrThrow({ where: { action: 'workflow.run' } });
    expect(run.changes).toMatchObject({ actions: [], skipped: [`UPDATE_FIELD ${k(kind)}: field_inactive`, `UPDATE_FIELD ${k(stamped)}: field_inactive`] });
  });

  it('相对日期：模块日期字段与创建日 / relative dates on module date fields and creation', async () => {
    const { m, due, k } = await seedModule();
    const r1 = (await rule({ entity: 'CUSTOM', moduleId: m.id, name: '到期提醒', trigger: 'DATE_RELATIVE', triggerField: k(due), triggerDays: -3, actions: [notify('三天后到期')] })).json;
    const r2 = (await rule({ entity: 'CUSTOM', moduleId: m.id, name: '创建当天', trigger: 'DATE_RELATIVE', triggerField: 'createdAt', triggerDays: 0, actions: [notify('今天新建')] })).json;
    expect(r1.id && r2.id).toBeTruthy();
    await prisma.workflowRule.updateMany({ where: { organizationId: a.org.id }, data: { createdAt: new Date(Date.now() - 10 * DAY) } });
    const soon = (await newRecord({ moduleId: m.id, name: '三天后', custom: { [due.key]: day(3) } })).json;
    const later = (await newRecord({ moduleId: m.id, name: '十天后', custom: { [due.key]: day(10) } })).json;
    const none = (await newRecord({ moduleId: m.id, name: '无日期' })).json;
    // 不合法的旧值视为空 / malformed legacy values count as empty
    await prisma.$executeRaw`UPDATE custom_records SET "values" = jsonb_build_object(${due.key}::text, 'bad') WHERE id = ${none.id}::uuid`;
    const res = await sweepScheduledWorkflows({ organizationId: a.org.id });
    expect(res.failures).toEqual([]);
    expect((await notes(soon.id)).map((x) => x.title).sort()).toEqual(['三天后到期 · 三天后', '今天新建 · 三天后'].sort());
    expect((await notes(later.id)).map((x) => x.title)).toEqual(['今天新建 · 十天后']);
    expect((await notes(none.id)).map((x) => x.title)).toEqual(['今天新建 · 无日期']);
    // 只执行一次 / once only
    await sweepScheduledWorkflows({ organizationId: a.org.id });
    expect(await notes(soon.id)).toHaveLength(2);
    // 模块停用后跳过 / inactive modules are skipped
    await patchRecord(later.id, { custom: { [due.key]: day(3) } });
    await call(moduleItem.PATCH, { token: a.token, params: { id: m.id }, body: { isActive: false }, method: 'PATCH' });
    expect((await sweepScheduledWorkflows({ organizationId: a.org.id })).ran).toBe(0);
    expect(await notes(later.id)).toHaveLength(1);
  });
});
