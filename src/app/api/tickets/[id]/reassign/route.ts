/**
 * POST /api/tickets/:id/reassign — 按工单分配规则重新分配（#94）/ reassign a ticket by the rules (#94).
 */
import { authedRoute, preflight, routeId } from '@/server/http';
import { reassignTicket } from '@/server/modules/ticket-assignment';

export const POST = authedRoute(async (_req, ctx, route) => Response.json(await reassignTicket(ctx, await routeId(route))));
export const OPTIONS = preflight;
