/**
 * GET /api/report-snapshots — 当前用户收到的定时报表结果（#104）/ the user's scheduled report results (#104).
 */
import { authedRoute, preflight } from '@/server/http';
import { listMySnapshots } from '@/server/modules/report-schedules';

export const GET = authedRoute(async (_req, ctx) => Response.json(await listMySnapshots(ctx)));
export const OPTIONS = preflight;
