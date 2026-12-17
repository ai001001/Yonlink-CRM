/**
 * GET /api/report-snapshots/:id — 查看自己的一份定时报表结果（#104）/ view one of the user's scheduled report results (#104).
 */
import { authedRoute, preflight, routeId } from '@/server/http';
import { getSnapshot } from '@/server/modules/report-schedules';

export const GET = authedRoute(async (_req, ctx, route) => Response.json(await getSnapshot(ctx, await routeId(route))));
export const OPTIONS = preflight;
