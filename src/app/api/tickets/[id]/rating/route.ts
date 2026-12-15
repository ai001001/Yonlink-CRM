/**
 * PUT /api/tickets/:id/rating — 服务主管录入回访满意度（#101，不能覆盖客户评价）/ a supervisor records a follow-up rating (#101; never over a customer's).
 */
import { authedRoute, parseBody, preflight, routeId } from '@/server/http';
import { ratingSchema, recordRating } from '@/server/modules/ticket-ratings';

export const PUT = authedRoute(async (req, ctx, route) => Response.json(await recordRating(ctx, await routeId(route), await parseBody(req, ratingSchema))));
export const OPTIONS = preflight;
