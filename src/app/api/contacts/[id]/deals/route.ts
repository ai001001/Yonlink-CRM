/**
 * GET /api/contacts/:id/deals — 联系人参与的商机（按角色）/ deals a contact takes part in (by role).
 */
import { authedRoute, preflight, routeId } from '@/server/http';
import { listContactDeals } from '@/server/modules/deal-contact-roles';

export const GET = authedRoute(async (_req, ctx, route) => Response.json(await listContactDeals(ctx, await routeId(route))));
export const OPTIONS = preflight;
