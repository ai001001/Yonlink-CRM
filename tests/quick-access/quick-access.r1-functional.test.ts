/**
 * 最近访问与收藏 第一轮：功能测试（记录访问：重复访问只更新时间并排到最前、只保留 50 条、看不到的记录 404、列表只含可见记录、
 * 其他组织隔离；收藏：重复收藏不变、状态、取消（未收藏也不报错）、上限 200、列表最新在前；联系人随客户可见；
 * 记录删除后一并删除；输入校验）。
 * Recent and favorites round 1: functional tests (views: repeats refresh and move to the top, 50 kept, invisible
 * records 404, lists show visible records only, tenant isolation; favorites: idempotent, status, removal (missing is
 * fine), limit of 200, newest first; contacts follow their account; entries go with deleted records; input checks).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accountContacts from '@/app/api/accounts/[id]/contacts/route';
import * as accounts from '@/app/api/accounts/route';
import * as dealItem from '@/app/api/deals/[id]/route';
import * as deals from '@/app/api/deals/route';
import * as favStatus from '@/app/api/favorites/status/route';
import * as favorites from '@/app/api/favorites/route';
import * as leads from '@/app/api/leads/route';
import * as recent from '@/app/api/recent/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const view = (entity: string, recordId: string, token = a.token) => call(recent.POST, { token, body: { entity, recordId } });
const recentNames = async (token = a.token) => ((await call(recent.GET, { token })).json.items as { name: string }[]).map((i) => i.name);
const star = (entity: string, recordId: string, token = a.token) => call(favorites.POST, { token, body: { entity, recordId } });
const favNames = async (token = a.token) => ((await call(favorites.GET, { token })).json.items as { name: string }[]).map((i) => i.name);

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('quick access R1', () => {
  it('最近访问 / recent views', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const lead = (await call(leads.POST, { token: a.token, body: { name: '线索甲' } })).json;
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户乙' } })).json;
    const contact = (await call(accountContacts.POST, { token: a.token, params: { id: acc.id }, body: { name: '联系人丙' } })).json;
    const deal = (await call(deals.POST, { token: a.token, body: { name: '商机丁', accountId: acc.id } })).json;
    for (const [e, r] of [['LEAD', lead], ['ACCOUNT', acc], ['CONTACT', contact], ['DEAL', deal]] as const) expect((await view(e, r.id)).status).toBe(204);
    expect(await recentNames()).toEqual(['商机丁', '联系人丙', '客户乙', '线索甲']);
    // 重复访问排到最前且不重复 / repeats move to the top without duplicates
    await view('LEAD', lead.id);
    expect(await recentNames()).toEqual(['线索甲', '商机丁', '联系人丙', '客户乙']);
    expect(await prisma.recentView.count()).toBe(4);
    // 看不到的记录：404；联系人随客户 / invisible records 404; contacts follow the account
    expect((await view('LEAD', lead.id, rep.token)).status).toBe(404);
    expect((await view('CONTACT', contact.id, rep.token)).status).toBe(404);
    // 列表只含当前可见：客户转给别人后销售看不到 / lists show visible records only
    const repAcc = (await call(accounts.POST, { token: rep.token, body: { name: '销售客户' } })).json;
    await view('ACCOUNT', repAcc.id, rep.token);
    expect(await recentNames(rep.token)).toEqual(['销售客户']);
    await prisma.account.update({ where: { id: repAcc.id }, data: { ownerId: a.user.id } });
    expect(await recentNames(rep.token)).toEqual([]);
    // 其他组织 / other tenants
    const b = await createTenant('B');
    expect((await view('LEAD', lead.id, b.token)).status).toBe(404);
    expect(await recentNames(b.token)).toEqual([]);
    // 输入校验 / input checks
    expect((await call(recent.POST, { token: a.token, body: { entity: 'TICKET', recordId: lead.id } })).status).toBe(400);
    expect((await call(recent.POST, { token: a.token, body: { entity: 'LEAD', recordId: lead.id, userId: rep.user.id } })).status).toBe(400);
    expect((await call(recent.GET, { token: a.token, query: { limit: '0' } })).status).toBe(400);
    // 只保留 50 条 / 50 kept
    await prisma.lead.createMany({ data: Array.from({ length: 55 }, (_, i) => ({ organizationId: a.org.id, name: `批量${String(i).padStart(2, '0')}`, ownerId: a.user.id })) });
    for (const l of await prisma.lead.findMany({ where: { name: { startsWith: '批量' } }, orderBy: { name: 'asc' } })) await view('LEAD', l.id);
    expect(await prisma.recentView.count({ where: { userId: a.user.id } })).toBe(50);
    expect((await recentNames()).slice(0, 2)).toEqual(['批量54', '批量53']);
    expect((await call(recent.GET, { token: a.token, query: { limit: '50' } })).json.items).toHaveLength(50);
  });

  it('收藏 / favorites', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '收藏客户' } })).json;
    const deal = (await call(deals.POST, { token: a.token, body: { name: '收藏商机', accountId: acc.id } })).json;
    const status = (id: string, entity = 'DEAL') => call(favStatus.GET, { token: a.token, query: { entity, recordId: id } }).then((r) => r.json);
    expect(await status(deal.id)).toEqual({ favorite: false });
    expect((await star('DEAL', deal.id)).json).toEqual({ favorite: true });
    expect((await star('DEAL', deal.id)).json).toEqual({ favorite: true });
    await star('ACCOUNT', acc.id);
    expect(await favNames()).toEqual(['收藏客户', '收藏商机']);
    expect(await status(deal.id)).toEqual({ favorite: true });
    expect((await star('DEAL', deal.id, rep.token)).status).toBe(404);
    expect((await call(favStatus.GET, { token: rep.token, query: { entity: 'DEAL', recordId: deal.id } })).status).toBe(404);
    // 取消（未收藏时也是 204）/ unstar (204 when missing too)
    for (let i = 0; i < 2; i++) expect((await call(favorites.DELETE, { token: a.token, query: { entity: 'ACCOUNT', recordId: acc.id }, method: 'DELETE' })).status).toBe(204);
    expect(await favNames()).toEqual(['收藏商机']);
    // 删除记录后收藏与访问一并删除 / entries go with the deleted record
    await view('DEAL', deal.id);
    await call(dealItem.DELETE, { token: a.token, params: { id: deal.id }, method: 'DELETE' });
    expect([await prisma.favorite.count(), await prisma.recentView.count()]).toEqual([0, 0]);
    // 上限 200 / limit of 200
    await prisma.lead.createMany({ data: Array.from({ length: 201 }, (_, i) => ({ organizationId: a.org.id, name: `收藏${i}`, ownerId: a.user.id })) });
    const many = await prisma.lead.findMany({ where: { name: { startsWith: '收藏' } }, select: { id: true } });
    await prisma.favorite.createMany({ data: many.slice(0, 200).map((l) => ({ organizationId: a.org.id, userId: a.user.id, entity: 'LEAD' as const, recordId: l.id })) });
    expect((await star('LEAD', many[200]!.id)).json.error.details).toEqual({ favorites: ['limit'] });
    expect((await star('LEAD', many[0]!.id)).status).toBe(200);
    // 跨组织记录不能写入（数据库触发器）/ cross-tenant records are refused by the trigger
    const b = await createTenant('B');
    await expect(prisma.favorite.create({ data: { organizationId: b.org.id, userId: b.user.id, entity: 'LEAD', recordId: many[0]!.id } })).rejects.toThrow();
  });
});
