/**
 * POST /api/report-schedules/:id/run — 立即发送一次定时报表（#104）/ send a scheduled report once now (#104).
 */
import { authedRoute, preflight, routeId } from '@/server/http';
import { runScheduleNow } from '@/server/modules/report-schedules';

export const POST = authedRoute(async (_req, ctx, route) => Response.json(await runScheduleNow(ctx, await routeId(route))));
export const OPTIONS = preflight;
