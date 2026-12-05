/**
 * 重复跟进 第二轮：集成测试（并发完成同一次只生成一次；日历显示下一次；下一次到期时生成到期提醒、完成的这次的提醒
 * 被撤回；删除关联线索时整个系列随之删除；线索时间线显示生成的下一次；租户隔离）。
 * Recurring activities round 2: integration tests.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as activityItem from '@/app/api/activities/[id]/route';
import * as calendar from '@/app/api/activities/calendar/route';
import * as activities from '@/app/api/activities/route';
import * as leadItem from '@/app/api/leads/[id]/route';
import * as leads from '@/app/api/leads/route';
import * as timeline from '@/app/api/timeline/route';
import { prisma } from '@/server/db';
import { syncReminders } from '@/server/modules/notifications';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
let rep: Awaited<ReturnType<typeof addUser>>;

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
  rep = await addUser(a.org.id, 'SALES', '销售');
});

const create = (body: object, token = a.token) => call(activities.POST, { token, body: { type: 'CALL', subject: '回访', ...body } });
const patch = (id: string, body: object, token = a.token) => call(activityItem.PATCH, { token, params: { id }, body, method: 'PATCH' });

describe('recurring activities R2', () => {
  it('并发完成只生成一次 / concurrent completion generates once', async () => {
    const x = (await create({ dueAt: '2026-11-02T02:00:00.000Z', recurFreq: 'DAILY' })).json;
    const results = await Promise.all(Array.from({ length: 5 }, () => patch(x.id, { completed: true })));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(await prisma.activity.count({ where: { seriesId: x.id } })).toBe(2);
  });

  it('日历、提醒、时间线 / calendar, reminders, timeline', async () => {
    const lead = (await call(leads.POST, { token: rep.token, body: { name: '重复线索' } })).json;
    const soon = new Date(Date.now() + 5 * 60_000);
    // 每天一次，本次在 5 分钟后到期 / daily, due in 5 minutes
    const x = (await create({ dueAt: new Date(soon.getTime() - 86_400_000).toISOString(), recurFreq: 'DAILY', leadId: lead.id, ownerId: rep.user.id }, rep.token)).json;
    const ctx = { organizationId: a.org.id, userId: rep.user.id, role: 'SALES' } as never;
    await syncReminders(ctx, new Date(soon.getTime() - 86_400_000 - 10 * 60_000));
    expect(await prisma.notification.count({ where: { activityId: x.id, type: 'ACTIVITY_DUE' } })).toBe(1);
    await patch(x.id, { completed: true }, rep.token);
    // 完成后本次的未读提醒撤回；下一次在 5 分钟后到期时生成提醒 / the completed one's reminder is withdrawn; the next gets one
    expect(await prisma.notification.count({ where: { activityId: x.id, type: 'ACTIVITY_DUE' } })).toBe(0);
    const next = await prisma.activity.findFirstOrThrow({ where: { seriesId: x.id, completed: false } });
    expect(next.dueAt!.getTime()).toBe(soon.getTime());
    await syncReminders(ctx);
    expect(await prisma.notification.count({ where: { activityId: next.id, type: 'ACTIVITY_DUE' } })).toBe(1);
    // 日历显示下一次 / the calendar shows the next one
    const range = { from: new Date(soon.getTime() - 3600_000).toISOString(), to: new Date(soon.getTime() + 3600_000).toISOString() };
    const cal = (await call(calendar.GET, { token: rep.token, query: range })).json.items as { id: string; recurFreq: string }[];
    expect(cal.find((c) => c.id === next.id)).toMatchObject({ recurFreq: 'DAILY' });
    // 线索时间线显示生成的下一次 / the lead timeline shows the generated one
    const tl = (await call(timeline.GET, { token: rep.token, query: { entity: 'lead', id: lead.id } })).json.items as { kind: string; id: string }[];
    expect(tl.filter((i) => i.kind === 'activity').map((i) => i.id).sort()).toEqual([x.id, next.id].sort());
    // 删除线索：整个系列随之删除 / deleting the lead removes the series
    expect((await call(leadItem.DELETE, { token: a.token, params: { id: lead.id }, method: 'DELETE' })).status).toBe(204);
    expect(await prisma.activity.count({ where: { seriesId: x.id } })).toBe(0);
  });

  it('租户隔离 / isolation', async () => {
    const x = (await create({ dueAt: '2026-11-02T02:00:00.000Z', recurFreq: 'WEEKLY' })).json;
    const b = await createTenant('B');
    expect((await patch(x.id, { recurFreq: null }, b.token)).status).toBe(404);
    expect((await call(activities.GET, { token: b.token })).json.items).toEqual([]);
    await patch(x.id, { completed: true });
    const rows = await prisma.activity.findMany({ where: { seriesId: x.id } });
    expect(rows.every((r) => r.organizationId === a.org.id)).toBe(true);
  });
});
