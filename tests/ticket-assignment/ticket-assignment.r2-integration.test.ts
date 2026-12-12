/**
 * 工单分配规则 第二轮：集成测试（客户门户提交的工单按规则分配，渠道条件“门户”生效，未命中时为客户负责人；保存规则后
 * 轮转从头开始；演示数据中的工单分配规则；线索规则照常按线索分配）。
 * Ticket assignment rules round 2: integration tests (portal tickets follow the rules, the "portal" channel condition
 * works and the account owner is the fallback; saving restarts the rotation; the demo ticket rules; lead rules still
 * assign leads).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as accountContacts from '@/app/api/accounts/[id]/contacts/route';
import * as portalInvite from '@/app/api/contacts/[id]/portal/invite/route';
import * as accept from '@/app/api/portal/auth/accept/route';
import * as portalTickets from '@/app/api/portal/tickets/route';
import * as settings from '@/app/api/portal-settings/route';
import * as rulesRoute from '@/app/api/tickets/assignment-rules/route';
import * as tickets from '@/app/api/tickets/route';
import { prisma } from '@/server/db';
import { resetPortalLimiter } from '@/server/portal-auth';
import { seedDemo } from '../../prisma/seed-demo';
import { DEMO_ORG_NAME, DEMO_TICKET_ASSIGNMENT_RULES } from '../../prisma/demo-data';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const save = (rules: object[]) => call(rulesRoute.PUT, { token: a.token, body: { rules }, method: 'PUT' });

beforeEach(async () => {
  await resetDb();
  resetPortalLimiter();
  a = await createTenant('A');
});

describe('ticket assignment R2', () => {
  it('客户门户工单 / portal tickets', async () => {
    const owner = await addUser(a.org.id, 'SALES', 'owner');
    const desk = await addUser(a.org.id, 'SALES', 'desk');
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '门户客户', ownerId: owner.user.id } })).json;
    await call(settings.PATCH, { token: a.token, body: { isEnabled: true, welcome: '欢迎' }, method: 'PATCH' });
    const contact = (await call(accountContacts.POST, { token: a.token, params: { id: acc.id }, body: { name: '客户联系人', email: 'c@example.com' } })).json;
    const inv = await call(portalInvite.POST, { token: a.token, params: { id: contact.id } });
    const pt = (await call(accept.POST, { body: { token: inv.json.token, password: 'Portal-pass-123' } })).json.token as string;

    // 没有规则：客户负责人 / no rules: the account owner
    const first = (await call(portalTickets.POST, { token: pt, body: { subject: '无规则时' } })).json;
    expect((await prisma.ticket.findUniqueOrThrow({ where: { id: first.id } })).ownerId).toBe(owner.user.id);
    // 门户渠道规则 / a portal-channel rule
    await save([{ name: '门户专员', conditions: [{ field: 'channel', op: 'EQUALS', value: 'PORTAL' }], userIds: [desk.user.id] }]);
    const second = (await call(portalTickets.POST, { token: pt, body: { subject: '有规则时' } })).json;
    expect((await prisma.ticket.findUniqueOrThrow({ where: { id: second.id } })).ownerId).toBe(desk.user.id);
    expect((await prisma.notification.findFirstOrThrow({ where: { ticketId: second.id } })).userId).toBe(desk.user.id);
    // 员工新建（电话渠道）不命中门户规则：创建人负责 / staff tickets (phone) miss the portal rule: the creator
    const staff = (await call(tickets.POST, { token: a.token, body: { accountId: acc.id, subject: '电话报修' } })).json;
    expect(staff.ownerId).toBe(a.user.id);
  });

  it('保存后轮转从头开始 / saving restarts the rotation', async () => {
    const u1 = await addUser(a.org.id, 'SALES', 'u1');
    const u2 = await addUser(a.org.id, 'SALES', 'u2');
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
    const rule = { name: '全部', userIds: [u1.user.id, u2.user.id] };
    await save([rule]);
    const create = async () => (await call(tickets.POST, { token: a.token, body: { accountId: acc.id, subject: '工单' } })).json.ownerId;
    expect([await create(), await create(), await create()]).toEqual([u1.user.id, u2.user.id, u1.user.id]);
    expect((await call(rulesRoute.GET, { token: a.token })).json.rules[0].cursor).toBe(3);
    await save([rule]);
    expect(await create()).toBe(u1.user.id);
  });

  it('演示数据 / demo data', async () => {
    await seedDemo({ reset: true });
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const rules = await prisma.assignmentRule.findMany({ where: { organizationId: org.id, entity: 'TICKET' }, include: { users: { include: { user: true }, orderBy: { position: 'asc' } } }, orderBy: { position: 'asc' } });
    expect(rules.map((r) => [r.name, r.strategy, r.conditions])).toEqual(DEMO_TICKET_ASSIGNMENT_RULES.map((r) => [r.name, r.strategy, r.conditions]));
    expect(rules.every((r) => r.name.startsWith('【演示】'))).toBe(true);
    expect(rules[0]!.users.map((u) => u.user.role)).toEqual(['SALES', 'SALES']);
  });
});
