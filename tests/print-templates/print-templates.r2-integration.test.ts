/**
 * 打印模板 第二轮：集成测试（自定义角色授予 printtemplate.manage 后可维护、撤销后不可；数据库兜底：每类一个默认、名称
 * 唯一、主题色格式；并发：同时设默认只留一个且都成功，同时新建不超过上限；演示数据）。
 * Print templates round 2: integration tests (a custom role granted printtemplate.manage can maintain, revoking
 * removes it; database guards: one default per type, unique names, colour format; concurrency: simultaneous defaults
 * leave one and both succeed, simultaneous creates stay within the limit; demo data).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { DEMO_ORG_NAME } from '../../prisma/demo-data';
import { seedDemo } from '../../prisma/seed-demo';
import * as one from '@/app/api/print-templates/[id]/route';
import * as route from '@/app/api/print-templates/route';
import * as roleItem from '@/app/api/roles/[id]/route';
import * as roles from '@/app/api/roles/route';
import * as userItem from '@/app/api/admin/users/[id]/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const create = (body: object, token = a.token) => call(route.POST, { token, body: { docType: 'QUOTE', ...body } });
const patch = (id: string, body: object, token = a.token) => call(one.PATCH, { token, params: { id }, body, method: 'PATCH' });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('print templates R2', () => {
  it('自定义角色 / custom roles', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const role = (await call(roles.POST, { token: a.token, body: { name: '单据专员', baseRole: 'SALES', permissions: ['record.create', 'record.update.own', 'printtemplate.manage'] } })).json;
    expect(role.permissions).toContain('printtemplate.manage');
    expect((await call(userItem.PATCH, { token: a.token, params: { id: rep.user.id }, body: { customRoleId: role.id }, method: 'PATCH' })).status).toBe(200);
    expect((await create({ name: '专员的' }, rep.token)).status).toBe(201);
    // 撤销后立即失效 / revoking applies at once
    await call(roleItem.PATCH, { token: a.token, params: { id: role.id }, body: { permissions: ['record.create', 'record.update.own'] }, method: 'PATCH' });
    expect((await create({ name: '再建' }, rep.token)).status).toBe(403);
  });

  it('数据库兜底 / database guards', async () => {
    const base = { organizationId: a.org.id, docType: 'QUOTE' as const };
    await prisma.printTemplate.create({ data: { ...base, name: 'A', isDefault: true } });
    await expect(prisma.printTemplate.create({ data: { ...base, name: 'B', isDefault: true } })).rejects.toThrow();
    await expect(prisma.printTemplate.create({ data: { ...base, name: 'a' } })).rejects.toThrow();
    await expect(prisma.printTemplate.create({ data: { ...base, name: 'C', accentColor: 'red;x' } })).rejects.toThrow();
    await expect(prisma.printTemplate.create({ data: { ...base, name: ' D' } })).rejects.toThrow();
    await expect(prisma.printTemplate.create({ data: { ...base, name: 'E', title: '' } })).rejects.toThrow();
    // 不同类型可同名、各有默认 / same name and own default across types
    await prisma.printTemplate.create({ data: { ...base, docType: 'INVOICE', name: 'A', isDefault: true } });
  });

  it('并发 / concurrency', async () => {
    const ids = await Promise.all(['一', '二', '三', '四'].map(async (n) => (await create({ name: n })).json.id as string));
    const results = await Promise.all(ids.map((id) => patch(id, { isDefault: true })));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(await prisma.printTemplate.count({ where: { organizationId: a.org.id, isDefault: true } })).toBe(1);
    // 同时新建：不超过 10 个 / simultaneous creates stay within 10
    const made = await Promise.all(Array.from({ length: 9 }, (_, i) => create({ name: `并发${i}` })));
    expect(made.filter((r) => r.status === 201)).toHaveLength(6);
    expect(made.filter((r) => r.status === 409)).toHaveLength(3);
    expect(await prisma.printTemplate.count({ where: { organizationId: a.org.id, docType: 'QUOTE' } })).toBe(10);
  });

  it('演示数据 / demo data', async () => {
    await seedDemo();
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const rows = await prisma.printTemplate.findMany({ where: { organizationId: org.id } });
    expect(rows.map((r) => [r.docType, r.isDefault, r.name.startsWith('【演示】'), r.header?.startsWith('【演示】'), r.footer?.startsWith('【演示】')])).toEqual([['QUOTE', true, true, true, true]]);
    // 重建后仍只有一个 / still one after a reset
    await seedDemo({ reset: true });
    expect(await prisma.printTemplate.count({ where: { organizationId: org.id } })).toBe(1);
  });
});
