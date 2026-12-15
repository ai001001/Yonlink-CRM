/**
 * GET /api/tickets/csat — 满意度统计（#101，只含可见工单）/ satisfaction statistics (#101, visible tickets only).
 */
import { authedRoute, parseQuery, preflight } from '@/server/http';
import { csatQuerySchema, csatStats } from '@/server/modules/ticket-ratings';

export const GET = authedRoute(async (req, ctx) => Response.json(await csatStats(ctx, parseQuery(req, csatQuerySchema))));
export const OPTIONS = preflight;
