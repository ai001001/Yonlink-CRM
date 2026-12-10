/**
 * GET/POST /api/approval-processes — 审批流程列表与新建（#91）/ list and create approval processes (#91).
 */
import { authedRoute, parseBody, parseQuery, preflight } from '@/server/http';
import { createProcess, listProcesses, processCreateSchema, processListSchema } from '@/server/modules/record-approvals';

export const GET = authedRoute(async (req, ctx) => Response.json(await listProcesses(ctx, parseQuery(req, processListSchema))));
export const POST = authedRoute(async (req, ctx) => Response.json(await createProcess(ctx, await parseBody(req, processCreateSchema)), { status: 201 }));
export const OPTIONS = preflight;
