/**
 * PATCH/DELETE /api/custom-buttons/:id — 修改、删除自定义按钮（#103）/ update and delete a custom button (#103).
 */
import { authedRoute, parseBody, preflight, routeId } from '@/server/http';
import { buttonUpdateSchema, deleteButton, updateButton } from '@/server/modules/custom-buttons';

export const PATCH = authedRoute(async (req, ctx, route) => Response.json(await updateButton(ctx, await routeId(route), await parseBody(req, buttonUpdateSchema))));
export const DELETE = authedRoute(async (_req, ctx, route) => {
  await deleteButton(ctx, await routeId(route));
  return new Response(null, { status: 204 });
});
export const OPTIONS = preflight;
