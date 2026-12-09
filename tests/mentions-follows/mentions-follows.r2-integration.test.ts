/**
 * @提及与关注记录 第二轮：集成测试（客户与商机的修改、批量改阶段通知关注者；单条共享后可关注与被提到，取消共享后不再
 * 通知、列表中消失；回收站恢复后关注不恢复；商机备注提到同事；通知文案与链接；演示数据中林管理关注两个商机并被提到）。
 * Mentions and followed records round 2: integration tests (account and deal edits and bulk stage changes notify
 * followers; manual shares allow following and mentions, removing the share stops notices and hides the record;
 * restores do not bring follows back; deal notes mention colleagues; notification text and links; demo data: the
 * admin follows two deals and is mentioned).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accountItem from '@/app/api/accounts/[id]/route';
import * as accounts from '@/app/api/accounts/route';
import * as dealBulk from '@/app/api/deals/bulk/route';
import * as dealItem from '@/app/api/deals/[id]/route';
import * as deals from '@/app/api/deals/route';
import * as follows from '@/app/api/follows/route';
import * as notes from '@/app/api/notes/route';
import * as notifications from '@/app/api/notifications/route';
import * as restoreRoute from '@/app/api/recycle-bin/[id]/restore/route';
import * as bin from '@/app/api/recycle-bin/route';
import * as shareItem from '@/app/api/record-shares/[id]/route';
import * as shares from '@/app/api/record-shares/route';
import { notificationHref, notificationText, type AppNotification } from '@/lib/notifications';
import { prisma } from '@/server/db';
import { seedDemo } from '../../prisma/seed-demo';
import { buildDemoData, DEMO_FOLLOW, demoFollowedDeals, DEMO_ORG_NAME } from '../../prisma/demo-data';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const follow = (entity: string, recordId: string, token = a.token) => call(follows.POST, { token, body: { entity, recordId } });
const inbox = async (token: string) => (await call(notifications.GET, { token })).json.items as AppNotification[];

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('mentions & follows R2', () => {
  it('客户、商机与批量修改 / accounts, deals and bulk edits', async () => {
    const mgr = await addUser(a.org.id, 'MANAGER', 'mgr');
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '关注客户' } })).json;
    const deal = (await call(deals.POST, { token: a.token, body: { name: '关注商机', accountId: acc.id } })).json;
    await follow('ACCOUNT', acc.id, mgr.token);
    await follow('DEAL', deal.id, mgr.token);
    await call(accountItem.PATCH, { token: a.token, params: { id: acc.id }, body: { website: 'https://example.com' }, method: 'PATCH' });
    expect((await call(accountItem.GET, { token: a.token, params: { id: acc.id } })).json.website).toBe('https://example.com');
    await call(dealBulk.POST, { token: a.token, body: { action: 'stage', ids: [deal.id], stage: 'NEGOTIATION' } });
    const items = (await inbox(mgr.token)).filter((n) => n.type === 'FOLLOWED_UPDATE');
    expect(items.map((n) => [n.accountId, n.dealId, n.title]).sort()).toEqual([[acc.id, null, '关注客户'], [null, deal.id, '关注商机']].sort());

    // 文案与链接 / text and links
    const d = items.find((n) => n.dealId)!;
    expect(notificationText(d)).toBe(`${a.user.name} 更新了你关注的商机“关注商机”`);
    expect(notificationHref(d)).toBe(`/deals?id=${deal.id}`);

    // 商机备注提到经理 / a deal note mentions the manager
    await call(notes.POST, { token: a.token, body: { dealId: deal.id, content: '看一下报价', mentions: [mgr.user.id] } });
    const m = (await inbox(mgr.token)).find((n) => n.type === 'MENTIONED')!;
    expect(notificationText(m)).toBe(`${a.user.name} 在商机“关注商机”的备注中提到了你`);

    // 删除后恢复：关注不恢复 / restored records do not get their follows back
    await call(dealItem.DELETE, { token: a.token, params: { id: deal.id }, method: 'DELETE' });
    const item = (await call(bin.GET, { token: a.token })).json.items[0];
    expect((await call(restoreRoute.POST, { token: a.token, params: { id: item.id } })).status).toBe(200);
    expect(await prisma.recordFollow.count({ where: { recordId: deal.id } })).toBe(0);
  });

  it('单条共享 / manual shares', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '共享客户' } })).json;
    const deal = (await call(deals.POST, { token: a.token, body: { name: '共享商机', accountId: acc.id } })).json;
    // 共享前：不能关注、不能被提到 / before sharing: no follow, no mention
    expect((await follow('DEAL', deal.id, rep.token)).status).toBe(404);
    expect((await call(notes.POST, { token: a.token, body: { dealId: deal.id, content: 'x', mentions: [rep.user.id] } })).json.error.details).toEqual({ 'mentions.0': ['no_access'] });

    const share = (await call(shares.POST, { token: a.token, body: { entity: 'DEAL', recordId: deal.id, userId: rep.user.id, access: 'READ' } })).json;
    expect((await follow('DEAL', deal.id, rep.token)).json).toEqual({ following: true, followers: 1 });
    expect((await call(notes.POST, { token: a.token, body: { dealId: deal.id, content: '请看', mentions: [rep.user.id] } })).status).toBe(201);
    expect((await inbox(rep.token)).map((n) => n.type).sort()).toEqual(['MENTIONED', 'RECORD_SHARED']);

    // 取消共享：不再通知，列表中消失 / unshared: no more notices, gone from the list
    await call(shareItem.DELETE, { token: a.token, params: { id: share.id }, method: 'DELETE' });
    await call(dealItem.PATCH, { token: a.token, params: { id: deal.id }, body: { description: '更新' }, method: 'PATCH' });
    expect((await inbox(rep.token)).filter((n) => n.type === 'FOLLOWED_UPDATE')).toEqual([]);
    expect((await call(follows.GET, { token: rep.token })).json.items).toEqual([]);
  });

  it('演示数据 / demo data', async () => {
    await seedDemo({ reset: true });
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const admin = await prisma.user.findFirstOrThrow({ where: { organizationId: org.id, role: 'ADMIN' } });
    const followed = await prisma.recordFollow.findMany({ where: { organizationId: org.id, userId: admin.id }, orderBy: { createdAt: 'desc' } });
    const expected = demoFollowedDeals(buildDemoData()).map((d) => d.name);
    const names = await prisma.deal.findMany({ where: { id: { in: followed.map((f) => f.recordId) } }, select: { id: true, name: true } });
    expect(followed.map((f) => names.find((n) => n.id === f.recordId)!.name)).toEqual(expected);
    expect(expected).toHaveLength(DEMO_FOLLOW.count);
    const note = await prisma.note.findFirstOrThrow({ where: { organizationId: org.id, content: `【演示】${DEMO_FOLLOW.note}` } });
    expect(note.mentionedIds).toEqual([admin.id]);
    expect(note.dealId).toBe(followed[0]!.recordId);
    expect(await prisma.notification.count({ where: { userId: admin.id, type: 'MENTIONED', dealId: note.dealId, readAt: null } })).toBe(1);
  });
});
