/**
 * 最近访问与收藏 第二轮：集成测试（单条共享后可收藏，取消共享后列表不再显示但仍可取消收藏；查重合并后被合并的记录从列表消失；
 * 回收站恢复后收藏不恢复；演示数据：林管理收藏两个客户）。
 * Recent and favorites round 2: integration tests (manual shares allow starring, unsharing hides the entry yet allows
 * unstarring; merged-away records leave the lists; restores do not bring favorites back; demo data: the admin stars two
 * accounts).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as deals from '@/app/api/deals/route';
import * as merge from '@/app/api/duplicates/merge/route';
import * as favorites from '@/app/api/favorites/route';
import * as leadItem from '@/app/api/leads/[id]/route';
import * as leads from '@/app/api/leads/route';
import * as recent from '@/app/api/recent/route';
import * as restoreRoute from '@/app/api/recycle-bin/[id]/restore/route';
import * as bin from '@/app/api/recycle-bin/route';
import * as shareItem from '@/app/api/record-shares/[id]/route';
import * as shares from '@/app/api/record-shares/route';
import { prisma } from '@/server/db';
import { seedDemo } from '../../prisma/seed-demo';
import { DEMO_FAVORITE_ACCOUNTS, DEMO_ORG_NAME } from '../../prisma/demo-data';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const names = async (path: typeof recent | typeof favorites, token = a.token) => ((await call(path.GET, { token })).json.items as { name: string }[]).map((i) => i.name);

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('quick access R2', () => {
  it('单条共享 / manual shares', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
    const deal = (await call(deals.POST, { token: a.token, body: { name: '共享商机', accountId: acc.id } })).json;
    expect((await call(favorites.POST, { token: rep.token, body: { entity: 'DEAL', recordId: deal.id } })).status).toBe(404);
    const s = (await call(shares.POST, { token: a.token, body: { entity: 'DEAL', recordId: deal.id, userId: rep.user.id, access: 'READ' } })).json;
    expect((await call(favorites.POST, { token: rep.token, body: { entity: 'DEAL', recordId: deal.id } })).status).toBe(200);
    expect((await call(recent.POST, { token: rep.token, body: { entity: 'DEAL', recordId: deal.id } })).status).toBe(204);
    expect([await names(favorites, rep.token), await names(recent, rep.token)]).toEqual([['共享商机'], ['共享商机']]);
    await call(shareItem.DELETE, { token: a.token, params: { id: s.id }, method: 'DELETE' });
    expect([await names(favorites, rep.token), await names(recent, rep.token)]).toEqual([[], []]);
    expect((await call(favorites.DELETE, { token: rep.token, query: { entity: 'DEAL', recordId: deal.id }, method: 'DELETE' })).status).toBe(204);
    expect(await prisma.favorite.count({ where: { userId: rep.user.id } })).toBe(0);
  });

  it('合并与回收站 / merges and the recycle bin', async () => {
    const master = (await call(leads.POST, { token: a.token, body: { name: '张三' } })).json;
    const dup = (await call(leads.POST, { token: a.token, body: { name: '张三（重复）' } })).json;
    for (const l of [master, dup]) {
      await call(favorites.POST, { token: a.token, body: { entity: 'LEAD', recordId: l.id } });
      await call(recent.POST, { token: a.token, body: { entity: 'LEAD', recordId: l.id } });
    }
    expect((await call(merge.POST, { token: a.token, body: { entity: 'leads', masterId: master.id, duplicateIds: [dup.id], fields: {} } })).status).toBe(200);
    expect([await names(favorites), await names(recent)]).toEqual([['张三'], ['张三']]);
    // 删除后恢复：收藏不恢复 / restored records do not get favorites back
    await call(leadItem.DELETE, { token: a.token, params: { id: master.id }, method: 'DELETE' });
    const item = (await call(bin.GET, { token: a.token })).json.items.find((i: { entityId: string }) => i.entityId === master.id);
    expect((await call(restoreRoute.POST, { token: a.token, params: { id: item.id } })).status).toBe(200);
    expect(await names(favorites)).toEqual([]);
  });

  it('演示数据 / demo data', async () => {
    await seedDemo({ reset: true });
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const admin = await prisma.user.findFirstOrThrow({ where: { organizationId: org.id, role: 'ADMIN' } });
    const favs = await prisma.favorite.findMany({ where: { organizationId: org.id } });
    expect(favs).toHaveLength(DEMO_FAVORITE_ACCOUNTS);
    expect(favs.every((f) => f.userId === admin.id && f.entity === 'ACCOUNT')).toBe(true);
    const accs = await prisma.account.findMany({ where: { id: { in: favs.map((f) => f.recordId) } } });
    expect(accs.every((x) => x.name.startsWith('【演示】'))).toBe(true);
  });
});
