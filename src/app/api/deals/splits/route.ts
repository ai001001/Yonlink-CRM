/**
 * GET /api/deals/splits — 业绩拆分统计（#102）/ revenue split statistics (#102).
 */
import { authedRoute, parseQuery, preflight } from '@/server/http';
import { splitQuerySchema, splitStats } from '@/server/modules/deal-teams';

export const GET = authedRoute(async (req, ctx) => Response.json(await splitStats(ctx, parseQuery(req, splitQuerySchema))));
export const OPTIONS = preflight;
