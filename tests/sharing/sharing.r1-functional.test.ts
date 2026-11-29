/**
 * 角色层级与记录共享 第一轮：功能测试（汇报上级：设置、审计、自己/成环/不存在/停用/跨组织被拒绝、数据库触发器兜底；
 * 可见范围：上级看到并能编辑直接与间接下属的记录，下属看不到上级的，修改汇报关系立即生效，统计报表按团队；
 * 共享规则：维护与校验、只读共享可看不可改、读写共享可改、按模块区分、来源用户含下属、按角色共享、停用与删除后失效）。
 * Role hierarchy and record sharing round 1: functional tests.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accountContacts from '@/app/api/accounts/[id]/contacts/route';
import * as accountItem from '@/app/api/accounts/[id]/route';
import * as accounts from '@/app/api/accounts/route';
import * as userItem from '@/app/api/admin/users/[id]/route';
import * as users from '@/app/api/admin/users/route';
import * as contacts from '@/app/api/contacts/route';
import * as dealItem from '@/app/api/deals/[id]/route';
import * as deals from '@/app/api/deals/route';
import * as leadItem from '@/app/api/leads/[id]/route';
import * as leads from '@/app/api/leads/route';
import * as salesReport from '@/app/api/reports/sales/route';
import * as sharingItem from '@/app/api/sharing-rules/[id]/route';
import * as sharing from '@/app/api/sharing-rules/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

type U = Awaited<ReturnType<typeof addUser>>;
let a: Awaited<ReturnType<typeof createTenant>>;
let boss: U;
let rep1: U;
let rep2: U;
let other: U;

const setBoss = (id: string, reportsToId: string | null, token = a.token) => call(userItem.PATCH, { token, params: { id }, body: { reportsToId }, method: 'PATCH' });
const newLead = (owner: U, name: string) => call(leads.POST, { token: a.token, body: { name, ownerId: owner.user.id } }).then((r) => r.json as { id: string });
const newAccount = (owner: U, name: string) => call(accounts.POST, { token: a.token, body: { name, ownerId: owner.user.id } }).then((r) => r.json as { id: string });
const leadNames = async (who: U) => ((await call(leads.GET, { token: who.token })).json.items as { name: string }[]).map((l) => l.name).sort();
const accountNames = async (who: U) => ((await call(accounts.GET, { token: who.token })).json.items as { name: string }[]).map((l) => l.name).sort();
const newRule = (body: object, token = a.token) => call(sharing.POST, { token, body: { name: '共享', entity: 'ACCOUNT', ...body } });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
  boss = await addUser(a.org.id, 'SALES', '组长');
  rep1 = await addUser(a.org.id, 'SALES', '代表一');
  rep2 = await addUser(a.org.id, 'SALES', '代表二');
  other = await addUser(a.org.id, 'SALES', '其他');
});

describe('sharing R1 reporting lines', () => {
  it('设置、审计与校验 / set, audit and validate', async () => {
    const r = await setBoss(rep1.user.id, boss.user.id);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ reportsToId: boss.user.id, reportsTo: { id: boss.user.id, name: boss.user.name } });
    expect((await setBoss(rep2.user.id, rep1.user.id)).status).toBe(200);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: a.org.id, action: 'user.update', entityId: rep1.user.id } });
    expect(log.changes).toMatchObject({ fields: { reportsToId: [null, boss.user.id] } });
    const list = (await call(users.GET, { token: a.token })).json.items as { id: string; reportsTo: { name: string } | null }[];
    expect(list.find((u) => u.id === rep2.user.id)!.reportsTo!.name).toBe(rep1.user.name);
    // 新建时指定 / set on create
    const created = await call(users.POST, { token: a.token, body: { name: '新人', email: 'newbie@yonlink.test', role: 'SALES', password: 'Passw0rd!long', reportsToId: rep2.user.id } });
    expect(created.status).toBe(201);
    expect(created.json.reportsToId).toBe(rep2.user.id);
    // 拒绝：自己、成环（直接与间接）、不存在、停用、其他组织 / refused: self, cycles, unknown, inactive, other organizations
    const err = async (id: string, to: string) => (await setBoss(id, to)).json.error.details;
    expect(await err(boss.user.id, boss.user.id)).toEqual({ reportsToId: ['self'] });
    expect(await err(boss.user.id, rep1.user.id)).toEqual({ reportsToId: ['cycle'] });
    expect(await err(boss.user.id, rep2.user.id)).toEqual({ reportsToId: ['cycle'] });
    expect(await err(boss.user.id, '00000000-0000-4000-8000-000000000000')).toEqual({ reportsToId: ['not_found'] });
    await call(userItem.PATCH, { token: a.token, params: { id: other.user.id }, body: { isActive: false }, method: 'PATCH' });
    expect(await err(boss.user.id, other.user.id)).toEqual({ reportsToId: ['inactive'] });
    const b = await createTenant('B');
    expect(await err(boss.user.id, b.user.id)).toEqual({ reportsToId: ['not_found'] });
    expect((await setBoss(rep1.user.id, boss.user.id, rep1.token)).status).toBe(403);
    // 数据库触发器兜底：直接写入成环被拒绝 / the trigger refuses a cycle written directly
    await expect(prisma.user.update({ where: { id: boss.user.id }, data: { reportsToId: rep2.user.id } })).rejects.toThrow(/reporting line cycle/);
    await expect(prisma.user.update({ where: { id: boss.user.id }, data: { reportsToId: boss.user.id } })).rejects.toThrow(/reporting line cycle/);
    // 清除 / clear
    expect((await setBoss(rep2.user.id, null)).json.reportsToId).toBeNull();
  });

  it('上级看到并能编辑下属的记录，修改立即生效 / superiors see and edit their reports’ records; changes apply immediately', async () => {
    await setBoss(rep1.user.id, boss.user.id);
    await setBoss(rep2.user.id, rep1.user.id);
    const [lb, l1, l2, lo] = [await newLead(boss, '组长线索'), await newLead(rep1, '一的线索'), await newLead(rep2, '二的线索'), await newLead(other, '其他线索')];
    expect(await leadNames(boss)).toEqual(['一的线索', '二的线索', '组长线索']);
    expect(await leadNames(rep1)).toEqual(['一的线索', '二的线索']);
    expect(await leadNames(rep2)).toEqual(['二的线索']);
    expect((await call(leadItem.GET, { token: boss.token, params: { id: l2.id } })).status).toBe(200);
    expect((await call(leadItem.GET, { token: boss.token, params: { id: lo.id } })).status).toBe(404);
    expect((await call(leadItem.GET, { token: rep2.token, params: { id: lb.id } })).status).toBe(404);
    expect((await call(leadItem.PATCH, { token: boss.token, params: { id: l2.id }, body: { company: '组长改的' }, method: 'PATCH' })).status).toBe(200);
    expect((await call(leadItem.PATCH, { token: rep1.token, params: { id: lb.id }, body: { company: 'x' }, method: 'PATCH' })).status).toBe(404);
    // 客户、商机、联系人同样 / accounts, deals and contacts likewise
    const acc = await newAccount(rep2, '二的客户');
    await newAccount(other, '其他客户');
    await call(accountContacts.POST, { token: a.token, params: { id: acc.id }, body: { name: '二的联系人' } });
    const deal = (await call(deals.POST, { token: a.token, body: { name: '二的商机', accountId: acc.id, ownerId: rep2.user.id } })).json;
    expect(await accountNames(boss)).toEqual(['二的客户']);
    expect((await call(contacts.GET, { token: boss.token })).json.items.map((c: { name: string }) => c.name)).toEqual(['二的联系人']);
    expect((await call(dealItem.PATCH, { token: boss.token, params: { id: deal.id }, body: { description: '组长改的' }, method: 'PATCH' })).status).toBe(200);
    // 统计报表按团队 / aggregate reports follow the team
    const owners = (await call(salesReport.GET, { token: boss.token })).json.owners as { ownerId: string }[];
    expect(owners.map((o) => o.ownerId)).toEqual([rep2.user.id]);
    // 解除汇报关系后立即失去访问 / removing the line revokes access at once
    await setBoss(rep1.user.id, null);
    expect(await leadNames(boss)).toEqual(['组长线索']);
    expect((await call(leadItem.GET, { token: boss.token, params: { id: l1.id } })).status).toBe(404);
    expect(await leadNames(rep1)).toEqual(['一的线索', '二的线索']);
  });
});

describe('sharing R1 rules', () => {
  it('维护、校验与审计 / maintenance, validation and audit', async () => {
    const r = await newRule({ sourceUserId: other.user.id, targetUserId: rep1.user.id });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ entity: 'ACCOUNT', access: 'READ', isActive: true, sourceRole: null, targetRole: null, sourceUser: { name: other.user.name }, targetUser: { name: rep1.user.name } });
    const bad: [object, string][] = [
      [{ targetUserId: rep1.user.id }, 'sourceUserId'],
      [{ sourceUserId: other.user.id, sourceRole: 'SALES', targetUserId: rep1.user.id }, 'sourceUserId'],
      [{ sourceUserId: other.user.id }, 'targetUserId'],
      [{ sourceUserId: other.user.id, targetRole: 'ADMIN' }, 'targetRole'],
      [{ sourceUserId: other.user.id, targetUserId: other.user.id }, 'targetUserId'],
      [{ sourceUserId: other.user.id, targetUserId: rep1.user.id, entity: 'CONTACT' }, 'entity'],
      [{ sourceUserId: other.user.id, targetUserId: rep1.user.id, name: ' ' }, 'name'],
      [{ sourceUserId: other.user.id, targetUserId: rep1.user.id, access: 'DELETE' }, 'access'],
    ];
    for (const [body, key] of bad) {
      const res = await newRule(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(Object.keys(res.json.error.details), JSON.stringify(res.json)).toContain(key);
    }
    const b = await createTenant('B');
    expect((await newRule({ sourceUserId: b.user.id, targetUserId: rep1.user.id })).json.error.details).toEqual({ sourceUserId: ['not_found'] });
    for (const u of [rep1, other]) expect((await call(sharing.GET, { token: u.token })).status).toBe(403);
    expect((await newRule({ sourceUserId: other.user.id, targetUserId: rep1.user.id }, rep1.token)).status).toBe(403);
    // 修改与删除写审计 / update and delete are audited
    const up = await call(sharingItem.PATCH, { token: a.token, params: { id: r.json.id }, body: { name: '共享', entity: 'ACCOUNT', sourceRole: 'SALES', targetUserId: rep1.user.id, access: 'READ_WRITE', isActive: false }, method: 'PATCH' });
    expect(up.json).toMatchObject({ sourceUserId: null, sourceRole: 'SALES', access: 'READ_WRITE', isActive: false });
    expect((await call(sharingItem.DELETE, { token: a.token, params: { id: r.json.id }, method: 'DELETE' })).status).toBe(204);
    expect((await call(sharingItem.DELETE, { token: a.token, params: { id: r.json.id }, method: 'DELETE' })).status).toBe(404);
    const logs = await prisma.auditLog.findMany({ where: { organizationId: a.org.id, entityType: 'sharing' }, orderBy: { createdAt: 'asc' } });
    expect(logs.map((l) => l.action)).toEqual(['sharing.create', 'sharing.update', 'sharing.delete']);
    expect(logs[1]!.changes).toMatchObject({ fields: { sourceUserId: [other.user.id, null], sourceRole: [null, 'SALES'], access: ['READ', 'READ_WRITE'], isActive: [true, false] } });
  });

  it('只读、读写、按模块、含下属、按角色、停用与删除 / read, read/write, per module, reports, roles, deactivation and deletion', async () => {
    const acc = await newAccount(other, '其他客户');
    const lead = await newLead(other, '其他线索');
    expect(await accountNames(rep1)).toEqual([]);
    const rule = (await newRule({ sourceUserId: other.user.id, targetUserId: rep1.user.id })).json;
    // 只读：可看不可改；线索不受影响 / read-only: visible but not editable; leads unaffected
    expect(await accountNames(rep1)).toEqual(['其他客户']);
    expect((await call(accountItem.GET, { token: rep1.token, params: { id: acc.id } })).status).toBe(200);
    expect((await call(accountItem.PATCH, { token: rep1.token, params: { id: acc.id }, body: { website: 'https://x.example' }, method: 'PATCH' })).status).toBe(403);
    expect((await call(leadItem.GET, { token: rep1.token, params: { id: lead.id } })).status).toBe(404);
    expect(await accountNames(rep2)).toEqual([]);
    // 读写：可编辑 / read/write: editable
    const rw = { name: '共享', entity: 'ACCOUNT', sourceUserId: other.user.id, targetUserId: rep1.user.id, access: 'READ_WRITE', isActive: true };
    await call(sharingItem.PATCH, { token: a.token, params: { id: rule.id }, body: rw, method: 'PATCH' });
    expect((await call(accountItem.PATCH, { token: rep1.token, params: { id: acc.id }, body: { website: 'https://x.example' }, method: 'PATCH' })).status).toBe(200);
    // 停用后立即失效 / deactivation applies at once
    await call(sharingItem.PATCH, { token: a.token, params: { id: rule.id }, body: { ...rw, isActive: false }, method: 'PATCH' });
    expect((await call(accountItem.GET, { token: rep1.token, params: { id: acc.id } })).status).toBe(404);
    // 来源用户含其下属 / a source user includes their reports
    await setBoss(rep2.user.id, other.user.id);
    await newAccount(rep2, '二的客户');
    await newRule({ sourceUserId: other.user.id, targetUserId: boss.user.id });
    expect(await accountNames(boss)).toEqual(['二的客户', '其他客户']);
    // 按角色：销售角色的商机共享给销售角色 / by role: deals of the sales role shared with the sales role
    const deal = (await call(deals.POST, { token: a.token, body: { name: '其他商机', accountId: acc.id, ownerId: other.user.id } })).json;
    expect((await call(dealItem.GET, { token: rep1.token, params: { id: deal.id } })).status).toBe(404);
    const byRole = (await newRule({ entity: 'DEAL', sourceRole: 'SALES', targetRole: 'SALES' })).json;
    expect((await call(dealItem.GET, { token: rep1.token, params: { id: deal.id } })).status).toBe(200);
    expect((await call(deals.GET, { token: boss.token })).json.total).toBe(1);
    // 删除后失效 / deletion revokes
    await call(sharingItem.DELETE, { token: a.token, params: { id: byRole.id }, method: 'DELETE' });
    expect((await call(dealItem.GET, { token: rep1.token, params: { id: deal.id } })).status).toBe(404);
  });
});
