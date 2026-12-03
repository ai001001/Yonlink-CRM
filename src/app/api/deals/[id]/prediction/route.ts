/**
 * GET /api/deals/:id/prediction — 商机赢单预测（统计）/ deal win prediction (statistics).
 */
import { authedRoute, preflight, routeId } from '@/server/http';
import { predictDeal } from '@/server/modules/deal-prediction';

export const GET = authedRoute(async (_req, ctx, route) => Response.json(await predictDeal(ctx, await routeId(route))));
export const OPTIONS = preflight;
