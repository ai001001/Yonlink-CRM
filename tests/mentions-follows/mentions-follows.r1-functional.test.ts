/**
 * @提及与关注记录 第一轮：功能测试（关注：可见才能关注、重复关注不变、关注人数、取消、我关注的列表只含可见记录、上限、
 * 其他组织 404；他人修改记录时通知关注者，本人修改不通知，未读期间不重复，读后再通知，看不到记录的关注者不通知，没有
 * 实际修改不通知，记录删除后关注随之删除；@提及：通知被提到的人、不通知自己、去重、其他组织或停用的用户与看不到记录的
 * 用户被拒绝、最多 20 人、修改备注只通知新增的人、审计记录提到的人；新增备注通知关注者但不重复通知被提到的人）。
 * Mentions and followed records round 1: functional tests (follow: visible records only, idempotent, follower count,
 * unfollow, my list shows visible records only, limit, other tenants 404; followers are notified when others change
 * a record, not for their own changes, not again while unread, again once read, not when they cannot see it, not
 * for no-op updates, follows go with deleted records; mentions: notify mentioned users, not oneself, deduped, users of
 * other tenants, inactive users and users without access are refused, at most 20, edits notify new mentions only,
 * audited; new notes notify followers but not mentioned users twice).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as followStatus from '@/app/api/follows/status/route';
import * as follows from '@/app/api/follows/route';
import * as leadItem from '@/app/api/leads/[id]/route';
import * as leads from '@/app/api/leads/route';
import * as noteItem from '@/app/api/notes/[id]/route';
import * as notes from '@/app/api/notes/route';
import * as notificationsRead from '@/app/api/notifications/read/route';
import * as notifications from '@/app/api/notifications/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const details = (r: { json: { error?: { details?: unknown } } }) => r.json.error?.details;
const follow = (recordId: string, token = a.token, entity = 'LEAD') => call(follows.POST, { token, body: { entity, recordId } });
const status = (recordId: string, token = a.token) => call(followStatus.GET, { token, query: { entity: 'LEAD', recordId } });
const inbox = async (token: string) => (await call(notifications.GET, { token })).json.items as { id: string; type: string; title: string; leadId: string | null; actor: { name: string } | null }[];
const patchLead = (id: string, body: object, token = a.token) => call(leadItem.PATCH, { token, params: { id }, body, method: 'PATCH' });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('follows R1', () => {
  it('关注、取消、列表与上限 / follow, unfollow, list and limit', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const lead = (await call(leads.POST, { token: a.token, body: { name: '关注线索' } })).json;
    const repLead = (await call(leads.POST, { token: rep.token, body: { name: '销售线索' } })).json;

    expect((await status(lead.id)).json).toEqual({ following: false, followers: 0 });
    expect((await follow(lead.id)).json).toEqual({ following: true, followers: 1 });
    // 重复关注不变 / following twice changes nothing
    expect((await follow(lead.id)).json).toEqual({ following: true, followers: 1 });
    // 销售看不到管理员的线索：404 / reps cannot follow invisible leads
    expect((await follow(lead.id, rep.token)).status).toBe(404);
    expect((await status(lead.id, rep.token)).status).toBe(404);
    expect((await follow(repLead.id, rep.token)).json).toEqual({ following: true, followers: 1 });
    expect((await follow(repLead.id)).json).toEqual({ following: true, followers: 2 });

    // 我关注的：最新在前，只含可见记录 / my list: newest first, visible records only
    const mine = (await call(follows.GET, { token: a.token })).json.items;
    expect(mine.map((x: { name: string; entity: string }) => [x.entity, x.name])).toEqual([['LEAD', '销售线索'], ['LEAD', '关注线索']]);
    expect((await call(follows.GET, { token: a.token, query: { entity: 'DEAL' } })).json.items).toEqual([]);
    // 记录转给别人后销售看不到，列表中不再显示；仍可取消 / once invisible it leaves the list; unfollowing still works
    await patchLead(repLead.id, { ownerId: a.user.id });
    expect((await call(follows.GET, { token: rep.token })).json.items).toEqual([]);
    expect((await call(follows.DELETE, { token: rep.token, query: { entity: 'LEAD', recordId: repLead.id }, method: 'DELETE' })).status).toBe(204);
    expect(await prisma.recordFollow.count({ where: { userId: rep.user.id } })).toBe(0);

    // 取消（未关注时也是 204）/ unfollow (204 when not following too)
    expect((await call(follows.DELETE, { token: a.token, query: { entity: 'LEAD', recordId: lead.id }, method: 'DELETE' })).status).toBe(204);
    expect((await call(follows.DELETE, { token: a.token, query: { entity: 'LEAD', recordId: lead.id }, method: 'DELETE' })).status).toBe(204);
    expect((await status(lead.id)).json).toEqual({ following: false, followers: 0 });

    // 其他组织 404；输入错误 400 / other tenants 404; bad input 400
    const b = await createTenant('B');
    expect((await follow(lead.id, b.token)).status).toBe(404);
    expect((await call(follows.POST, { token: a.token, body: { entity: 'CONTACT', recordId: lead.id } })).status).toBe(400);
    expect((await call(follows.POST, { token: a.token, body: { entity: 'LEAD', recordId: 'x' } })).status).toBe(400);
    expect((await call(follows.POST, { token: a.token, body: { entity: 'LEAD', recordId: lead.id, userId: rep.user.id } })).status).toBe(400);

    // 上限 500 / limit of 500
    await prisma.lead.createMany({ data: Array.from({ length: 500 }, (_, i) => ({ organizationId: a.org.id, name: `批量${i}`, ownerId: a.user.id })) });
    const bulk = await prisma.lead.findMany({ where: { organizationId: a.org.id, name: { startsWith: '批量' } }, select: { id: true } });
    await prisma.recordFollow.createMany({ data: bulk.map((l) => ({ organizationId: a.org.id, entity: 'LEAD' as const, recordId: l.id, userId: a.user.id })) });
    expect(details(await follow(lead.id))).toEqual({ follow: ['limit'] });
    // 已关注的记录再次关注不受上限影响 / re-following an existing follow is unaffected
    expect((await follow(bulk[0]!.id)).status).toBe(200);
  });

  it('关注者收到修改通知 / followers are notified of changes', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const mgr = await addUser(a.org.id, 'MANAGER', 'mgr');
    const lead = (await call(leads.POST, { token: rep.token, body: { name: '跟踪线索' } })).json;
    await follow(lead.id);
    await follow(lead.id, mgr.token);
    await follow(lead.id, rep.token);

    // 销售修改：管理员与经理收到，销售本人不收到 / the rep's change notifies the admin and manager, not the rep
    await patchLead(lead.id, { company: '甲公司' }, rep.token);
    const followed = async (token: string) => (await inbox(token)).filter((n) => n.type === 'FOLLOWED_UPDATE');
    expect((await followed(a.token)).map((n) => [n.title, n.leadId, n.actor?.name])).toEqual([['跟踪线索', lead.id, rep.user.name]]);
    expect(await followed(mgr.token)).toHaveLength(1);
    expect(await followed(rep.token)).toHaveLength(0);

    // 未读期间不重复；读后再通知 / no repeat while unread; again once read
    await patchLead(lead.id, { company: '乙公司' }, rep.token);
    expect(await followed(a.token)).toHaveLength(1);
    await call(notificationsRead.POST, { token: a.token, body: { all: true } });
    await patchLead(lead.id, { company: '丙公司' }, rep.token);
    expect(await followed(a.token)).toHaveLength(2);
    // 没有实际修改不通知 / no-op updates notify nobody
    await call(notificationsRead.POST, { token: a.token, body: { all: true } });
    await patchLead(lead.id, { company: '丙公司' }, rep.token);
    expect(await followed(a.token)).toHaveLength(2);

    // 管理员把线索转给自己：销售看不到了，不再通知销售 / reassigned away: the rep can no longer see it and is not notified
    await patchLead(lead.id, { ownerId: a.user.id });
    await patchLead(lead.id, { company: '丁公司' }, mgr.token);
    expect(await followed(rep.token)).toHaveLength(0);

    // 删除记录后关注随之删除 / follows go with the deleted record
    await call(leadItem.DELETE, { token: a.token, params: { id: lead.id }, method: 'DELETE' });
    expect(await prisma.recordFollow.count({ where: { recordId: lead.id } })).toBe(0);
  });
});

describe('mentions R1', () => {
  it('提到同事 / mentioning colleagues', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const mgr = await addUser(a.org.id, 'MANAGER', 'mgr');
    const off = await addUser(a.org.id, 'MANAGER', 'off');
    await prisma.user.update({ where: { id: off.user.id }, data: { isActive: false } });
    const b = await createTenant('B');
    const lead = (await call(leads.POST, { token: a.token, body: { name: '提及线索' } })).json;
    const post = (mentions: string[], content = '请跟进') => call(notes.POST, { token: a.token, body: { leadId: lead.id, content, mentions } });

    // 拒绝：其他组织、停用、看不到记录；错误按序号 / refused: other tenant, inactive, no access; errors by index
    expect(details(await post([mgr.user.id, b.user.id]))).toEqual({ 'mentions.1': ['user_not_found'] });
    expect(details(await post([off.user.id]))).toEqual({ 'mentions.0': ['user_not_found'] });
    expect(details(await post([rep.user.id]))).toEqual({ 'mentions.0': ['no_access'] });
    expect((await post(Array.from({ length: 21 }, () => mgr.user.id))).status).toBe(400);
    expect(await prisma.note.count()).toBe(0);

    // 去重；不通知自己 / deduped; the author is not notified
    const note = await post([mgr.user.id, mgr.user.id.toUpperCase(), a.user.id]);
    expect(note.status).toBe(201);
    expect(note.json.mentionedIds).toEqual([mgr.user.id, a.user.id]);
    const mentioned = async (token: string) => (await inbox(token)).filter((n) => n.type === 'MENTIONED');
    expect((await mentioned(mgr.token)).map((n) => [n.title, n.leadId, n.actor?.name])).toEqual([['提及线索', lead.id, a.user.name]]);
    expect(await mentioned(a.token)).toHaveLength(0);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: 'note.create', entityId: note.json.id } });
    expect((log.changes as { mentions: string[] }).mentions).toEqual([mgr.user.id, a.user.id]);
    expect(JSON.stringify(log.changes)).not.toContain('请跟进');

    // 修改：只通知新增提到的人；不提交 mentions 时保持原样 / edits notify new mentions only; omitted mentions are kept
    await call(leadItem.PATCH, { token: a.token, params: { id: lead.id }, body: { ownerId: rep.user.id }, method: 'PATCH' });
    const edited = await call(noteItem.PATCH, { token: a.token, params: { id: note.json.id }, body: { content: '请跟进并报价', mentions: [mgr.user.id, rep.user.id] }, method: 'PATCH' });
    expect(edited.status).toBe(200);
    expect(await mentioned(mgr.token)).toHaveLength(1);
    expect(await mentioned(rep.token)).toHaveLength(1);
    const kept = await call(noteItem.PATCH, { token: a.token, params: { id: note.json.id }, body: { content: '已报价' }, method: 'PATCH' });
    expect(kept.json.mentionedIds).toEqual([mgr.user.id, rep.user.id]);
    const upd = await prisma.auditLog.findMany({ where: { action: 'note.update', entityId: note.json.id }, orderBy: { createdAt: 'asc' } });
    expect((upd[0]!.changes as { fields: { mentions: unknown } }).fields.mentions).toEqual([[mgr.user.id, a.user.id], [mgr.user.id, rep.user.id]]);
    expect((upd[1]!.changes as { fields: Record<string, unknown> }).fields.mentions).toBeUndefined();
  });

  it('新增备注通知关注者 / new notes notify followers', async () => {
    const mgr = await addUser(a.org.id, 'MANAGER', 'mgr');
    const mgr2 = await addUser(a.org.id, 'MANAGER', 'mgr2');
    const lead = (await call(leads.POST, { token: a.token, body: { name: '备注线索' } })).json;
    await follow(lead.id, mgr.token);
    await follow(lead.id, mgr2.token);
    await follow(lead.id);
    // 提到经理 2：经理 2 只收到提及通知，经理收到关注通知，作者都不收到 / mgr2 gets the mention only, mgr the follow notice
    await call(notes.POST, { token: a.token, body: { leadId: lead.id, content: '进展', mentions: [mgr2.user.id] } });
    expect((await inbox(mgr.token)).map((n) => n.type)).toEqual(['FOLLOWED_UPDATE']);
    expect((await inbox(mgr2.token)).map((n) => n.type)).toEqual(['MENTIONED']);
    expect(await inbox(a.token)).toEqual([]);
  });
});
