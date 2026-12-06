/**
 * PATCH/DELETE /api/layout-rules/:id — 修改、删除布局规则 / update and delete a layout rule.
 */
import { authedRoute, parseBody, preflight, routeId } from '@/server/http';
import { deleteLayoutRule, layoutRuleUpdateSchema, updateLayoutRule } from '@/server/modules/layout-rules';

export const PATCH = authedRoute(async (req, ctx, route) => Response.json(await updateLayoutRule(ctx, await routeId(route), await parseBody(req, layoutRuleUpdateSchema))));
export const DELETE = authedRoute(async (_req, ctx, route) => {
  await deleteLayoutRule(ctx, await routeId(route));
  return new Response(null, { status: 204 });
});
export const OPTIONS = preflight;
