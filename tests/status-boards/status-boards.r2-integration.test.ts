/**
 * 线索与工单看板 第二轮：集成测试（看板上的移动即修改状态：线索被流程蓝图控制、锁定规则或待审批时被拒，成功后列的数量
 * 随之变化；字段权限隐藏的线索字段不出现在卡片上；工单移到已解决须有解决方案，带上后成功并记录解决时间；演示数据中
 * 看板各列数量与库中一致）。
 * Lead and ticket boards round 2: integration tests (a move is a status change: blueprints, lock rules and pending
 * approvals refuse it, successful moves change the counts; fields hidden by field security never reach the cards;
 * resolving a ticket needs a resolution and records the resolved time; demo column counts match the database).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as processes from '@/app/api/approval-processes/route';
import * as blueprints from '@/app/api/blueprints/route';
import * as fieldPerms from '@/app/api/field-permissions/route';
import * as leadBoard from '@/app/api/leads/board/route';
import * as leadItem from '@/app/api/leads/[id]/route';
import * as leads from '@/app/api/leads/route';
import * as approvals from '@/app/api/record-approvals/route';
import * as recallRoute from '@/app/api/record-approvals/[id]/recall/route';
import * as locks from '@/app/api/record-locks/route';
import * as ticketBoard from '@/app/api/tickets/board/route';
import * as ticketItem from '@/app/api/tickets/[id]/route';
import * as tickets from '@/app/api/tickets/route';
import { prisma } from '@/server/db';
import { hashToken } from '@/server/auth';
import { seedDemo } from '../../prisma/seed-demo';
import { DEMO_ORG_NAME } from '../../prisma/demo-data';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
type Col = { status: string; count: number; items: Record<string, unknown>[] };
const count = (cols: Col[], status: string) => cols.find((c) => c.status === status)!.count;
const leadCols = async (token = a.token) => (await call(leadBoard.GET, { token })).json.columns as Col[];
const move = (id: string, status: string, token = a.token) => call(leadItem.PATCH, { token, params: { id }, body: { status }, method: 'PATCH' });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('status boards R2', () => {
  it('线索移动：锁定、审批与蓝图 / lead moves: locks, approvals and blueprints', async () => {
    const mgr = await addUser(a.org.id, 'MANAGER', 'mgr');
    const lead = (await call(leads.POST, { token: mgr.token, body: { name: '看板线索' } })).json;
    const locked = (await call(leads.POST, { token: mgr.token, body: { name: '锁定线索', status: 'QUALIFIED' } })).json;
    // 成功移动后数量变化 / a successful move changes the counts
    expect((await move(lead.id, 'CONTACTED', mgr.token)).status).toBe(200);
    let cols = await leadCols(mgr.token);
    expect([count(cols, 'NEW'), count(cols, 'CONTACTED'), count(cols, 'QUALIFIED')]).toEqual([0, 1, 1]);

    // 锁定规则：合格线索锁定 / lock rule: qualified leads are locked
    await call(locks.POST, { token: a.token, body: { name: '合格锁定', entity: 'LEAD', conditions: [{ field: 'status', op: 'EQUALS', value: 'QUALIFIED' }] } });
    const r = await move(locked.id, 'UNQUALIFIED', mgr.token);
    expect([r.status, r.json.error.code]).toEqual([423, 'RECORD_LOCKED']);

    // 待审批 / pending approval
    await call(processes.POST, { token: a.token, body: { name: '联系审批', entity: 'LEAD', conditions: [{ field: 'status', op: 'EQUALS', value: 'CONTACTED' }], approverRole: 'MANAGER' } });
    const req = (await call(approvals.POST, { token: mgr.token, body: { entity: 'LEAD', recordId: lead.id } })).json;
    expect((await move(lead.id, 'QUALIFIED', mgr.token)).json.error.code).toBe('APPROVAL_PENDING');
    await call(recallRoute.POST, { token: mgr.token, params: { id: req.id } });

    // 流程蓝图控制状态：看板移动被拒 / a blueprint controls the status: board moves are refused
    const bp = await call(blueprints.POST, { token: a.token, body: { name: '线索流程', entity: 'LEAD', isActive: true, transitions: [{ name: '确认合格', from: ['CONTACTED'], to: 'QUALIFIED', roles: ['ADMIN', 'MANAGER', 'SALES'] }] } });
    expect(bp.status).toBe(201);
    const refused = await move(lead.id, 'QUALIFIED', mgr.token);
    expect(refused.json.error.code).toBe('BLUEPRINT_CONTROLLED');
    cols = await leadCols(mgr.token);
    expect(count(cols, 'CONTACTED')).toBe(1);
  });

  it('字段权限 / field security', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    await call(leads.POST, { token: rep.token, body: { name: '带电话的线索', phone: '13800000000', email: 'x@example.com' } });
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'LEAD', role: 'SALES', rules: { phone: 'HIDDEN' } }, method: 'PUT' });
    const card = (await leadCols(rep.token)).find((c) => c.status === 'NEW')!.items[0]!;
    expect(card.name).toBe('带电话的线索');
    expect('phone' in card).toBe(false);
    expect(card.email).toBe('x@example.com');
    expect((await leadCols()).find((c) => c.status === 'NEW')!.items[0]!.phone).toBe('13800000000');
  });

  it('工单解决 / resolving tickets', async () => {
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
    const tk = (await call(tickets.POST, { token: a.token, body: { accountId: acc.id, subject: '设备异响' } })).json;
    const patch = (body: object) => call(ticketItem.PATCH, { token: a.token, params: { id: tk.id }, body, method: 'PATCH' });
    expect((await patch({ status: 'RESOLVED' })).json.error.details).toEqual({ resolution: ['required'] });
    const done = await patch({ status: 'RESOLVED', resolution: '更换轴承' });
    expect(done.status).toBe(200);
    expect(done.json.resolvedAt).toBeTruthy();
    const cols = (await call(ticketBoard.GET, { token: a.token })).json.columns as Col[];
    expect([count(cols, 'OPEN'), count(cols, 'RESOLVED')]).toEqual([0, 1]);
    // 已有解决方案时可直接关闭 / with a resolution it can be closed directly
    expect((await patch({ status: 'CLOSED' })).status).toBe(200);
  });

  it('演示数据 / demo data', async () => {
    await seedDemo({ reset: true });
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const admin = await prisma.user.findFirstOrThrow({ where: { organizationId: org.id, role: 'ADMIN' } });
    const token = `t-${admin.id}-${Date.now()}`;
    await prisma.session.create({ data: { userId: admin.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 3600_000) } });
    const lc = await leadCols(token);
    for (const c of lc) expect(c.count, c.status).toBe(await prisma.lead.count({ where: { organizationId: org.id, status: c.status as never } }));
    expect(lc.reduce((n, c) => n + c.count, 0)).toBeGreaterThan(0);
    const tc = (await call(ticketBoard.GET, { token })).json.columns as Col[];
    for (const c of tc) expect(c.count, c.status).toBe(await prisma.ticket.count({ where: { organizationId: org.id, status: c.status as never } }));
  });
});
