/**
 * GET/POST /api/record-approvals — 记录审批列表与提交审批（#91）/ list record approvals and submit one (#91).
 */
import { authedRoute, parseBody, parseQuery, preflight } from '@/server/http';
import { listRecordApprovals, recordApprovalListSchema, recordApprovalSubmitSchema, submitRecordApproval } from '@/server/modules/record-approvals';

export const GET = authedRoute(async (req, ctx) => Response.json(await listRecordApprovals(ctx, parseQuery(req, recordApprovalListSchema))));
export const POST = authedRoute(async (req, ctx) => Response.json(await submitRecordApproval(ctx, await parseBody(req, recordApprovalSubmitSchema)), { status: 201 }));
export const OPTIONS = preflight;
