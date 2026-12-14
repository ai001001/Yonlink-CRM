/**
 * 客户层级 第一轮：功能测试（新建与修改时设置上级、清空；详情返回上级名称；层级接口返回整棵树；自身、下级（成环）、
 * 超过 10 级、不存在或其他组织的上级被拒绝；审计记录上级变化；删除上级后下级的上级置空）。
 * Account hierarchy round 1: functional tests (setting and clearing the parent on create and update; the detail returns
 * the parent's name; the hierarchy API returns the whole tree; itself, a descendant (cycle), over 10 levels, missing or
 * other-tenant parents are rejected; parent changes are audited; deleting a parent clears its children's parent).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as hierarchy from '@/app/api/accounts/[id]/hierarchy/route';
import * as one from '@/app/api/accounts/[id]/route';
import * as accounts from '@/app/api/accounts/route';
import { prisma } from '@/server/db';
import { call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const create = async (name: string, parentId?: string, token = a.token) => (await call(accounts.POST, { token, body: { name, ...(parentId ? { parentId } : {}) } })).json;
const patch = (id: string, body: object, token = a.token) => call(one.PATCH, { token, params: { id }, body, method: 'PATCH' });
const tree = (id: string, token = a.token) => call(hierarchy.GET, { token, params: { id } });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('parent accounts R1', () => {
  it('设置、详情与层级 / set, detail and hierarchy', async () => {
    const group = await create('集团');
    const east = await create('华东子公司', group.id);
    const west = await create('西部子公司');
    expect(east.parentId).toBe(group.id);
    expect(east.parentName).toBe('集团');
    expect((await patch(west.id, { parentId: group.id })).status).toBe(200);
    const shop = await create('华东门店', east.id);

    const r = (await tree(shop.id)).json;
    expect(r.rootId).toBe(group.id);
    expect(r.truncated).toBe(false);
    const byName = Object.fromEntries(r.nodes.map((n: { name: string; parentId: string | null }) => [n.name, n.parentId]));
    expect(byName).toEqual({ 集团: null, 华东子公司: group.id, 西部子公司: group.id, 华东门店: east.id });
    // 没有上级与下级的客户 / an account with no parent or children
    const lone = await create('独立客户');
    expect((await tree(lone.id)).json.nodes.map((n: { id: string }) => n.id)).toEqual([lone.id]);

    // 审计 / audit
    const log = await prisma.auditLog.findFirst({ where: { action: 'account.update', entityId: west.id } });
    expect((log!.changes as { fields: Record<string, unknown> }).fields.parentId).toEqual([null, group.id]);

    // 清空 / clear
    expect((await patch(west.id, { parentId: null })).json.parentId).toBeNull();
    expect((await patch(west.id, { parentId: '' })).json.parentId).toBeNull();
  });

  it('拒绝的情况 / rejections', async () => {
    const top = await create('顶层');
    const mid = await create('中层', top.id);
    const low = await create('底层', mid.id);
    const err = async (id: string, parentId: string) => (await patch(id, { parentId })).json.error?.details?.parentId;
    expect(await err(top.id, top.id)).toEqual(['cycle']);
    expect(await err(top.id, low.id)).toEqual(['cycle']);
    expect(await err(top.id, mid.id)).toEqual(['cycle']);
    expect(await err(top.id, '00000000-0000-4000-8000-000000000000')).toEqual(['not_found']);
    const b = await createTenant('B');
    const other = await create('他人客户', undefined, b.token);
    expect(await err(low.id, other.id)).toEqual(['not_found']);
    expect((await call(accounts.POST, { token: a.token, body: { name: 'x', parentId: other.id } })).status).toBe(400);
    expect((await patch(low.id, { parentId: 'bad' })).status).toBe(400);
    expect((await tree(top.id, b.token)).status).toBe(404);

    // 10 级上限：链 top→mid→low 再加 7 级 = 10 级；第 11 级被拒绝 / 10-level cap
    let last = low;
    for (let i = 4; i <= 10; i++) last = await create(`第${i}级`, last.id);
    expect((await call(accounts.POST, { token: a.token, body: { name: '第11级', parentId: last.id } })).json.error.details).toEqual({ parentId: ['too_deep'] });
    // 把一棵两级的树挂到第 9 级之下也超限 / attaching a two-level tree under level 9 also exceeds the cap
    const sub = await create('子树根');
    await create('子树叶', sub.id);
    const level9 = await prisma.account.findFirstOrThrow({ where: { name: '第9级' } });
    expect(await err(sub.id, level9.id)).toEqual(['too_deep']);
    const level8 = await prisma.account.findFirstOrThrow({ where: { name: '第8级' } });
    expect((await patch(sub.id, { parentId: level8.id })).status).toBe(200);
    // 失败的修改不写审计 / failed changes write no audit rows
    expect(await prisma.auditLog.count({ where: { action: 'account.update', entityId: top.id } })).toBe(0);
  });

  it('删除上级与数据库兜底 / deleting a parent and the database guard', async () => {
    const top = await create('上级');
    const child = await create('下级', top.id);
    expect((await call(one.DELETE, { token: a.token, params: { id: top.id }, method: 'DELETE' })).status).toBe(204);
    expect((await prisma.account.findUniqueOrThrow({ where: { id: child.id } })).parentId).toBeNull();
    // 绕过服务直接写库也不能成环 / the trigger rejects a cycle written directly
    const x = await create('X');
    const y = await create('Y', x.id);
    await expect(prisma.account.update({ where: { id: x.id }, data: { parentId: y.id } })).rejects.toThrow(/cycle/);
    await expect(prisma.account.update({ where: { id: x.id }, data: { parentId: x.id } })).rejects.toThrow();
  });
});
