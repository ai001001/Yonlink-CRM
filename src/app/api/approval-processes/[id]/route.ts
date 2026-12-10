/**
 * PATCH/DELETE /api/approval-processes/:id — 修改、删除审批流程（#91）/ update and delete an approval process (#91).
 */
import { authedRoute, parseBody, preflight, routeId } from '@/server/http';
import { deleteProcess, processUpdateSchema, updateProcess } from '@/server/modules/record-approvals';

export const PATCH = authedRoute(async (req, ctx, route) => Response.json(await updateProcess(ctx, await routeId(route), await parseBody(req, processUpdateSchema))));
export const DELETE = authedRoute(async (_req, ctx, route) => {
  await deleteProcess(ctx, await routeId(route));
  return new Response(null, { status: 204 });
});
export const OPTIONS = preflight;
