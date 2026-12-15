/**
 * GET/PUT /api/deals/:id/team — 商机销售团队与业绩拆分（#102，整体替换）/ a deal's team and splits (#102, replaced as a whole).
 */
import { authedRoute, parseBody, preflight, routeId } from '@/server/http';
import { dealTeamSchema, getDealTeam, saveDealTeam } from '@/server/modules/deal-teams';

export const GET = authedRoute(async (_req, ctx, route) => Response.json(await getDealTeam(ctx, await routeId(route))));
export const PUT = authedRoute(async (req, ctx, route) => Response.json(await saveDealTeam(ctx, await routeId(route), await parseBody(req, dealTeamSchema))));
export const OPTIONS = preflight;
