/**
 * GET/POST /api/pipelines — 销售管道列表（所有人可读）与新建（需 customfield.manage）/ list (everyone) and create pipelines (customfield.manage).
 */
import { authedRoute, parseBody, parseQuery, preflight } from '@/server/http';
import { createPipeline, listPipelines, pipelineCreateSchema, pipelineListSchema } from '@/server/modules/pipelines';

export const GET = authedRoute(async (req, ctx) => Response.json(await listPipelines(ctx, parseQuery(req, pipelineListSchema))));
export const POST = authedRoute(async (req, ctx) => Response.json(await createPipeline(ctx, await parseBody(req, pipelineCreateSchema)), { status: 201 }));
export const OPTIONS = preflight;
