/**
 * PUT /api/portal/tickets/:id/rating — 客户评价自己已解决或已关闭的工单（#101）/ a customer rates their resolved or closed ticket (#101).
 */
import { parseBody, preflight, routeId } from '@/server/http';
import { rateMyTicket, ratingSchema } from '@/server/modules/ticket-ratings';
import { portalRoute } from '@/server/portal-auth';

export const PUT = portalRoute(async (req, ctx, route) => Response.json(await rateMyTicket(ctx, await routeId(route), await parseBody(req, ratingSchema))));
export const OPTIONS = preflight;
