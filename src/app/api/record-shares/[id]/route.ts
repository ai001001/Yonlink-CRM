/**
 * PATCH/DELETE /api/record-shares/:id — 修改共享权限、取消共享 / change a share's access and remove a share.
 */
import { authedRoute, parseBody, preflight, routeId } from '@/server/http';
import { deleteRecordShare, recordShareUpdateSchema, updateRecordShare } from '@/server/modules/record-shares';

export const PATCH = authedRoute(async (req, ctx, route) => Response.json(await updateRecordShare(ctx, await routeId(route), await parseBody(req, recordShareUpdateSchema))));
export const DELETE = authedRoute(async (_req, ctx, route) => {
  await deleteRecordShare(ctx, await routeId(route));
  return new Response(null, { status: 204 });
});
export const OPTIONS = preflight;
