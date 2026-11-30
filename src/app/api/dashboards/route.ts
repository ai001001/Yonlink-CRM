/**
 * GET/POST /api/dashboards — 自己的与共享的仪表盘列表、新建仪表盘 / list own and shared dashboards; create one.
 */
import { authedRoute, parseBody, preflight } from '@/server/http';
import { createDashboard, dashboardCreateSchema, listDashboards } from '@/server/modules/dashboards';

export const GET = authedRoute(async (_req, ctx) => Response.json(await listDashboards(ctx)));
export const POST = authedRoute(async (req, ctx) => Response.json(await createDashboard(ctx, await parseBody(req, dashboardCreateSchema)), { status: 201 }));
export const OPTIONS = preflight;
