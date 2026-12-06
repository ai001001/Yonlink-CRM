/**
 * PATCH/DELETE /api/field-dependencies/:id — 修改、删除字段依赖 / update and delete a field dependency.
 */
import { authedRoute, parseBody, preflight, routeId } from '@/server/http';
import { deleteDependency, dependencyUpdateSchema, updateDependency } from '@/server/modules/field-dependencies';

export const PATCH = authedRoute(async (req, ctx, route) => Response.json(await updateDependency(ctx, await routeId(route), await parseBody(req, dependencyUpdateSchema))));
export const DELETE = authedRoute(async (_req, ctx, route) => {
  await deleteDependency(ctx, await routeId(route));
  return new Response(null, { status: 204 });
});
export const OPTIONS = preflight;
