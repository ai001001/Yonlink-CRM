/**
 * 客户层级 第二轮：集成测试（可见范围：销售不能选不可见的客户为上级，层级只显示可见客户且上级不可见时显示在顶层，
 * 详情不泄露不可见上级的名称；合并：被合并客户的下级转到主客户，主客户自身的上级不转移；回收站恢复：上级已删除时置空；
 * 并发：两个相反的修改不会成环；演示数据）。
 * Account hierarchy round 2: integration tests (visibility: reps cannot pick hidden accounts as parents, the tree shows
 * only visible accounts with hidden-parent ones at the top, details do not reveal a hidden parent's name; merging moves
 * the merged accounts' children to the master but not the master's own ancestors; restoring clears a deleted parent;
 * concurrency: two opposite changes cannot form a cycle; demo data).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as hierarchy from '@/app/api/accounts/[id]/hierarchy/route';
import * as one from '@/app/api/accounts/[id]/route';
import * as accounts from '@/app/api/accounts/route';
import * as merge from '@/app/api/duplicates/merge/route';
import * as restore from '@/app/api/recycle-bin/[id]/restore/route';
import { DEMO_ORG_NAME } from '../../prisma/demo-data';
import { seedDemo } from '../../prisma/seed-demo';
import { hashToken } from '@/server/auth';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const create = async (name: string, parentId?: string, token = a.token) => (await call(accounts.POST, { token, body: { name, ...(parentId ? { parentId } : {}) } })).json;
const patch = (id: string, body: object, token = a.token) => call(one.PATCH, { token, params: { id }, body, method: 'PATCH' });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('parent accounts R2', () => {
  it('可见范围 / visibility', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const group = await create('管理员的集团');
    const mine = await create('销售的子公司', undefined, rep.token);
    const shop = await create('销售的门店', mine.id, rep.token);
    // 不可见的客户不能作为上级 / a hidden account cannot be the parent
    expect((await patch(mine.id, { parentId: group.id }, rep.token)).json.error.details).toEqual({ parentId: ['not_found'] });
    // 管理员把它挂到集团下 / the admin attaches it under the group
    expect((await patch(mine.id, { parentId: group.id })).status).toBe(200);
    const detail = (await call(one.GET, { token: rep.token, params: { id: mine.id } })).json;
    expect([detail.parentId, detail.parentName]).toEqual([group.id, null]);
    expect((await call(one.GET, { token: a.token, params: { id: mine.id } })).json.parentName).toBe('管理员的集团');
    // 销售看到的层级：只有自己的两个客户，子公司在最上层 / the rep's tree: two own accounts, the subsidiary on top
    const r = (await call(hierarchy.GET, { token: rep.token, params: { id: shop.id } })).json;
    expect(r.rootId).toBe(mine.id);
    expect(Object.fromEntries(r.nodes.map((n: { name: string; parentId: string | null }) => [n.name, n.parentId]))).toEqual({ 销售的门店: mine.id, 销售的子公司: null });
    // 管理员看到完整三级 / the admin sees all three levels
    expect((await call(hierarchy.GET, { token: a.token, params: { id: shop.id } })).json.nodes).toHaveLength(3);
    // 销售修改自己客户的其他字段时，不可见的上级保持不变 / editing other fields keeps the hidden parent
    expect((await patch(mine.id, { phone: '123', parentId: group.id }, rep.token)).status).toBe(200);
    expect((await prisma.account.findUniqueOrThrow({ where: { id: mine.id } })).parentId).toBe(group.id);
  });

  it('合并客户 / merging accounts', async () => {
    const top = await create('总部');
    const master = await create('主客户', top.id);
    const dup = await create('重复客户');
    const kid1 = await create('子一', dup.id);
    const kid2 = await create('子二', dup.id);
    // 主客户的上级也是重复客户的下级时不转移 / the master's own ancestor is not moved
    await patch(top.id, { parentId: dup.id });
    expect((await call(merge.POST, { token: a.token, body: { entity: 'accounts', masterId: master.id, duplicateIds: [dup.id] } })).status).toBe(200);
    const rows = await prisma.account.findMany({ where: { id: { in: [kid1.id, kid2.id, top.id, master.id] } }, select: { name: true, parentId: true }, orderBy: { name: 'asc' } });
    expect(Object.fromEntries(rows.map((x) => [x.name, x.parentId]))).toEqual({ 主客户: top.id, 子一: master.id, 子二: master.id, 总部: null });
  });

  it('回收站恢复 / restoring from the recycle bin', async () => {
    const top = await create('上级');
    const child = await create('下级', top.id);
    await call(one.DELETE, { token: a.token, params: { id: child.id }, method: 'DELETE' });
    await call(one.DELETE, { token: a.token, params: { id: top.id }, method: 'DELETE' });
    const item = await prisma.recycleBinItem.findFirstOrThrow({ where: { entityId: child.id } });
    expect((await call(restore.POST, { token: a.token, params: { id: item.id } })).status).toBe(200);
    expect((await prisma.account.findUniqueOrThrow({ where: { id: child.id } })).parentId).toBeNull();
    // 上级仍在时恢复原上级 / the parent is kept when it still exists
    const p2 = await create('上级二');
    const c2 = await create('下级二', p2.id);
    await call(one.DELETE, { token: a.token, params: { id: c2.id }, method: 'DELETE' });
    const item2 = await prisma.recycleBinItem.findFirstOrThrow({ where: { entityId: c2.id } });
    await call(restore.POST, { token: a.token, params: { id: item2.id } });
    expect((await prisma.account.findUniqueOrThrow({ where: { id: c2.id } })).parentId).toBe(p2.id);
  });

  it('并发不成环 / no cycle under concurrency', async () => {
    for (let round = 0; round < 5; round++) {
      const x = await create(`X${round}`);
      const y = await create(`Y${round}`);
      const [r1, r2] = await Promise.all([patch(x.id, { parentId: y.id }), patch(y.id, { parentId: x.id })]);
      expect([r1.status, r2.status].sort()).toEqual([200, 400]);
    }
  });

  it('演示数据 / demo data', async () => {
    await seedDemo();
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const parent = await prisma.account.findFirstOrThrow({ where: { organizationId: org.id, name: { contains: '北方重卡配件集团' } } });
    expect(parent.name.startsWith('【演示】')).toBe(true);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: 'manager@demo.yonlink.test' } });
    const token = `t${Math.random().toString(36).slice(2)}${'x'.repeat(30)}`;
    await prisma.session.create({ data: { userId: user.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 3600_000) } });
    const r = (await call(hierarchy.GET, { token, params: { id: parent.id } })).json;
    expect(r.rootId).toBe(parent.id);
    expect(r.nodes.filter((n: { parentId: string | null }) => n.parentId === parent.id).map((n: { name: string }) => n.name).sort()).toEqual(['【演示】东北客车动力维修公司', '【演示】中原柴油机配件公司'].sort());
  });
});
