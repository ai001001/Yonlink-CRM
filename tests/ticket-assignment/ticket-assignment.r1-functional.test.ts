/**
 * 工单分配规则 第一轮：功能测试（规则保存与校验、权限、审计、租户隔离、与线索规则互不影响；新建工单未指定负责人时按规则：
 * 条件匹配（优先级、类型、渠道、客户、主题包含）、轮流、未解决最少、停用的负责人跳过、未命中时由创建人负责、指定负责人时
 * 不按规则；按规则重新分配：通知、审计、已解决不再分配、未命中 409）。
 * Ticket assignment rules round 1: functional tests (saving and validation, permissions, audit, tenant isolation, no
 * interference with lead rules; new tickets without an owner follow the rules: matching on priority, type, channel,
 * account and subject, round robin, fewest open, inactive users skipped, the creator when nothing matches, explicit
 * owners win; reassign by rules: notification, audit, resolved tickets refused, no match 409).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as leadRules from '@/app/api/assignment-rules/route';
import * as notifications from '@/app/api/notifications/route';
import * as reassign from '@/app/api/tickets/[id]/reassign/route';
import * as ticketItem from '@/app/api/tickets/[id]/route';
import * as rulesRoute from '@/app/api/tickets/assignment-rules/route';
import * as tickets from '@/app/api/tickets/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const details = (r: { json: { error?: { details?: unknown } } }) => r.json.error?.details;
const save = (rules: object[], token = a.token) => call(rulesRoute.PUT, { token, body: { rules }, method: 'PUT' });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('ticket assignment R1', () => {
  it('规则维护 / maintaining rules', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const mgr = await addUser(a.org.id, 'MANAGER', 'mgr');
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '大客户' } })).json;
    expect((await save([{ name: 'x', userIds: [rep.user.id] }], rep.token)).status).toBe(403);
    expect((await save([{ name: 'x', userIds: [] }])).status).toBe(400);
    expect((await save([{ name: 'x', userIds: [rep.user.id], strategy: 'RANDOM' }])).status).toBe(400);
    expect((await save([{ name: 'x', userIds: [rep.user.id], conditions: [{ field: 'priority', op: 'EQUALS', value: 'NOPE' }] }])).status).toBe(400);
    expect((await save([{ name: 'x', userIds: [rep.user.id], conditions: [{ field: 'subject', op: 'LIKE', value: 'a' }] }])).status).toBe(400);
    const b = await createTenant('B');
    expect(details(await save([{ name: 'x', userIds: [b.user.id] }]))).toEqual({ 'rules.0.userIds': ['user_not_found'] });
    const bAcc = (await call(accounts.POST, { token: b.token, body: { name: '别家' } })).json;
    expect(details(await save([{ name: 'x', userIds: [rep.user.id], conditions: [{ field: 'account', op: 'EQUALS', value: bAcc.id }] }]))).toEqual({ 'rules.0.conditions.0': ['not_found'] });

    const ok = await save([{ name: '大客户专人', strategy: 'LEAST_OPEN', userIds: [rep.user.id, mgr.user.id], conditions: [{ field: 'account', op: 'EQUALS', value: acc.id }] }, { name: '兜底', userIds: [mgr.user.id] }], mgr.token);
    expect(ok.status).toBe(200);
    expect(ok.json.rules.map((r: { name: string; strategy: string; users: { name: string }[] }) => [r.name, r.strategy, r.users.map((u) => u.name)])).toEqual([['大客户专人', 'LEAST_OPEN', [rep.user.name, mgr.user.name]], ['兜底', 'ROUND_ROBIN', [mgr.user.name]]]);
    expect(ok.json.names.account).toEqual({ [acc.id]: '大客户' });
    expect((await call(rulesRoute.GET, { token: rep.token })).json.rules).toHaveLength(2);
    expect((await call(rulesRoute.GET, { token: b.token })).json.rules).toEqual([]);
    // 与线索规则互不影响 / lead rules are unaffected
    await call(leadRules.PUT, { token: a.token, body: { rules: [{ name: '线索规则', userIds: [rep.user.id] }] }, method: 'PUT' });
    expect((await call(rulesRoute.GET, { token: a.token })).json.rules).toHaveLength(2);
    expect((await call(leadRules.GET, { token: a.token })).json.rules.map((r: { name: string }) => r.name)).toEqual(['线索规则']);
    // 线索规则不能用“未解决最少”（数据库约束）/ lead rules cannot use LEAST_OPEN (DB check)
    await expect(prisma.assignmentRule.updateMany({ where: { organizationId: a.org.id, entity: 'LEAD' }, data: { strategy: 'LEAST_OPEN' } })).rejects.toThrow();
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: 'assignment.update' }, orderBy: { createdAt: 'asc' } });
    expect(log.changes).toMatchObject({ entity: 'TICKET', count: 2 });
  });

  it('新建工单按规则分配 / new tickets follow the rules', async () => {
    const u1 = await addUser(a.org.id, 'SALES', 'u1');
    const u2 = await addUser(a.org.id, 'SALES', 'u2');
    const u3 = await addUser(a.org.id, 'SALES', 'u3');
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '普通客户' } })).json;
    const vip = (await call(accounts.POST, { token: a.token, body: { name: 'VIP 客户' } })).json;
    await save([
      { name: '紧急问题', conditions: [{ field: 'priority', op: 'EQUALS', value: 'URGENT' }, { field: 'type', op: 'EQUALS', value: 'PROBLEM' }], userIds: [u1.user.id, u2.user.id] },
      { name: 'VIP', conditions: [{ field: 'account', op: 'EQUALS', value: vip.id }], strategy: 'LEAST_OPEN', userIds: [u2.user.id, u3.user.id] },
      { name: '邮件退款', conditions: [{ field: 'channel', op: 'EQUALS', value: 'EMAIL' }, { field: 'subject', op: 'CONTAINS', value: '退款' }], userIds: [u3.user.id] },
    ]);
    const create = (body: object) => call(tickets.POST, { token: a.token, body: { accountId: acc.id, subject: '问题', ...body } }).then((r) => r.json);
    // 轮流 / round robin
    const owners = [];
    for (let i = 0; i < 3; i++) owners.push((await create({ priority: 'URGENT', type: 'PROBLEM' })).ownerId);
    expect(owners).toEqual([u1.user.id, u2.user.id, u1.user.id]);
    // 部分条件不满足：不命中；未命中由创建人负责 / partial match fails; no match = the creator
    expect((await create({ priority: 'URGENT', type: 'QUESTION' })).ownerId).toBe(a.user.id);
    // 主题包含（不区分大小写、去空格）/ subject contains
    expect((await create({ channel: 'EMAIL', subject: '  申请退款 ' })).ownerId).toBe(u3.user.id);
    // 未解决最少：u2 已有 1 个未解决（上面轮流分到的），u3 有 1 个；相同时按顺序 → u2；再建一个后 u3 更少 → u3
    // fewest open: u2 and u3 tie at 1 → u2 by order; then u3 has fewer → u3
    expect((await create({ accountId: vip.id })).ownerId).toBe(u2.user.id);
    expect((await create({ accountId: vip.id })).ownerId).toBe(u3.user.id);
    // 已解决的工单不计入 / resolved tickets do not count
    const u2Tickets = await prisma.ticket.findMany({ where: { ownerId: u2.user.id } });
    await prisma.ticket.updateMany({ where: { id: { in: u2Tickets.map((t) => t.id) } }, data: { status: 'RESOLVED', resolution: '已处理', resolvedAt: new Date() } });
    expect((await create({ accountId: vip.id })).ownerId).toBe(u2.user.id);
    // 停用的负责人跳过 / inactive users are skipped
    await prisma.user.update({ where: { id: u1.user.id }, data: { isActive: false } });
    expect((await create({ priority: 'URGENT', type: 'PROBLEM' })).ownerId).toBe(u2.user.id);
    // 指定负责人或明确不分配时不按规则 / explicit owners (or none) win
    expect((await create({ priority: 'URGENT', type: 'PROBLEM', ownerId: u3.user.id })).ownerId).toBe(u3.user.id);
    expect((await create({ priority: 'URGENT', type: 'PROBLEM', ownerId: null })).ownerId).toBeNull();
    // 审计记录命中的规则 / the audit names the rule
    const t = (await create({ priority: 'URGENT', type: 'PROBLEM' }));
    expect((await prisma.auditLog.findFirstOrThrow({ where: { action: 'ticket.create', entityId: t.id } })).changes).toMatchObject({ rule: '紧急问题' });
  });

  it('按规则重新分配 / reassigning by the rules', async () => {
    const u1 = await addUser(a.org.id, 'SALES', 'u1');
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
    const t = (await call(tickets.POST, { token: a.token, body: { accountId: acc.id, subject: '旧工单' } })).json;
    expect(t.ownerId).toBe(a.user.id);
    expect(details(await call(reassign.POST, { token: a.token, params: { id: t.id } }))).toEqual({ ownerId: ['no_rule_matched'] });
    await save([{ name: '全部', userIds: [u1.user.id] }]);
    expect((await call(reassign.POST, { token: rep.token, params: { id: t.id } })).status).toBe(403);
    const r = await call(reassign.POST, { token: a.token, params: { id: t.id } });
    expect(r.json).toEqual({ ownerId: u1.user.id, rule: '全部', changed: true });
    expect((await call(notifications.GET, { token: u1.token })).json.items.map((n: { type: string; ticketId: string }) => [n.type, n.ticketId])).toEqual([['ASSIGNED', t.id]]);
    expect((await prisma.auditLog.findFirstOrThrow({ where: { action: 'ticket.update', entityId: t.id } })).changes).toMatchObject({ rule: '全部', fields: { ownerId: [a.user.id, u1.user.id] } });
    // 已解决不再分配；其他组织 404 / resolved refused; other tenants 404
    await call(ticketItem.PATCH, { token: a.token, params: { id: t.id }, body: { status: 'RESOLVED', resolution: '完成' }, method: 'PATCH' });
    expect(details(await call(reassign.POST, { token: a.token, params: { id: t.id } }))).toEqual({ status: ['resolved'] });
    const b = await createTenant('B');
    expect((await call(reassign.POST, { token: b.token, params: { id: t.id } })).status).toBe(404);
  });
});
