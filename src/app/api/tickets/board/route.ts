/**
 * GET /api/tickets/board — 服务工单看板（按状态分列，#92）/ ticket board by status (#92).
 */
import { authedRoute, parseQuery, preflight } from '@/server/http';
import { ticketBoard, ticketBoardSchema } from '@/server/modules/tickets';

export const GET = authedRoute(async (req, ctx) => Response.json(await ticketBoard(ctx, parseQuery(req, ticketBoardSchema))));
export const OPTIONS = preflight;
