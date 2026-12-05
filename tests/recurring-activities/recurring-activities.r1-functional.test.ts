/**
 * 重复跟进 第一轮：功能测试（下次时间：按天、周、月（月末取最后一天且按首次日期对齐、不漂移）、年（闰日）；
 * 校验：须有截止时间、结束日期与次数二选一、结束日期不早于截止日期、间隔范围；完成后生成下一次（字段、负责人、
 * 关联、系列、次数递减）；取消完成后再完成不重复生成；结束日期与次数用完后停止；改为不重复即停止；新建即已完成时
 * 立即生成；负责人停用时交给完成的人；审计与通知；批量完成；数据库约束）。
 * Recurring activities round 1: functional tests.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as activityItem from '@/app/api/activities/[id]/route';
import * as activities from '@/app/api/activities/route';
import * as bulk from '@/app/api/activities/bulk/route';
import { prisma } from '@/server/db';
import { nextDue } from '@/server/modules/activities';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
let rep: Awaited<ReturnType<typeof addUser>>;

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
  rep = await addUser(a.org.id, 'SALES', '销售');
});

const create = (body: object, token = a.token) => call(activities.POST, { token, body: { type: 'TASK', subject: '周会', dueAt: '2026-01-05T01:00:00.000Z', ...body } });
const patch = (id: string, body: object, token = a.token) => call(activityItem.PATCH, { token, params: { id }, body, method: 'PATCH' });
const series = (seriesId: string) => prisma.activity.findMany({ where: { seriesId }, orderBy: { dueAt: 'asc' } });
const iso = (d: Date | null) => d?.toISOString() ?? null;

describe('recurring activities R1', () => {
  it('下次时间计算 / next due computation', () => {
    const d = (s: string) => new Date(s);
    expect(iso(nextDue(d('2026-01-05T01:00:00Z'), 'DAILY', 1))).toBe('2026-01-06T01:00:00.000Z');
    expect(iso(nextDue(d('2026-01-05T01:00:00Z'), 'DAILY', 3))).toBe('2026-01-08T01:00:00.000Z');
    expect(iso(nextDue(d('2026-01-05T01:00:00Z'), 'WEEKLY', 2))).toBe('2026-01-19T01:00:00.000Z');
    // 月末：1 月 31 日 → 2 月 28 日；按首次日期对齐，3 月回到 31 日 / month end clamps; aligned to the first day, March returns to the 31st
    expect(iso(nextDue(d('2026-01-31T09:30:00Z'), 'MONTHLY', 1))).toBe('2026-02-28T09:30:00.000Z');
    expect(iso(nextDue(d('2026-02-28T09:30:00Z'), 'MONTHLY', 1, 31))).toBe('2026-03-31T09:30:00.000Z');
    expect(iso(nextDue(d('2026-11-15T00:00:00Z'), 'MONTHLY', 3))).toBe('2027-02-15T00:00:00.000Z');
    expect(iso(nextDue(d('2028-02-29T08:00:00Z'), 'YEARLY', 1))).toBe('2029-02-28T08:00:00.000Z');
    expect(iso(nextDue(d('2029-02-28T08:00:00Z'), 'YEARLY', 3, 29))).toBe('2032-02-29T08:00:00.000Z');
  });

  it('校验 / validation', async () => {
    const bad: [object, Record<string, string[]> | null][] = [
      [{ recurFreq: 'WEEKLY', dueAt: null }, { dueAt: ['required_for_recurrence'] }],
      [{ recurFreq: 'WEEKLY', recurUntil: '2026-12-31', recurRemaining: 3 }, { recurUntil: ['until_or_count'] }],
      [{ recurFreq: 'WEEKLY', recurUntil: '2026-01-01' }, { recurUntil: ['before_due'] }],
      [{ recurFreq: 'WEEKLY', recurInterval: 0 }, null],
      [{ recurFreq: 'WEEKLY', recurInterval: 100 }, null],
      [{ recurFreq: 'HOURLY' }, null],
      [{ recurFreq: 'WEEKLY', recurRemaining: -1 }, null],
      [{ recurFreq: 'WEEKLY', seriesId: '00000000-0000-4000-8000-000000000000' }, null],
    ];
    for (const [body, details] of bad) {
      const r = await create(body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      if (details) expect(r.json.error.details).toEqual(details);
    }
    // 间隔默认 1；不重复时其余字段清空 / interval defaults to 1; other fields cleared without a frequency
    const ok = (await create({ recurFreq: 'WEEKLY' })).json;
    expect(ok).toMatchObject({ recurFreq: 'WEEKLY', recurInterval: 1, recurUntil: null, recurRemaining: null, seriesId: ok.id, recurNextId: null });
    const plain = (await create({ recurInterval: 5, recurRemaining: 3 })).json;
    expect(plain).toMatchObject({ recurFreq: null, recurInterval: null, recurRemaining: null, seriesId: null });
    // 重复的跟进不能清空截止时间 / a recurring activity cannot drop its due time
    expect((await patch(ok.id, { dueAt: null })).json.error.details).toEqual({ dueAt: ['required_for_recurrence'] });
    // 数据库约束 / database checks
    await expect(prisma.activity.update({ where: { id: ok.id }, data: { recurInterval: null } })).rejects.toThrow();
    await expect(prisma.activity.update({ where: { id: ok.id }, data: { recurNextId: ok.id } })).rejects.toThrow();
  });

  it('完成后生成下一次；不重复生成；审计与通知 / completion generates the next; never twice; audit and notification', async () => {
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
    const first = (await create({ type: 'VISIT', subject: '月度拜访', content: '带样品', dueAt: '2026-01-31T02:00:00.000Z', accountId: acc.id, ownerId: rep.user.id, recurFreq: 'MONTHLY', recurRemaining: 3 })).json;
    const done = await patch(first.id, { completed: true }, rep.token);
    expect(done.status).toBe(200);
    expect(done.json.recurNextId).not.toBeNull();
    let rows = await series(first.id);
    expect(rows.map((r) => [iso(r.dueAt), r.completed, r.recurRemaining])).toEqual([
      ['2026-01-31T02:00:00.000Z', true, 3],
      ['2026-02-28T02:00:00.000Z', false, 2],
    ]);
    const second = rows[1]!;
    expect(second).toMatchObject({ type: 'VISIT', subject: '月度拜访', content: '带样品', accountId: acc.id, ownerId: rep.user.id, recurFreq: 'MONTHLY', recurInterval: 1, seriesId: first.id, completed: false, recurNextId: null });
    // 取消完成后再完成：不再生成 / un-complete then complete again: nothing new
    await patch(first.id, { completed: false }, rep.token);
    await patch(first.id, { completed: true }, rep.token);
    expect(await series(first.id)).toHaveLength(2);
    // 第二次完成：3 月按首次日期对齐到 31 日 / completing the second: March aligns back to the 31st
    await patch(second.id, { completed: true }, rep.token);
    rows = await series(first.id);
    expect(rows.map((r) => [iso(r.dueAt), r.recurRemaining])).toEqual([
      ['2026-01-31T02:00:00.000Z', 3],
      ['2026-02-28T02:00:00.000Z', 2],
      ['2026-03-31T02:00:00.000Z', 1],
    ]);
    await patch(rows[2]!.id, { completed: true }, rep.token);
    rows = await series(first.id);
    expect(rows.at(-1)!.recurRemaining).toBe(0);
    // 次数用完：不再生成 / out of occurrences: no more
    await patch(rows.at(-1)!.id, { completed: true }, rep.token);
    expect(await series(first.id)).toHaveLength(4);
    // 审计注明来自重复；负责人收到分配通知（由管理员完成时）/ the audit marks the recurrence; the owner is notified
    const logs = await prisma.auditLog.findMany({ where: { organizationId: a.org.id, action: 'activity.create', changes: { path: ['via'], equals: 'activity.recurrence' } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    expect(logs).toHaveLength(3);
    expect(logs[0]!.changes).toMatchObject({ from: first.id });
    const fifthSeries = (await create({ subject: '交给销售', ownerId: rep.user.id, recurFreq: 'DAILY' })).json;
    await patch(fifthSeries.id, { completed: true });
    expect(await prisma.notification.count({ where: { userId: rep.user.id, type: 'ASSIGNED', activity: { seriesId: fifthSeries.id, completed: false } } })).toBe(1);
  });

  it('结束日期、改为不重复、新建即已完成、负责人停用、批量完成 / end date, stop, created completed, inactive owner, bulk', async () => {
    // 结束日期：下一次超过结束日期则不生成 / end date: no occurrence past it
    const w = (await create({ recurFreq: 'WEEKLY', recurUntil: '2026-01-15' })).json;
    await patch(w.id, { completed: true });
    const w2 = (await series(w.id))[1]!;
    expect(iso(w2.dueAt)).toBe('2026-01-12T01:00:00.000Z');
    await patch(w2.id, { completed: true });
    expect(await series(w.id)).toHaveLength(2);
    // 改为不重复：停止 / switch off: the series stops
    const d = (await create({ recurFreq: 'DAILY' })).json;
    const off = await patch(d.id, { recurFreq: null });
    expect(off.json).toMatchObject({ recurFreq: null, recurInterval: null });
    await patch(d.id, { completed: true });
    expect(await prisma.activity.count({ where: { seriesId: d.id } })).toBe(1);
    // 编辑时开启重复：设置系列 / turning it on while editing sets the series
    const later = (await create({ subject: '后来改为重复' })).json;
    const on = (await patch(later.id, { recurFreq: 'WEEKLY', recurInterval: 2 })).json;
    expect(on).toMatchObject({ recurFreq: 'WEEKLY', recurInterval: 2, seriesId: later.id });
    // 新建即已完成：立即生成 / created as completed: the next is generated at once
    const c = (await create({ recurFreq: 'DAILY', completed: true })).json;
    expect(c.recurNextId).not.toBeNull();
    expect(await series(c.id)).toHaveLength(2);
    // 负责人已停用：下一次交给完成的人 / inactive owner: the next goes to the completer
    const gone = await addUser(a.org.id, 'SALES', '离职');
    const g = (await create({ recurFreq: 'DAILY', ownerId: gone.user.id })).json;
    await prisma.user.update({ where: { id: gone.user.id }, data: { isActive: false } });
    await patch(g.id, { completed: true });
    expect((await series(g.id))[1]!.ownerId).toBe(a.user.id);
    // 批量完成也会生成 / bulk completion generates too
    const b1 = (await create({ recurFreq: 'WEEKLY', subject: '批量一' })).json;
    const b2 = (await create({ recurFreq: 'WEEKLY', subject: '批量二' })).json;
    const r = await call(bulk.POST, { token: a.token, body: { action: 'complete', ids: [b1.id, b2.id], completed: true } });
    expect(r.status).toBe(200);
    expect(await prisma.activity.count({ where: { seriesId: { in: [b1.id, b2.id] }, completed: false } })).toBe(2);
    // 修改审计含重复字段 / update audits include recurrence fields
    const log = await prisma.auditLog.findFirstOrThrow({ where: { entityId: later.id, action: 'activity.update' } });
    expect(log.changes).toMatchObject({ fields: { recurFreq: [null, 'WEEKLY'], recurInterval: [null, 2] } });
  });

  it('权限与隔离 / permissions and isolation', async () => {
    const mine = (await create({ recurFreq: 'DAILY', ownerId: rep.user.id }, rep.token)).json;
    const others = (await create({ recurFreq: 'DAILY' })).json;
    // 销售不能完成他人的跟进，也就不会生成 / sales cannot complete others' activities, so nothing is generated
    expect((await patch(others.id, { completed: true }, rep.token)).status).toBe(404);
    expect(await series(others.id)).toHaveLength(1);
    await patch(mine.id, { completed: true }, rep.token);
    expect(await series(mine.id)).toHaveLength(2);
    const b = await createTenant('B');
    expect((await patch(mine.id, { completed: true }, b.token)).status).toBe(404);
    // 只读用户不能新建 / read-only users cannot create
    const ro = await addUser(a.org.id, 'READONLY', '只读');
    expect((await create({ recurFreq: 'DAILY' }, ro.token)).status).toBe(403);
  });
});
