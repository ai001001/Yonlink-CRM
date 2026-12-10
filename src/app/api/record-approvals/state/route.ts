/**
 * GET /api/record-approvals/state?entity=&recordId= — 记录的审批状态与可做的操作（#91）/ a record's approval state and allowed actions (#91).
 */
import { authedRoute, parseQuery, preflight } from '@/server/http';
import { approvalState, approvalStateSchema } from '@/server/modules/record-approvals';

export const GET = authedRoute(async (req, ctx) => Response.json(await approvalState(ctx, parseQuery(req, approvalStateSchema))));
export const OPTIONS = preflight;
