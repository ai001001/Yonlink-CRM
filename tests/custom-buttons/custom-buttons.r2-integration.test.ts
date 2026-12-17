/**
 * 自定义按钮 第二轮：集成测试（字段权限隐藏的标准与自定义字段按空值生成，不泄露；停用的自定义字段按空值生成；自定义角色
 * 按其基础角色过滤；商机团队成员（只读）也能得到按钮；数据库兜底；演示数据只用保留域名）。
 * Custom buttons round 2: integration tests (fields hidden by field security, standard and custom, render empty and do
 * not leak; deactivated custom fields render empty; custom roles filter by their base role; deal team members
 * (read-only) get the buttons too; database guards; demo data uses reserved domains only).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { DEMO_ORG_NAME } from '../../prisma/demo-data';
import { seedDemo } from '../../prisma/seed-demo';
import * as accounts from '@/app/api/accounts/route';
import * as fieldItem from '@/app/api/custom-fields/[id]/route';
import * as fields from '@/app/api/custom-fields/route';
import * as render from '@/app/api/custom-buttons/render/route';
import * as route from '@/app/api/custom-buttons/route';
import * as team from '@/app/api/deals/[id]/team/route';
import * as deals from '@/app/api/deals/route';
import * as fieldPerms from '@/app/api/field-permissions/route';
import * as leads from '@/app/api/leads/route';
import * as roles from '@/app/api/roles/route';
import * as userItem from '@/app/api/admin/users/[id]/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const create = (body: object) => call(route.POST, { token: a.token, body: { entity: 'LEAD', label: '查询', urlTemplate: 'https://example.com/q', ...body } });
const links = async (entity: string, recordId: string, token: string) => (await call(render.GET, { token, query: { entity, recordId } })).json as { label: string; url: string }[];

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('custom buttons R2', () => {
  it('字段权限与停用字段 / field security and inactive fields', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const secret = (await call(fields.POST, { token: a.token, body: { entity: 'LEAD', label: '内部编号', type: 'TEXT' } })).json;
    const lead = (await call(leads.POST, { token: rep.token, body: { name: '王五', email: 'w@example.com', custom: { [secret.key]: 'S-001' } } })).json;
    await create({ urlTemplate: `https://example.com/q?n={{name}}&e={{email}}&s={{custom.${secret.key}}}` });
    expect((await links('LEAD', lead.id, rep.token))[0]!.url).toBe('https://example.com/q?n=%E7%8E%8B%E4%BA%94&e=w%40example.com&s=S-001');
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'LEAD', role: 'SALES', rules: { email: 'HIDDEN', [`custom.${secret.key}`]: 'HIDDEN' } }, method: 'PUT' });
    // 销售看不到的字段按空值生成 / hidden fields render empty for the rep
    expect((await links('LEAD', lead.id, rep.token))[0]!.url).toBe('https://example.com/q?n=%E7%8E%8B%E4%BA%94&e=&s=');
    // 管理员不受影响 / admins are unaffected
    expect((await links('LEAD', lead.id, a.token))[0]!.url).toContain('e=w%40example.com&s=S-001');
    // 停用自定义字段后按空值生成 / a deactivated custom field renders empty
    await call(fieldItem.PATCH, { token: a.token, params: { id: secret.id }, body: { isActive: false }, method: 'PATCH' });
    expect((await links('LEAD', lead.id, a.token))[0]!.url).toBe('https://example.com/q?n=%E7%8E%8B%E4%BA%94&e=w%40example.com&s=');
    // 停用后不能再在新模板中使用 / it can no longer be used in new templates
    expect((await create({ label: '新', urlTemplate: `https://example.com/{{custom.${secret.key}}}` })).json.error.details).toEqual({ urlTemplate: ['unknown_field'] });
  });

  it('自定义角色与商机团队 / custom roles and deal teams', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const role = (await call(roles.POST, { token: a.token, body: { name: '大客户代表', baseRole: 'SALES', permissions: ['record.create', 'record.update.own'] } })).json;
    await call(userItem.PATCH, { token: a.token, params: { id: rep.user.id }, body: { customRoleId: role.id }, method: 'PATCH' });
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
    const deal = (await call(deals.POST, { token: a.token, body: { name: '大单', accountId: acc.id } })).json;
    await create({ entity: 'DEAL', label: '销售可见', roles: ['SALES'], urlTemplate: 'https://example.com/d/{{id}}' });
    await create({ entity: 'DEAL', label: '经理可见', roles: ['MANAGER'] });
    // 看不到商机时 404 / 404 while the deal is not visible
    expect((await call(render.GET, { token: rep.token, query: { entity: 'DEAL', recordId: deal.id } })).status).toBe(404);
    // 加入团队后可以只读查看并得到按钮 / after joining the team the rep views it read-only and gets the button
    await call(team.PUT, { token: a.token, params: { id: deal.id }, body: { members: [{ userId: rep.user.id }] }, method: 'PUT' });
    expect((await links('DEAL', deal.id, rep.token)).map((b) => [b.label, b.url])).toEqual([['销售可见', `https://example.com/d/${deal.id}`]]);
  });

  it('数据库兜底与演示数据 / database guards and demo data', async () => {
    const base = { organizationId: a.org.id, label: 'X', urlTemplate: 'https://example.com' };
    await expect(prisma.customButton.create({ data: { ...base, entity: 'CONTACT' } })).rejects.toThrow();
    await expect(prisma.customButton.create({ data: { ...base, entity: 'LEAD', urlTemplate: 'javascript:alert(1)' } })).rejects.toThrow();
    await expect(prisma.customButton.create({ data: { ...base, entity: 'LEAD', label: ' X' } })).rejects.toThrow();
    await prisma.customButton.create({ data: { ...base, entity: 'LEAD' } });
    await expect(prisma.customButton.create({ data: { ...base, entity: 'LEAD', label: 'x' } })).rejects.toThrow();

    await seedDemo();
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const rows = await prisma.customButton.findMany({ where: { organizationId: org.id } });
    expect(rows.map((r) => [r.entity, r.label.startsWith('【演示】'), new URL(r.urlTemplate.replace(/\{\{[^}]+\}\}/g, '')).hostname])).toEqual([['ACCOUNT', true, 'example.com']]);
    await seedDemo({ reset: true });
    expect(await prisma.customButton.count({ where: { organizationId: org.id } })).toBe(1);
  });
});
