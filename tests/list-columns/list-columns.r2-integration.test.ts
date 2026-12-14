/**
 * 列表列设置 第二轮：集成测试（保存列设置后列表接口返回的数据与字段不变——只影响显示；三个列表的设置互不影响；
 * 用户停用后设置保留，重新启用仍可读取）。
 * List column settings round 2: integration tests (saved settings leave the list API data and fields unchanged —
 * display only; the three lists' settings are independent; settings survive deactivation and reactivation).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as leads from '@/app/api/leads/route';
import * as route from '@/app/api/list-columns/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('list columns R2', () => {
  it('只影响显示且互不影响 / display only and independent', async () => {
    await call(leads.POST, { token: a.token, body: { name: '线索', company: '公司', phone: '123' } });
    const before = (await call(leads.GET, { token: a.token })).json.items[0];
    await call(route.PUT, { token: a.token, body: { list: 'leads', columns: [{ key: 'leads.company', visible: false }] }, method: 'PUT' });
    const after = (await call(leads.GET, { token: a.token })).json.items[0];
    expect(after).toEqual(before);
    await call(route.PUT, { token: a.token, body: { list: 'deals', columns: [{ key: 'deals.amount', visible: false }] }, method: 'PUT' });
    expect((await call(route.GET, { token: a.token, query: { list: 'leads' } })).json.columns).toEqual([{ key: 'leads.company', visible: false }]);
    expect((await call(route.GET, { token: a.token, query: { list: 'accounts' } })).json.columns).toBeNull();
    expect(await prisma.listColumnPref.count({ where: { userId: a.user.id } })).toBe(2);
  });

  it('停用与重新启用 / deactivation and reactivation', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    await call(route.PUT, { token: rep.token, body: { list: 'accounts', columns: [{ key: 'accounts.industry', visible: false }] }, method: 'PUT' });
    await prisma.user.update({ where: { id: rep.user.id }, data: { isActive: false } });
    expect((await call(route.GET, { token: rep.token, query: { list: 'accounts' } })).status).toBe(401);
    await prisma.user.update({ where: { id: rep.user.id }, data: { isActive: true } });
    expect((await call(route.GET, { token: rep.token, query: { list: 'accounts' } })).json.columns).toEqual([{ key: 'accounts.industry', visible: false }]);
  });
});
