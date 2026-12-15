/**
 * 工单满意度 第一轮：功能测试（客户在门户中评价已解决的工单、修改评价、未解决与别人的工单被拒绝、输入校验；工单详情显示
 * 评价；主管录入回访、不能覆盖客户评价、销售无权录入；低分通知负责人；审计；统计：数量、平均分、满意率、分布、按负责人、
 * 日期与负责人筛选、只含可见工单）。
 * Ticket satisfaction round 1: functional tests (customers rate resolved tickets in the portal, change the rating,
 * unresolved and others' tickets rejected, input checks; the ticket detail shows the rating; supervisors record
 * follow-ups, never over a customer's rating, reps cannot record; low scores notify the owner; audit; statistics:
 * count, average, satisfied share, distribution, per owner, date and owner filters, visible tickets only).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as accountContacts from '@/app/api/accounts/[id]/contacts/route';
import * as portalInvite from '@/app/api/contacts/[id]/portal/invite/route';
import * as accept from '@/app/api/portal/auth/accept/route';
import * as portalRating from '@/app/api/portal/tickets/[id]/rating/route';
import * as portalTicket from '@/app/api/portal/tickets/[id]/route';
import * as settings from '@/app/api/portal-settings/route';
import * as csat from '@/app/api/tickets/csat/route';
import * as staffRating from '@/app/api/tickets/[id]/rating/route';
import * as ticketItem from '@/app/api/tickets/[id]/route';
import * as tickets from '@/app/api/tickets/route';
import { prisma } from '@/server/db';
import { resetPortalLimiter } from '@/server/portal-auth';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
let mgr: Awaited<ReturnType<typeof addUser>>;
let sales: Awaited<ReturnType<typeof addUser>>;
let acc: { id: string };
let contact: { id: string };
let pt: string;

const newTicket = async (subject: string, extra: object = {}) => (await call(tickets.POST, { token: a.token, body: { subject, accountId: acc.id, contactId: contact.id, ownerId: sales.user.id, ...extra } })).json as { id: string };
const resolve = (id: string) => call(ticketItem.PATCH, { token: a.token, params: { id }, body: { status: 'RESOLVED', resolution: '已处理' }, method: 'PATCH' });
const rate = (id: string, body: object, token = pt) => call(portalRating.PUT, { token, params: { id }, body, method: 'PUT' });
const record = (id: string, body: object, token = mgr.token) => call(staffRating.PUT, { token, params: { id }, body, method: 'PUT' });
const stats = (query: Record<string, string> = {}, token = a.token) => call(csat.GET, { token, query });

beforeEach(async () => {
  await resetDb();
  resetPortalLimiter();
  a = await createTenant('A');
  mgr = await addUser(a.org.id, 'MANAGER', '经理');
  sales = await addUser(a.org.id, 'SALES', '销售');
  acc = (await call(accounts.POST, { token: a.token, body: { name: '远望', ownerId: sales.user.id } })).json;
  contact = (await call(accountContacts.POST, { token: a.token, params: { id: acc.id }, body: { name: '陈客户', email: 'chen@example.com' } })).json;
  await call(settings.PATCH, { token: a.token, body: { isEnabled: true }, method: 'PATCH' });
  const inv = await call(portalInvite.POST, { token: a.token, params: { id: contact.id } });
  pt = (await call(accept.POST, { body: { token: inv.json.token, password: 'Portal-pass-123' } })).json.token;
});

describe('ticket csat R1', () => {
  it('客户评价 / customer ratings', async () => {
    const tk = await newTicket('异响');
    expect((await rate(tk.id, { score: 5 })).json.error.details).toEqual({ ticket: ['not_resolved'] });
    await resolve(tk.id);
    const r = await rate(tk.id, { score: 4, comment: ' 处理很快 ' });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ score: 4, comment: '处理很快', source: 'PORTAL' });
    // 修改评价 / change it
    expect((await rate(tk.id, { score: 5, comment: null })).json).toMatchObject({ score: 5, comment: null });
    expect(await prisma.ticketRating.count()).toBe(1);
    // 门户详情与员工详情 / portal and staff detail
    expect((await call(portalTicket.GET, { token: pt, params: { id: tk.id } })).json.rating).toMatchObject({ score: 5, source: 'PORTAL' });
    expect((await call(ticketItem.GET, { token: a.token, params: { id: tk.id } })).json.rating).toMatchObject({ score: 5, source: 'PORTAL', recordedBy: null });
    // 校验 / validation
    for (const body of [{ score: 0 }, { score: 6 }, { score: 4.5 }, { score: '5' }, {}, { score: 3, comment: 'x'.repeat(1001) }, { score: 3, ownerId: sales.user.id }]) expect((await rate(tk.id, body)).status).toBe(400);
    // 别人的工单、员工令牌、未登录 / others' tickets, staff token, signed out
    const other = (await call(tickets.POST, { token: a.token, body: { subject: '别人的', accountId: acc.id } })).json;
    await resolve(other.id);
    expect((await rate(other.id, { score: 1 })).status).toBe(404);
    expect((await rate(tk.id, { score: 1 }, a.token)).status).toBe(401);
    expect((await call(portalRating.PUT, { params: { id: tk.id }, body: { score: 1 }, method: 'PUT' })).status).toBe(401);
    // 审计 / audit
    const logs = await prisma.auditLog.findMany({ where: { action: 'ticket.rating', entityId: tk.id }, orderBy: { createdAt: 'asc' } });
    expect(logs.map((l) => (l.changes as { score: unknown[] }).score)).toEqual([[null, 4], [4, 5]]);
    expect(logs.every((l) => l.actorId === null)).toBe(true);
  });

  it('回访录入与低分通知 / follow-ups and low-score notifications', async () => {
    const tk = await newTicket('漏油');
    await resolve(tk.id);
    expect((await record(tk.id, { score: 3 }, sales.token)).status).toBe(403);
    const r = await record(tk.id, { score: 2, comment: '电话回访：等待时间长' });
    expect(r.json).toMatchObject({ score: 2, source: 'STAFF' });
    expect((await call(ticketItem.GET, { token: a.token, params: { id: tk.id } })).json.rating.recordedBy.name).toBe(mgr.user.name);
    // 低分通知负责人 / the owner is notified
    expect(await prisma.notification.count({ where: { userId: sales.user.id, type: 'TICKET_RATING', ticketId: tk.id } })).toBe(1);
    // 门户不显示员工录入 / the portal does not show staff entries
    expect((await call(portalTicket.GET, { token: pt, params: { id: tk.id } })).json.rating).toBeNull();
    // 客户评价覆盖员工录入，之后员工不能再改 / the customer overrides staff entries; staff cannot change it afterwards
    expect((await rate(tk.id, { score: 5 })).json.source).toBe('PORTAL');
    expect((await record(tk.id, { score: 1 })).json.error.details).toEqual({ rating: ['customer'] });
    expect((await prisma.ticketRating.findFirstOrThrow()).score).toBe(5);
    // 高分不通知；未解决不能录入 / high scores do not notify; unresolved cannot be recorded
    expect(await prisma.notification.count({ where: { type: 'TICKET_RATING' } })).toBe(1);
    const open = await newTicket('未解决');
    expect((await record(open.id, { score: 4 })).status).toBe(409);
    const b = await createTenant('B');
    expect((await record(tk.id, { score: 4 }, b.token)).status).toBe(404);
  });

  it('统计 / statistics', async () => {
    const scores = [5, 4, 4, 2, 1];
    for (const [i, s] of scores.entries()) {
      const tk = await newTicket(`工单${i}`, i === 4 ? { ownerId: mgr.user.id } : {});
      await resolve(tk.id);
      await rate(tk.id, { score: s });
    }
    const all = (await stats()).json;
    expect(all).toMatchObject({ count: 5, average: 3.2, satisfiedPercent: 60, distribution: [1, 1, 0, 2, 1] });
    expect(all.byOwner).toEqual([
      { ownerId: sales.user.id, name: sales.user.name, count: 4, average: 3.8 },
      { ownerId: mgr.user.id, name: mgr.user.name, count: 1, average: 1 },
    ]);
    expect(all.recent).toHaveLength(5);
    expect((await stats({ ownerId: mgr.user.id })).json).toMatchObject({ count: 1, average: 1, satisfiedPercent: 0 });
    // 日期筛选（UTC）/ date filter (UTC)
    const today = new Date().toISOString().slice(0, 10);
    expect((await stats({ from: today, to: today })).json.count).toBe(5);
    expect((await stats({ from: '2000-01-01', to: '2000-01-31' })).json).toMatchObject({ count: 0, average: null, satisfiedPercent: null, distribution: [0, 0, 0, 0, 0] });
    expect((await stats({ from: '2026-02-01', to: '2026-01-01' })).status).toBe(400);
    expect((await stats({ from: 'bad' })).status).toBe(400);
    // 只含可见工单：另一位销售看不到 / visible tickets only: another rep sees none
    const rep2 = await addUser(a.org.id, 'SALES', '销售二');
    expect((await stats({}, rep2.token)).json.count).toBe(0);
    expect((await stats({}, sales.token)).json.count).toBe(4);
    expect((await call(csat.GET, {})).status).toBe(401);
  });
});
