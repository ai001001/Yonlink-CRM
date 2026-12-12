/**
 * GET/PUT /api/tickets/assignment-rules — 工单分配规则（#94）/ ticket assignment rules (#94).
 */
import { authedRoute, parseBody, preflight } from '@/server/http';
import { getTicketAssignmentRules, saveTicketAssignmentRules, ticketAssignmentSaveSchema } from '@/server/modules/ticket-assignment';

export const GET = authedRoute(async (_req, ctx) => Response.json(await getTicketAssignmentRules(ctx)));
export const PUT = authedRoute(async (req, ctx) => Response.json(await saveTicketAssignmentRules(ctx, await parseBody(req, ticketAssignmentSaveSchema))));
export const OPTIONS = preflight;
