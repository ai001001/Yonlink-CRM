/**
 * POST /api/platform/organizations/:id/enable — 启用公司（平台管理员）/ enable a company (platform admins).
 */
import { authedRoute, preflight, routeId } from '@/server/http';
import { enableOrganization } from '@/server/modules/platform';

export const POST = authedRoute(async (_req, ctx, route) => Response.json(await enableOrganization(ctx, await routeId(route))));
export const OPTIONS = preflight;
