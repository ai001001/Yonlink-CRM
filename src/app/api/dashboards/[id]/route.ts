/**
 * GET/PATCH/DELETE /api/dashboards/:id — 仪表盘详情、修改（创建人）、删除 / dashboard detail, update (creator) and delete.
 */
import { authedRoute, parseBody, preflight, routeId } from '@/server/http';
import { dashboardUpdateSchema, deleteDashboard, getDashboard, updateDashboard } from '@/server/modules/dashboards';

export const GET = authedRoute(async (_req, ctx, route) => Response.json(await getDashboard(ctx, await routeId(route))));
export const PATCH = authedRoute(async (req, ctx, route) => Response.json(await updateDashboard(ctx, await routeId(route), await parseBody(req, dashboardUpdateSchema))));
export const DELETE = authedRoute(async (_req, ctx, route) => {
  await deleteDashboard(ctx, await routeId(route));
  return new Response(null, { status: 204 });
});
export const OPTIONS = preflight;
