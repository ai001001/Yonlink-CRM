/**
 * 角色层级与记录共享 第二轮：集成测试（共享记录的关联数据：备注、附件列表、标签、产品明细、报价单、时间线、全局搜索、导出、
 * 自定义报表；只读共享不能写入关联数据，读写共享可以；没有“编辑自己记录”权限的角色即使读写共享也不能编辑；字段权限
 * 仍然生效；统计报表不含共享记录；没有指派权限时不能借编辑接管下属或共享的记录；API 密钥；跨组织隔离；并发设置汇报关系
 * 不会成环；规则上限；演示数据）。
 * Role hierarchy and record sharing round 2: integration tests.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accountItem from '@/app/api/accounts/[id]/route';
import * as accountTags from '@/app/api/accounts/[id]/tags/route';
import * as accountExport from '@/app/api/accounts/export/route';
import * as accounts from '@/app/api/accounts/route';
import * as userItem from '@/app/api/admin/users/[id]/route';
import * as apiKeys from '@/app/api/api-keys/route';
import * as attachments from '@/app/api/attachments/route';
import * as preview from '@/app/api/custom-reports/run/route';
import * as dealItems from '@/app/api/deals/[id]/items/route';
import * as dealItem from '@/app/api/deals/[id]/route';
import * as deals from '@/app/api/deals/route';
import * as fieldPerms from '@/app/api/field-permissions/route';
import * as leadItem from '@/app/api/leads/[id]/route';
import * as leads from '@/app/api/leads/route';
import * as notes from '@/app/api/notes/route';
import * as products from '@/app/api/products/route';
import * as quotes from '@/app/api/quotes/route';
import * as salesReport from '@/app/api/reports/sales/route';
import * as roles from '@/app/api/roles/route';
import * as search from '@/app/api/search/route';
import * as sharingItem from '@/app/api/sharing-rules/[id]/route';
import * as sharing from '@/app/api/sharing-rules/route';
import * as tags from '@/app/api/tags/route';
import * as timeline from '@/app/api/timeline/route';
import { prisma } from '@/server/db';
import { parseCsv } from '@/server/csv';
import { MAX_SHARING_RULES } from '@/server/modules/sharing-rules';
import { DEMO_ORG_NAME, DEMO_SHARING } from '../../prisma/demo-data';
import { seedDemo } from '../../prisma/seed-demo';
import { addUser, call, createTenant, resetDb } from '../helpers';

type U = Awaited<ReturnType<typeof addUser>>;
let a: Awaited<ReturnType<typeof createTenant>>;
let owner: U;
let reader: U;
let viewer: U;

const rule = (body: object) => call(sharing.POST, { token: a.token, body: { name: '共享', sourceUserId: owner.user.id, targetUserId: reader.user.id, ...body } }).then((r) => r.json as { id: string });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
  owner = await addUser(a.org.id, 'SALES', '负责人');
  reader = await addUser(a.org.id, 'SALES', '共享对象');
  viewer = await addUser(a.org.id, 'READONLY', '只读');
});

describe('sharing R2 related data', () => {
  it('共享客户与商机的关联数据：只读能看不能写，读写可以 / related data of shared records', async () => {
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '共享客户', phone: '010-8888', ownerId: owner.user.id } })).json;
    const deal = (await call(deals.POST, { token: a.token, body: { name: '共享商机', accountId: acc.id, ownerId: owner.user.id } })).json;
    await call(notes.POST, { token: a.token, body: { accountId: acc.id, content: '负责人的备注' } });
    const product = (await call(products.POST, { token: a.token, body: { sku: 'S-1', name: '产品', unitPrice: '100' } })).json;
    await call(dealItems.POST, { token: a.token, params: { id: deal.id }, body: { productId: product.id, quantity: '1' } });
    const tag = (await call(tags.POST, { token: a.token, body: { name: '重点' } })).json;
    const accRule = await rule({ entity: 'ACCOUNT' });
    const dealRule = await rule({ entity: 'DEAL' });
    // 只读：可看 / read-only: visible
    expect((await call(notes.GET, { token: reader.token, query: { accountId: acc.id } })).json.items.map((n: { content: string }) => n.content)).toEqual(['负责人的备注']);
    expect((await call(attachments.GET, { token: reader.token, query: { accountId: acc.id } })).status).toBe(200);
    expect((await call(dealItems.GET, { token: reader.token, params: { id: deal.id } })).status).toBe(200);
    const tl = (await call(timeline.GET, { token: reader.token, query: { entity: 'account', id: acc.id } })).json.items as { kind: string }[];
    expect(tl.some((i) => i.kind === 'note')).toBe(true);
    const found = (await call(search.GET, { token: reader.token, query: { q: '共享' } })).json;
    expect(found.accounts.map((x: { name: string }) => x.name)).toEqual(['共享客户']);
    expect(found.deals.map((x: { name: string }) => x.name)).toEqual(['共享商机']);
    // 只读：不能写入关联数据 / read-only: no writes to related data
    expect((await call(notes.POST, { token: reader.token, body: { accountId: acc.id, content: '我加的' } })).status).toBe(403);
    expect((await call(accountTags.PUT, { token: reader.token, params: { id: acc.id }, body: { tagIds: [tag.id] }, method: 'PUT' })).status).toBe(403);
    expect((await call(dealItems.POST, { token: reader.token, params: { id: deal.id }, body: { productId: product.id, quantity: '1' } })).status).toBe(403);
    expect((await call(quotes.POST, { token: reader.token, body: { dealId: deal.id } })).status).toBe(403);
    // 读写：可以 / read/write: allowed
    const rw = (id: string, entity: string) => call(sharingItem.PATCH, { token: a.token, params: { id }, body: { name: '共享', entity, sourceUserId: owner.user.id, targetUserId: reader.user.id, access: 'READ_WRITE', isActive: true }, method: 'PATCH' });
    await rw(accRule.id, 'ACCOUNT');
    await rw(dealRule.id, 'DEAL');
    expect((await call(notes.POST, { token: reader.token, body: { accountId: acc.id, content: '我加的' } })).status).toBe(201);
    expect((await call(accountTags.PUT, { token: reader.token, params: { id: acc.id }, body: { tagIds: [tag.id] }, method: 'PUT' })).status).toBe(200);
    expect((await call(quotes.POST, { token: reader.token, body: { dealId: deal.id } })).status).toBe(201);
    // 删除与改负责人仍需各自的权限 / deleting and reassigning still need their own permissions
    expect((await call(accountItem.DELETE, { token: reader.token, params: { id: acc.id }, method: 'DELETE' })).status).toBe(403);
    expect((await call(dealItem.PATCH, { token: reader.token, params: { id: deal.id }, body: { ownerId: reader.user.id }, method: 'PATCH' })).status).toBe(403);
    // 统计报表不含共享记录 / aggregate reports exclude shared records
    expect((await call(salesReport.GET, { token: reader.token })).json.owners).toEqual([]);
  });

  it('导出、自定义报表、字段权限与只读角色 / export, custom reports, field permissions and read-only roles', async () => {
    await call(accounts.POST, { token: a.token, body: { name: '共享客户', phone: '010-7777', ownerId: owner.user.id } });
    await call(accounts.POST, { token: a.token, body: { name: '未共享客户', ownerId: viewer.user.id } });
    await rule({ entity: 'ACCOUNT' });
    const mgr = await addUser(a.org.id, 'MANAGER', '经理');
    // 导出（经理有导出权限且看全部；共享对象导出需要导出权限）/ export needs data.export, so check via a custom role
    const exporter = (await call(roles.POST, { token: a.token, body: { name: '可导出销售', baseRole: 'SALES', permissions: ['record.create', 'record.update.own', 'data.export'] } })).json;
    await call(userItem.PATCH, { token: a.token, params: { id: reader.user.id }, body: { customRoleId: exporter.id }, method: 'PATCH' });
    const res = await accountExport.GET(new Request('http://localhost/x', { headers: { authorization: `Bearer ${reader.token}` } }), { params: Promise.resolve({}) });
    const rows = parseCsv(await res.text());
    expect(rows.slice(1).map((r) => r[0])).toEqual(['共享客户']);
    const report = await call(preview.POST, { token: reader.token, body: { entity: 'ACCOUNT', columns: ['name'] } });
    expect(report.json.rows.map((r: { values: { name: string } }) => r.values.name)).toEqual(['共享客户']);
    // 字段权限对共享记录同样生效 / field permissions still apply to shared records
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'ACCOUNT', customRoleId: exporter.id, rules: { phone: 'HIDDEN' } }, method: 'PUT' });
    const item = (await call(accounts.GET, { token: reader.token })).json.items[0];
    expect(item.name).toBe('共享客户');
    expect(item).not.toHaveProperty('phone');
    // 只读角色：读写共享也不能编辑（没有编辑自己记录的权限）/ read-only roles cannot edit even with read/write sharing
    const target = (await call(accounts.POST, { token: a.token, body: { name: '给只读的', ownerId: owner.user.id } })).json;
    await call(sharing.POST, { token: a.token, body: { name: '读写给只读', entity: 'ACCOUNT', sourceUserId: owner.user.id, targetRole: 'READONLY', access: 'READ_WRITE' } });
    expect((await call(accountItem.PATCH, { token: viewer.token, params: { id: target.id }, body: { website: 'https://x.example' }, method: 'PATCH' })).status).toBe(403);
    expect((await call(accountItem.PATCH, { token: mgr.token, params: { id: target.id }, body: { website: 'https://x.example' }, method: 'PATCH' })).status).toBe(200);
  });
});

describe('sharing R2 isolation, keys, concurrency and limits', () => {
  it('API 密钥、跨组织、规则上限 / API keys, tenants, the rule cap', async () => {
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '共享客户', ownerId: owner.user.id } })).json;
    await rule({ entity: 'ACCOUNT' });
    const key = (await call(apiKeys.POST, { token: a.token, body: { name: '集成', userId: reader.user.id } })).json.key as string;
    expect((await call(accountItem.GET, { token: key, params: { id: acc.id } })).status).toBe(200);
    // 其他组织：看不到规则与记录，不能引用本组织用户 / other tenants see neither rules nor records
    const b = await createTenant('B');
    const bSales = await addUser(b.org.id, 'SALES', 'B销售');
    expect((await call(sharing.GET, { token: b.token })).json.items).toEqual([]);
    expect((await call(accountItem.GET, { token: bSales.token, params: { id: acc.id } })).status).toBe(404);
    expect((await call(sharing.POST, { token: b.token, body: { name: '跨组织', entity: 'ACCOUNT', sourceUserId: owner.user.id, targetUserId: bSales.user.id } })).json.error.details).toEqual({ sourceUserId: ['not_found'] });
    expect((await call(sharingItem.DELETE, { token: b.token, params: { id: (await prisma.sharingRule.findFirstOrThrow()).id }, method: 'DELETE' })).status).toBe(404);
    // 上限 / cap
    await prisma.sharingRule.createMany({ data: Array.from({ length: MAX_SHARING_RULES - 1 }, (_, i) => ({ organizationId: a.org.id, name: `批量${i}`, entity: 'LEAD' as const, sourceRole: 'SALES' as const, targetRole: 'SALES' as const, isActive: false })) });
    const over = await call(sharing.POST, { token: a.token, body: { name: '超出', entity: 'LEAD', sourceRole: 'SALES', targetRole: 'SALES' } });
    expect(over.json.error.details).toEqual({ name: ['limit_reached'] });
  });

  it('并发互设上级不会成环（重复 5 轮）/ concurrent opposite reporting lines never form a cycle (5 rounds)', async () => {
    for (let i = 0; i < 5; i++) {
      await prisma.user.updateMany({ where: { organizationId: a.org.id }, data: { reportsToId: null } });
      const [x, y] = await Promise.all([
        call(userItem.PATCH, { token: a.token, params: { id: owner.user.id }, body: { reportsToId: reader.user.id }, method: 'PATCH' }),
        call(userItem.PATCH, { token: a.token, params: { id: reader.user.id }, body: { reportsToId: owner.user.id }, method: 'PATCH' }),
      ]);
      expect([x.status, y.status].sort()).toEqual([200, 400]);
      expect([x, y].find((r) => r.status === 400)!.json.error.details).toEqual({ reportsToId: ['cycle'] });
      const rows = await prisma.user.findMany({ where: { id: { in: [owner.user.id, reader.user.id] } }, select: { reportsToId: true } });
      expect(rows.filter((r) => r.reportsToId).length).toBe(1);
    }
  });
});

describe('sharing R2 owner changes', () => {
  it('没有指派权限时，编辑下属或共享的记录不能改负责人 / without owner.assign, edits cannot take over reports\u2019 or shared records', async () => {
    await call(userItem.PATCH, { token: a.token, params: { id: reader.user.id }, body: { reportsToId: owner.user.id }, method: 'PATCH' });
    const lead = (await call(leads.POST, { token: a.token, body: { name: '下属的线索', ownerId: reader.user.id } })).json;
    const take = await call(leadItem.PATCH, { token: owner.token, params: { id: lead.id }, body: { ownerId: owner.user.id }, method: 'PATCH' });
    expect(take.status).toBe(403);
    expect(take.json.error.details).toEqual({ ownerId: ['owner.assign required'] });
    // 负责人不变（表单原样提交）可以 / an unchanged owner (forms resend it) is fine
    expect((await call(leadItem.PATCH, { token: owner.token, params: { id: lead.id }, body: { ownerId: reader.user.id, company: '上级改的' }, method: 'PATCH' })).status).toBe(200);
    // 新建仍可设为自己 / creating for oneself still works
    expect((await call(leads.POST, { token: owner.token, body: { name: '自己的', ownerId: owner.user.id } })).status).toBe(201);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).ownerId).toBe(reader.user.id);
  });
});

describe('sharing R2 demo data', () => {
  it('演示汇报关系与停用的共享规则，重置后不重复 / demo reporting lines and the inactive rule; resets do not duplicate', async () => {
    await seedDemo();
    await seedDemo({ reset: true });
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const people = await prisma.user.findMany({ where: { organizationId: org.id, isDemo: true }, select: { name: true, reportsTo: { select: { name: true } } } });
    const bossOf = Object.fromEntries(people.map((p) => [p.name, p.reportsTo?.name ?? null]));
    expect(bossOf).toMatchObject({ 林管理: null, 郑经理: '林管理', 王芳: '郑经理', 陈静: '郑经理', 周会计: null });
    const rules = await prisma.sharingRule.findMany({ where: { organizationId: org.id } });
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ name: DEMO_SHARING.name, isActive: false });
    expect(rules[0]!.name).toContain('【演示】');
  });
});
