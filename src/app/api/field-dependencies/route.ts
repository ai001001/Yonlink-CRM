/**
 * GET/POST /api/field-dependencies — 字段依赖列表与新建 / list and create field dependencies.
 */
import { authedRoute, parseBody, parseQuery, preflight } from '@/server/http';
import { createDependency, dependencyCreateSchema, dependencyListSchema, listDependencies } from '@/server/modules/field-dependencies';

export const GET = authedRoute(async (req, ctx) => Response.json(await listDependencies(ctx, parseQuery(req, dependencyListSchema))));
export const POST = authedRoute(async (req, ctx) => Response.json(await createDependency(ctx, await parseBody(req, dependencyCreateSchema)), { status: 201 }));
export const OPTIONS = preflight;
