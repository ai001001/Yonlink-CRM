/**
 * PATCH/DELETE /api/pipelines/:id — 修改（名称、阶段、启用、位置、设为默认）与删除管道 / update and delete a pipeline.
 */
import { authedRoute, parseBody, preflight, routeId } from '@/server/http';
import { deletePipeline, pipelineUpdateSchema, updatePipeline } from '@/server/modules/pipelines';

export const PATCH = authedRoute(async (req, ctx, route) => Response.json(await updatePipeline(ctx, await routeId(route), await parseBody(req, pipelineUpdateSchema))));
export const DELETE = authedRoute(async (_req, ctx, route) => {
  await deletePipeline(ctx, await routeId(route));
  return new Response(null, { status: 204 });
});
export const OPTIONS = preflight;
