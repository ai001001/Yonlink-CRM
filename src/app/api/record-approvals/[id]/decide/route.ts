/**
 * POST /api/record-approvals/:id/decide — 批准或驳回（#91）/ approve or reject (#91).
 */
import { authedRoute, parseBody, preflight, routeId } from '@/server/http';
import { decideRecordApproval, recordApprovalDecideSchema } from '@/server/modules/record-approvals';

export const POST = authedRoute(async (req, ctx, route) => Response.json(await decideRecordApproval(ctx, await routeId(route), await parseBody(req, recordApprovalDecideSchema))));
export const OPTIONS = preflight;
