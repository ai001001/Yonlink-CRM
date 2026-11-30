/**
 * GET /api/dashboards/:id/data — 以查看者身份运行全部组件 / run every component as the viewer.
 */
import { authedRoute, preflight, routeId } from '@/server/http';
import { dashboardData } from '@/server/modules/dashboards';

export const GET = authedRoute(async (_req, ctx, route) => Response.json(await dashboardData(ctx, await routeId(route))));
export const OPTIONS = preflight;
