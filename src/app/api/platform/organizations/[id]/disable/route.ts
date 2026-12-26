/**
 * POST /api/platform/organizations/:id/disable — 停用公司（平台管理员）/ disable a company (platform admins).
 */
import { authedRoute, parseBody, preflight, routeId } from '@/server/http';
import { disableOrganization, disableSchema } from '@/server/modules/platform';

export const POST = authedRoute(async (req, ctx, route) => Response.json(await disableOrganization(ctx, await routeId(route), await parseBody(req, disableSchema))));
export const OPTIONS = preflight;
