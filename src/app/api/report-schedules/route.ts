/**
 * GET/POST /api/report-schedules — 报表的定时任务列表与新建（#104）/ list and create report schedules (#104).
 */
import { authedRoute, parseBody, parseQuery, preflight } from '@/server/http';
import { createSchedule, listSchedules, scheduleCreateSchema, scheduleListSchema } from '@/server/modules/report-schedules';

export const GET = authedRoute(async (req, ctx) => Response.json(await listSchedules(ctx, parseQuery(req, scheduleListSchema))));
export const POST = authedRoute(async (req, ctx) => Response.json(await createSchedule(ctx, await parseBody(req, scheduleCreateSchema)), { status: 201 }));
export const OPTIONS = preflight;
