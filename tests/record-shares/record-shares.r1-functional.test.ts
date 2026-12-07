/**
 * 单条记录共享 第一轮：功能测试（未共享时看不到；只读共享可看不可改；改为读写后可编辑但不能改负责人；读写共享的人
 * 可再共享；校验：自己、负责人、停用用户、其他组织的用户、重复、无权的人、其他组织的记录；被共享人取消自己的共享后
 * 立即看不到；客户共享带联系人但不带商机，读写时可加联系人；商机共享带报价单；通知与审计；删除记录时共享随之删除；
 * 每条记录最多 50 人；数据库拒绝跨组织的记录）。
 * Manual record sharing round 1: functional tests (invisible before sharing; read-only shares can view but not
 * edit; read/write shares can edit but not change the owner; read/write recipients may share further; validation:
 * self, owner, inactive users, other tenants' users, duplicates, users without access, other tenants' records; a
 * recipient removing their own share loses access at once; account shares include contacts but not deals and allow
 * adding contacts with read/write; deal shares include quotes; notifications and audit; shares go with deleted
 * records; at most 50 per record; the database refuses cross-tenant records).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accountContacts from '@/app/api/accounts/[id]/contacts/route';
import * as accountItem from '@/app/api/accounts/[id]/route';
import * as accounts from '@/app/api/accounts/route';
import * as contacts from '@/app/api/contacts/route';
import * as dealItems from '@/app/api/deals/[id]/items/route';
import * as dealItem from '@/app/api/deals/[id]/route';
import * as deals from '@/app/api/deals/route';
import * as leadItem from '@/app/api/leads/[id]/route';
import * as leads from '@/app/api/leads/route';
import * as notifications from '@/app/api/notifications/route';
import * as products from '@/app/api/products/route';
import * as quotes from '@/app/api/quotes/route';
import * as shareItem from '@/app/api/record-shares/[id]/route';
import * as shares from '@/app/api/record-shares/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
let rep1: Awaited<ReturnType<typeof addUser>>;
let rep2: Awaited<ReturnType<typeof addUser>>;
let rep3: Awaited<ReturnType<typeof addUser>>;
const share = (body: object, token = rep1.token) => call(shares.POST, { token, body: { entity: 'LEAD', access: 'READ', ...body } });
const list = (entity: string, recordId: string, token = rep1.token) => call(shares.GET, { token, query: { entity, recordId } });
const details = (r: { json: { error?: { details?: unknown } } }) => r.json.error?.details;

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
  rep1 = await addUser(a.org.id, 'SALES', 'rep1');
  rep2 = await addUser(a.org.id, 'SALES', 'rep2');
  rep3 = await addUser(a.org.id, 'SALES', 'rep3');
});

describe('record shares R1 leads', () => {
  it('只读、读写、再共享、校验、取消、通知与审计 / read, read/write, resharing, validation, removal, notifications, audit', async () => {
    const lead = (await call(leads.POST, { token: rep1.token, body: { name: '共享线索', company: '星河' } })).json;
    const get = (token: string) => call(leadItem.GET, { token, params: { id: lead.id } });
    const patch = (token: string, body: object) => call(leadItem.PATCH, { token, params: { id: lead.id }, body, method: 'PATCH' });
    expect((await get(rep2.token)).status).toBe(404);
    expect((await call(leads.GET, { token: rep2.token })).json.items).toEqual([]);
    // 没有访问权的人不能共享，也看不到名单 / users without access cannot share or list
    expect((await share({ recordId: lead.id, userId: rep3.user.id }, rep2.token)).status).toBe(404);
    expect((await list('LEAD', lead.id, rep2.token)).status).toBe(404);

    // 只读共享 / read-only
    const s = await share({ recordId: lead.id, userId: rep2.user.id });
    expect(s.status).toBe(201);
    expect(s.json).toMatchObject({ entity: 'LEAD', recordId: lead.id, access: 'READ', user: { id: rep2.user.id }, sharedBy: { id: rep1.user.id } });
    expect((await get(rep2.token)).status).toBe(200);
    expect((await call(leads.GET, { token: rep2.token })).json.items.map((x: { id: string }) => x.id)).toEqual([lead.id]);
    expect((await patch(rep2.token, { company: '改' })).status).toBe(403);
    expect((await list('LEAD', lead.id, rep2.token)).json).toMatchObject({ canManage: false, ownerId: rep1.user.id, max: 50, items: [{ id: s.json.id }] });
    expect((await share({ recordId: lead.id, userId: rep3.user.id }, rep2.token)).status).toBe(403);
    // 第三人仍看不到 / a third user still cannot see it
    expect((await get(rep3.token)).status).toBe(404);

    // 校验 / validation
    expect(details(await share({ recordId: lead.id, userId: rep1.user.id }))).toEqual({ userId: ['self'] });
    expect(details(await share({ recordId: lead.id, userId: rep2.user.id }))).toEqual({ userId: ['already_shared'] });
    const off = await addUser(a.org.id, 'SALES', 'off');
    await prisma.user.update({ where: { id: off.user.id }, data: { isActive: false } });
    expect(details(await share({ recordId: lead.id, userId: off.user.id }))).toEqual({ userId: ['not_found'] });
    const b = await createTenant('B');
    expect(details(await share({ recordId: lead.id, userId: b.user.id }))).toEqual({ userId: ['not_found'] });
    expect((await share({ recordId: lead.id, userId: rep2.user.id, access: 'ALL' })).status).toBe(400);
    // 管理员共享给负责人 / the admin sharing with the owner
    expect(details(await share({ recordId: lead.id, userId: rep1.user.id }, a.token))).toEqual({ userId: ['owner'] });
    // 其他组织的记录 / another tenant's record
    expect((await share({ recordId: lead.id, userId: b.user.id }, b.token)).status).toBe(404);

    // 改为读写：可编辑，不能改负责人；可再共享 / read/write: edits allowed, owner changes not; may share further
    expect((await call(shareItem.PATCH, { token: rep2.token, params: { id: s.json.id }, body: { access: 'READ_WRITE' }, method: 'PATCH' })).status).toBe(403);
    expect((await call(shareItem.PATCH, { token: rep1.token, params: { id: s.json.id }, body: { access: 'READ_WRITE' }, method: 'PATCH' })).json.access).toBe('READ_WRITE');
    expect((await patch(rep2.token, { company: '读写改' })).json.company).toBe('读写改');
    expect((await patch(rep2.token, { ownerId: rep2.user.id })).status).toBe(403);
    expect((await list('LEAD', lead.id, rep2.token)).json.canManage).toBe(true);
    const s3 = await share({ recordId: lead.id, userId: rep3.user.id }, rep2.token);
    expect(s3.status).toBe(201);
    expect((await get(rep3.token)).status).toBe(200);

    // 被共享人取消自己的共享：立即看不到 / a recipient removes their own share: access ends at once
    expect((await call(shareItem.DELETE, { token: rep3.token, params: { id: s3.json.id }, method: 'DELETE' })).status).toBe(204);
    expect((await get(rep3.token)).status).toBe(404);
    // 只读的被共享人不能取消他人的共享 / a read-only recipient cannot remove others' shares
    const s3b = (await share({ recordId: lead.id, userId: rep3.user.id })).json;
    await call(shareItem.PATCH, { token: rep1.token, params: { id: s.json.id }, body: { access: 'READ' }, method: 'PATCH' });
    expect((await call(shareItem.DELETE, { token: rep2.token, params: { id: s3b.id }, method: 'DELETE' })).status).toBe(403);
    expect((await call(shareItem.DELETE, { token: rep1.token, params: { id: s3b.id }, method: 'DELETE' })).status).toBe(204);

    // 通知与审计 / notifications and audit
    const n = (await call(notifications.GET, { token: rep2.token })).json.items;
    expect(n).toEqual([expect.objectContaining({ type: 'RECORD_SHARED', leadId: lead.id, title: '共享线索', actor: expect.objectContaining({ id: rep1.user.id }) })]);
    const logs = (await prisma.auditLog.findMany({ where: { organizationId: a.org.id, entityId: lead.id, action: { startsWith: 'lead.' } }, orderBy: { createdAt: 'asc' } })).map((l) => l.action);
    expect(logs.filter((x) => x !== 'lead.create' && x !== 'lead.update')).toEqual(['lead.share', 'lead.share_update', 'lead.share', 'lead.unshare', 'lead.share', 'lead.share_update', 'lead.unshare']);
  });
});

describe('record shares R1 accounts and deals', () => {
  it('客户带联系人不带商机，商机带报价单，删除记录随之删除 / accounts include contacts not deals, deals include quotes, removal with records', async () => {
    const acc = (await call(accounts.POST, { token: rep1.token, body: { name: '共享客户' } })).json;
    await call(accountContacts.POST, { token: rep1.token, params: { id: acc.id }, body: { name: '联系人甲' } });
    const deal = (await call(deals.POST, { token: rep1.token, body: { name: '共享商机', accountId: acc.id, amount: '100' } })).json;
    const other = (await call(deals.POST, { token: rep1.token, body: { name: '未共享商机', accountId: acc.id } })).json;
    // 报价单需要产品明细 / quotes need line items
    const product = (await call(products.POST, { token: a.token, body: { sku: 'P-1', name: '产品', unitPrice: '100' } })).json;
    await call(dealItems.POST, { token: rep1.token, params: { id: deal.id }, body: { productId: product.id, quantity: '1' } });
    expect((await call(quotes.POST, { token: rep1.token, body: { dealId: deal.id } })).status).toBe(201);

    const sa = (await share({ entity: 'ACCOUNT', recordId: acc.id, userId: rep2.user.id })).json;
    expect((await call(accountItem.GET, { token: rep2.token, params: { id: acc.id } })).status).toBe(200);
    expect((await call(contacts.GET, { token: rep2.token })).json.items.map((c: { name: string }) => c.name)).toEqual(['联系人甲']);
    expect((await call(deals.GET, { token: rep2.token })).json.items).toEqual([]);
    expect((await call(accountContacts.POST, { token: rep2.token, params: { id: acc.id }, body: { name: '联系人乙' } })).status).toBe(403);
    await call(shareItem.PATCH, { token: rep1.token, params: { id: sa.id }, body: { access: 'READ_WRITE' }, method: 'PATCH' });
    expect((await call(accountContacts.POST, { token: rep2.token, params: { id: acc.id }, body: { name: '联系人乙' } })).status).toBe(201);

    // 商机共享：可看到商机与报价单，其他商机仍看不到 / deal share: the deal and its quotes, not other deals
    await share({ entity: 'DEAL', recordId: deal.id, userId: rep2.user.id });
    expect((await call(deals.GET, { token: rep2.token })).json.items.map((d: { id: string }) => d.id)).toEqual([deal.id]);
    expect((await call(dealItem.GET, { token: rep2.token, params: { id: other.id } })).status).toBe(404);
    expect((await call(quotes.GET, { token: rep2.token })).json.items).toHaveLength(1);

    // 删除记录时共享随之删除 / shares go with the record
    expect(await prisma.recordShare.count({ where: { organizationId: a.org.id } })).toBe(2);
    expect((await call(dealItem.DELETE, { token: a.token, params: { id: deal.id }, method: 'DELETE' })).status).toBe(204);
    expect(await prisma.recordShare.findMany({ where: { organizationId: a.org.id }, select: { entity: true } })).toEqual([{ entity: 'ACCOUNT' }]);
  });

  it('上限与数据库约束 / the cap and database checks', async () => {
    const lead = (await call(leads.POST, { token: rep1.token, body: { name: '热门线索' } })).json;
    const many = await Promise.all(Array.from({ length: 50 }, (_, i) => prisma.user.create({ data: { organizationId: a.org.id, email: `bulk${i}@yonlink.test`, name: `批量${i}`, role: 'SALES', passwordHash: 'x' } })));
    await prisma.recordShare.createMany({ data: many.map((u) => ({ organizationId: a.org.id, entity: 'LEAD' as const, recordId: lead.id, userId: u.id })) });
    expect(details(await share({ recordId: lead.id, userId: rep2.user.id }))).toEqual({ userId: ['limit_reached'] });
    // 数据库拒绝其他组织的记录与不支持的对象 / the database refuses other tenants' records and unsupported entities
    const b = await createTenant('B');
    await expect(prisma.recordShare.create({ data: { organizationId: b.org.id, entity: 'LEAD', recordId: lead.id, userId: b.user.id } })).rejects.toThrow();
    await expect(prisma.recordShare.create({ data: { organizationId: a.org.id, entity: 'CONTACT', recordId: lead.id, userId: rep2.user.id } })).rejects.toThrow();
  });
});
