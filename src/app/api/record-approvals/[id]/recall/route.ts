/**
 * POST /api/record-approvals/:id/recall — 撤回待审批（#91）/ recall a pending request (#91).
 */
import { authedRoute, preflight, routeId } from '@/server/http';
import { recallRecordApproval } from '@/server/modules/record-approvals';

export const POST = authedRoute(async (_req, ctx, route) => Response.json(await recallRecordApproval(ctx, await routeId(route))));
export const OPTIONS = preflight;
