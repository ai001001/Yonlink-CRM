/**
 * 工单满意度 第二轮：集成测试（重新打开后不能评价、再解决后可重新评价；客户与主管同时提交时客户评价保留；删除工单时评价
 * 一并删除；关闭门户后不能评价；负责人停用时不通知；工单列表与导出不受影响；演示数据）。
 * Ticket satisfaction round 2: integration tests (no rating after a reopen, rating again after a new resolution; a
 * customer and a supervisor submitting together keep the customer's rating; deleting a ticket removes its rating; no
 * rating once the portal is off; no notification for inactive owners; the ticket list still works; demo data).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as accountContacts from '@/app/api/accounts/[id]/contacts/route';
import * as portalInvite from '@/app/api/contacts/[id]/portal/invite/route';
import * as accept from '@/app/api/portal/auth/accept/route';
import * as portalRating from '@/app/api/portal/tickets/[id]/rating/route';
import * as portalTicket from '@/app/api/portal/tickets/[id]/route';
import * as settings from '@/app/api/portal-settings/route';
import * as staffRating from '@/app/api/tickets/[id]/rating/route';
import * as ticketItem from '@/app/api/tickets/[id]/route';
import * as tickets from '@/app/api/tickets/route';
import * as portalComments from '@/app/api/portal/tickets/[id]/comments/route';
import * as userItem from '@/app/api/admin/users/[id]/route';
import { DEMO_ORG_NAME } from '../../prisma/demo-data';
import { seedDemo } from '../../prisma/seed-demo';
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

describe('ticket csat R2', () => {
  it('重新打开与再次评价 / reopen and rate again', async () => {
    const tk = await newTicket('异响');
    await resolve(tk.id);
    await rate(tk.id, { score: 2 });
    // 客户回复后工单重新打开，不能评价 / a customer reply reopens it; no rating meanwhile
    expect((await call(portalComments.POST, { token: pt, params: { id: tk.id }, body: { body: '还是有问题' } })).json.reopened).toBe(true);
    expect((await rate(tk.id, { score: 3 })).status).toBe(409);
    // 原评价保留 / the old rating stays
    expect((await call(portalTicket.GET, { token: pt, params: { id: tk.id } })).json.rating.score).toBe(2);
    await resolve(tk.id);
    expect((await rate(tk.id, { score: 5 })).json.score).toBe(5);
    expect(await prisma.ticketRating.count()).toBe(1);
    // 已关闭也可以评价 / closed tickets may be rated
    await call(ticketItem.PATCH, { token: a.token, params: { id: tk.id }, body: { status: 'CLOSED' }, method: 'PATCH' });
    expect((await rate(tk.id, { score: 4 })).status).toBe(200);
  });

  it('并发 / concurrency', async () => {
    for (let i = 0; i < 5; i++) {
      const tk = await newTicket(`并发${i}`);
      await resolve(tk.id);
      const [c, s] = await Promise.all([rate(tk.id, { score: 5 }), record(tk.id, { score: 1 })]);
      expect(c.status).toBe(200);
      const row = await prisma.ticketRating.findFirstOrThrow({ where: { ticketId: tk.id } });
      // 客户评价总是保留 / the customer's rating always stays
      expect([row.source, row.score]).toEqual(['PORTAL', 5]);
      expect([200, 409]).toContain(s.status);
    }
  });

  it('删除、关闭门户与停用负责人 / deletion, portal off and inactive owners', async () => {
    const tk = await newTicket('删除');
    await resolve(tk.id);
    await rate(tk.id, { score: 4 });
    expect((await call(ticketItem.DELETE, { token: a.token, params: { id: tk.id }, method: 'DELETE' })).status).toBe(204);
    expect(await prisma.ticketRating.count()).toBe(0);
    // 停用负责人：低分不通知 / inactive owner: no notification
    const tk2 = await newTicket('停用');
    await resolve(tk2.id);
    await call(userItem.PATCH, { token: a.token, params: { id: sales.user.id }, body: { isActive: false }, method: 'PATCH' });
    expect((await rate(tk2.id, { score: 1 })).status).toBe(200);
    expect(await prisma.notification.count({ where: { type: 'TICKET_RATING' } })).toBe(0);
    // 关闭门户后不能评价 / no rating once the portal is off
    await call(settings.PATCH, { token: a.token, body: { isEnabled: false }, method: 'PATCH' });
    expect((await rate(tk2.id, { score: 5 })).status).toBe(401);
    // 工单列表带评价 / the list carries ratings
    const list = (await call(tickets.GET, { token: a.token })).json.items;
    expect(list.find((x: { id: string }) => x.id === tk2.id).rating.score).toBe(1);
  });

  it('演示数据 / demo data', async () => {
    await seedDemo();
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const rows = await prisma.ticketRating.findMany({ where: { organizationId: org.id }, include: { ticket: { select: { status: true } } } });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.source === 'STAFF' && ['RESOLVED', 'CLOSED'].includes(r.ticket.status) && (r.comment === null || r.comment.startsWith('【演示】')))).toBe(true);
    await seedDemo({ reset: true });
    expect(await prisma.ticketRating.count({ where: { organizationId: org.id } })).toBe(rows.length);
  });
});
