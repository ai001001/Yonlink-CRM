/**
 * 自定义模块工作流 第二轮：集成测试（销售新建记录触发以系统身份指派；工作流改动不再触发工作流；删除记录连带删除通知；
 * 删除模块连带删除规则；租户隔离；验证规则不能用于自定义模块（数据库约束）；通知链接指向模块页；演示规则：大额合同提醒）。
 * Custom module workflows round 2: integration tests.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as moduleFields from '@/app/api/custom-modules/[id]/fields/route';
import * as moduleItem from '@/app/api/custom-modules/[id]/route';
import * as modules from '@/app/api/custom-modules/route';
import * as recordItem from '@/app/api/custom-records/[id]/route';
import * as records from '@/app/api/custom-records/route';
import * as workflows from '@/app/api/workflows/route';
import { hashToken } from '@/server/auth';
import { prisma } from '@/server/db';
import { workflowCreateSchema } from '@/server/modules/workflows';
import { notificationHref, type AppNotification } from '@/lib/notifications';
import { randomBytes } from 'node:crypto';
import { DEMO_MODULE_WORKFLOW, DEMO_ORG_NAME, DEMO_USERS } from '../../prisma/demo-data';
import { seedDemo } from '../../prisma/seed-demo';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
let rep: Awaited<ReturnType<typeof addUser>>;
let mgr: Awaited<ReturnType<typeof addUser>>;

const notify = (message: string) => ({ type: 'NOTIFY', recipient: 'OWNER', message });
const rule = (body: object, token = a.token) => call(workflows.POST, { token, body: { name: '模块规则', trigger: 'CREATE', actions: [notify('提醒')], ...body } });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
  rep = await addUser(a.org.id, 'SALES', '销售');
  mgr = await addUser(a.org.id, 'MANAGER', '经理');
});

async function seedModule() {
  const m = (await call(modules.POST, { token: a.token, body: { name: '合同' } })).json;
  const kind = (await call(moduleFields.POST, { token: a.token, params: { id: m.id }, body: { label: '合同类型', type: 'PICKLIST', options: ['年度', '单次'] } })).json;
  return { m, kind, k: `custom.${kind.key}` };
}

describe('module workflows R2', () => {
  it('系统身份执行、不循环、删除连带 / system actions, no loops, cascades', async () => {
    const { m, kind, k } = await seedModule();
    // 销售新建的记录被指派给经理（销售本无指派权限，动作以系统身份执行）/ assignment runs as the system
    await rule({ entity: 'CUSTOM', moduleId: m.id, name: '指派经理', actions: [{ type: 'ASSIGN_OWNER', userId: mgr.user.id }, { type: 'UPDATE_FIELD', field: k, value: '年度' }] });
    // 字段变化规则：工作流做出的改动不会再触发 / changes made by workflows never trigger workflows
    await rule({ entity: 'CUSTOM', moduleId: m.id, name: '类型变化', trigger: 'FIELD_CHANGE', triggerField: k, actions: [notify('类型变化')] });
    const r = await call(records.POST, { token: rep.token, body: { moduleId: m.id, name: '销售的合同' } });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ ownerId: mgr.user.id, values: { [kind.key]: '年度' } });
    expect(await prisma.notification.count({ where: { customRecordId: r.json.id, type: 'WORKFLOW' } })).toBe(0);
    expect(await prisma.notification.count({ where: { userId: mgr.user.id, type: 'ASSIGNED', customRecordId: r.json.id } })).toBe(1);
    // 之后销售已看不到这条记录 / the rep no longer sees the record
    expect((await call(recordItem.GET, { token: rep.token, params: { id: r.json.id } })).status).toBe(404);
    // 用户手工改类型会触发 / a manual kind change fires
    await call(recordItem.PATCH, { token: mgr.token, params: { id: r.json.id }, body: { custom: { [kind.key]: '单次' } }, method: 'PATCH' });
    expect(await prisma.notification.count({ where: { customRecordId: r.json.id, type: 'WORKFLOW' } })).toBe(1);
    // 删除记录连带删除通知 / deleting the record deletes its notifications
    expect((await call(recordItem.DELETE, { token: a.token, params: { id: r.json.id }, method: 'DELETE' })).status).toBe(204);
    expect(await prisma.notification.count({ where: { customRecordId: r.json.id } })).toBe(0);
    // 删除模块（已无记录）连带删除规则 / deleting the module deletes its rules
    expect((await call(moduleItem.DELETE, { token: a.token, params: { id: m.id }, method: 'DELETE' })).status).toBe(204);
    expect(await prisma.workflowRule.count({ where: { organizationId: a.org.id } })).toBe(0);
  });

  it('租户隔离、验证规则约束、通知链接 / tenant isolation, validation-rule check, notification link', async () => {
    const { m } = await seedModule();
    const b = await createTenant('B');
    // 其他组织不能引用本组织的模块 / other organizations cannot reference this module
    expect((await rule({ entity: 'CUSTOM', moduleId: m.id }, b.token)).status).toBe(404);
    const mb = (await call(modules.POST, { token: b.token, body: { name: '合同' } })).json;
    await rule({ entity: 'CUSTOM', moduleId: mb.id, name: 'B 的规则' }, b.token);
    await rule({ entity: 'CUSTOM', moduleId: m.id, name: 'A 的规则' });
    const ra = (await call(records.POST, { token: a.token, body: { moduleId: m.id, name: 'A 记录' } })).json;
    const rb = (await call(records.POST, { token: b.token, body: { moduleId: mb.id, name: 'B 记录' } })).json;
    const titles = async (org: string) => (await prisma.notification.findMany({ where: { organizationId: org, type: 'WORKFLOW' } })).map((n) => n.title);
    expect(await titles(a.org.id)).toEqual(['提醒 · A 记录']);
    expect(await titles(b.org.id)).toEqual(['提醒 · B 记录']);
    expect((await call(workflows.GET, { token: b.token })).json.items.map((x: { name: string }) => x.name)).toEqual(['B 的规则']);
    // 验证规则不能使用自定义模块（数据库约束）/ validation rules cannot use custom modules (database check)
    await expect(prisma.validationRule.create({ data: { organizationId: a.org.id, name: 'x', entity: 'CUSTOM', require: [], message: 'x' } })).rejects.toThrow();
    // 通知链接带模块 ID / the notification link carries the module id
    const n = { customRecord: { id: ra.id, moduleId: m.id } } as unknown as AppNotification;
    expect(notificationHref(n)).toBe(`/modules?m=${m.id}&id=${ra.id}`);
    expect(rb.id).toBeTruthy();
  });

  it('演示规则：大额合同通知负责人 / demo rule notifies the owner of large contracts', async () => {
    await seedDemo({ reset: true });
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const r = await prisma.workflowRule.findFirstOrThrow({ where: { organizationId: org.id, name: DEMO_MODULE_WORKFLOW.name }, include: { module: true } });
    expect(r).toMatchObject({ entity: 'CUSTOM', trigger: 'CREATE', isActive: true, module: { name: DEMO_MODULE_WORKFLOW.module } });
    expect(workflowCreateSchema.safeParse({ name: r.name, entity: r.entity, moduleId: r.moduleId, trigger: r.trigger, conditions: r.conditions, actions: r.actions }).success).toBe(true);
    const fields = await prisma.customModuleField.findMany({ where: { moduleId: r.moduleId! } });
    const amountKey = fields.find((f) => f.label === DEMO_MODULE_WORKFLOW.amountField)!.key;
    const typeField = fields.find((f) => f.label === '合同类型')!;
    const sales1 = await prisma.user.findFirstOrThrow({ where: { organizationId: org.id, email: DEMO_USERS.find((d) => d.key === 'sales1')!.email } });
    const token = randomBytes(32).toString('base64url');
    await prisma.session.create({ data: { userId: sales1.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 3600_000) } });
    const make = (name: string, amount: string) => call(records.POST, { token, body: { moduleId: r.moduleId, name, custom: { [amountKey]: amount, [typeField.key]: (typeField.options as string[])[0] } } });
    const big = (await make('测试大额合同', '500000')).json;
    const small = (await make('测试小额合同', '1000')).json;
    const n = await prisma.notification.findMany({ where: { customRecordId: { in: [big.id, small.id] } } });
    expect(n).toEqual([expect.objectContaining({ userId: sales1.id, customRecordId: big.id, title: `${DEMO_MODULE_WORKFLOW.message} · 测试大额合同` })]);
  });
});
