/**
 * GET/PUT/DELETE /api/list-columns — 列表列设置（#97）/ list column preferences (#97).
 */
import { authedRoute, parseBody, parseQuery, preflight } from '@/server/http';
import { getListColumns, listColumnsQuerySchema, listColumnsSaveSchema, resetListColumns, saveListColumns } from '@/server/modules/list-columns';

export const GET = authedRoute(async (req, ctx) => Response.json(await getListColumns(ctx, parseQuery(req, listColumnsQuerySchema))));
export const PUT = authedRoute(async (req, ctx) => Response.json(await saveListColumns(ctx, await parseBody(req, listColumnsSaveSchema))));
export const DELETE = authedRoute(async (req, ctx) => {
  await resetListColumns(ctx, parseQuery(req, listColumnsQuerySchema));
  return new Response(null, { status: 204 });
});
export const OPTIONS = preflight;
