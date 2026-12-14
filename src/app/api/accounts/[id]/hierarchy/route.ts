/**
 * GET /api/accounts/:id/hierarchy — 客户所在的层级树（#99，只含可见客户）/ the account's hierarchy tree (#99, visible accounts only).
 */
import { authedRoute, preflight, routeId } from '@/server/http';
import { accountHierarchy } from '@/server/modules/account-hierarchy';

export const GET = authedRoute(async (_req, ctx, route) => Response.json(await accountHierarchy(ctx, await routeId(route))));
export const OPTIONS = preflight;
