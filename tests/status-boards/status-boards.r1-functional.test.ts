/**
 * 线索与工单看板 第一轮：功能测试（线索看板：五个状态按顺序分列、数量、最新在前、每列上限与“另有”、搜索与来源和负责人
 * 筛选、销售只看自己的、其他组织为空、输入校验；工单看板：五个状态分列、截止时间早的在前且无截止时间排后、逾期标记、
 * 优先级与负责人筛选、可见范围）。
 * Lead and ticket boards round 1: functional tests (lead board: five status columns in order, counts, newest first,
 * the per-column limit and "more", search plus source and owner filters, reps see their own, other tenants see
 * nothing, input checks; ticket board: five status columns, earliest due first with undated last, the overdue flag,
 * priority and owner filters, visibility).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as leadBoard from '@/app/api/leads/board/route';
import * as leads from '@/app/api/leads/route';
import * as ticketBoard from '@/app/api/tickets/board/route';
import * as tickets from '@/app/api/tickets/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
type Col = { status: string; count: number; items: { name?: string; subject?: string; overdue?: boolean }[]; hasMore: boolean };
const leadCols = async (query: Record<string, string> = {}, token = a.token) => (await call(leadBoard.GET, { token, query })).json.columns as Col[];
const ticketCols = async (query: Record<string, string> = {}, token = a.token) => (await call(ticketBoard.GET, { token, query })).json.columns as Col[];
const summary = (cols: Col[], field: 'name' | 'subject') => Object.fromEntries(cols.map((c) => [c.status, [c.count, c.items.map((i) => i[field])]]));

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('status boards R1', () => {
  it('线索看板 / lead board', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const add = (body: object, token = a.token) => call(leads.POST, { token, body }).then((r) => r.json);
    await add({ name: '新线索一', source: 'WEBSITE' });
    await add({ name: '新线索二', source: 'REFERRAL' });
    await add({ name: '已联系', status: 'CONTACTED', company: '星河' });
    await add({ name: '销售的线索', status: 'QUALIFIED' }, rep.token);
    // 已转化（直接写库模拟转化结果）/ converted (written directly to mimic a conversion)
    const conv = await add({ name: '已转化线索' });
    await prisma.lead.update({ where: { id: conv.id }, data: { status: 'CONVERTED', convertedAt: new Date() } });

    const cols = await leadCols();
    expect(cols.map((c) => c.status)).toEqual(['NEW', 'CONTACTED', 'QUALIFIED', 'UNQUALIFIED', 'CONVERTED']);
    expect(summary(cols, 'name')).toEqual({
      NEW: [2, ['新线索二', '新线索一']],
      CONTACTED: [1, ['已联系']],
      QUALIFIED: [1, ['销售的线索']],
      UNQUALIFIED: [0, []],
      CONVERTED: [1, ['已转化线索']],
    });

    // 搜索与筛选 / search and filters
    expect(summary(await leadCols({ q: '星河' }), 'name').CONTACTED).toEqual([1, ['已联系']]);
    expect(summary(await leadCols({ source: 'REFERRAL' }), 'name').NEW).toEqual([1, ['新线索二']]);
    expect((await leadCols({ ownerId: rep.user.id })).reduce((n, c) => n + c.count, 0)).toBe(1);
    // 销售只看自己的 / reps see their own
    expect((await leadCols({}, rep.token)).filter((c) => c.count).map((c) => [c.status, c.count])).toEqual([['QUALIFIED', 1]]);
    // 每列上限 / per-column limit
    const limited = (await leadCols({ limit: '1' })).find((c) => c.status === 'NEW')!;
    expect([limited.count, limited.items.length, limited.hasMore]).toEqual([2, 1, true]);
    // 其他组织为空；输入校验 / other tenants see nothing; input checks
    const b = await createTenant('B');
    expect((await leadCols({}, b.token)).every((c) => c.count === 0)).toBe(true);
    expect((await call(leadBoard.GET, { token: a.token, query: { limit: '500' } })).status).toBe(400);
    expect((await call(leadBoard.GET, { token: a.token, query: { status: 'NEW' } })).status).toBe(400);
    expect((await call(leadBoard.GET, {})).status).toBe(401);
  });

  it('工单看板 / ticket board', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
    const repAcc = (await call(accounts.POST, { token: rep.token, body: { name: '销售客户' } })).json;
    const add = (body: object, token = a.token) => call(tickets.POST, { token, body: { accountId: acc.id, ...body } }).then((r) => r.json);
    const day = 86_400_000;
    await add({ subject: '无截止', dueAt: null });
    await add({ subject: '明天截止', dueAt: new Date(Date.now() + day).toISOString() });
    await add({ subject: '已逾期', dueAt: new Date(Date.now() - day).toISOString(), priority: 'URGENT' });
    const doing = await add({ subject: '处理中' });
    await prisma.ticket.update({ where: { id: doing.id }, data: { status: 'IN_PROGRESS' } });
    await call(tickets.POST, { token: rep.token, body: { accountId: repAcc.id, subject: '销售的工单' } });

    const cols = await ticketCols();
    expect(cols.map((c) => c.status)).toEqual(['OPEN', 'IN_PROGRESS', 'WAITING_CUSTOMER', 'RESOLVED', 'CLOSED']);
    const open = cols.find((c) => c.status === 'OPEN')!;
    // 截止早的在前，无截止的排后并按最新在前（管理员也看到销售的工单）/ earliest due first, undated last and newest first (the admin sees the rep's ticket too)
    expect(open.items.map((i) => i.subject)).toEqual(['已逾期', '明天截止', '销售的工单', '无截止']);
    expect(open.items.find((i) => i.subject === '已逾期')?.overdue).toBe(true);
    expect(open.items.find((i) => i.subject === '明天截止')?.overdue).toBe(false);
    expect(cols.find((c) => c.status === 'IN_PROGRESS')!.items.map((i) => i.subject)).toEqual(['处理中']);

    // 筛选与可见范围 / filters and visibility
    expect(summary(await ticketCols({ priority: 'URGENT' }), 'subject').OPEN).toEqual([1, ['已逾期']]);
    expect((await ticketCols({ ownerId: rep.user.id })).reduce((n, c) => n + c.count, 0)).toBe(1);
    expect((await ticketCols({}, rep.token)).flatMap((c) => c.items.map((i) => i.subject))).toEqual(['销售的工单']);
    expect((await call(ticketBoard.GET, { token: a.token, query: { priority: 'NOPE' } })).status).toBe(400);
  });
});
