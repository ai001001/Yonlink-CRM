/**
 * PATCH/DELETE /api/sharing-rules/:id — 修改（整体替换）与删除共享规则 / update (replace) and delete a sharing rule.
 */
import { authedRoute, parseBody, preflight, routeId } from '@/server/http';
import { deleteSharingRule, sharingUpdateSchema, updateSharingRule } from '@/server/modules/sharing-rules';

export const PATCH = authedRoute(async (req, ctx, route) => Response.json(await updateSharingRule(ctx, await routeId(route), await parseBody(req, sharingUpdateSchema))));
export const DELETE = authedRoute(async (_req, ctx, route) => {
  await deleteSharingRule(ctx, await routeId(route));
  return new Response(null, { status: 204 });
});
export const OPTIONS = preflight;
