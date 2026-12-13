/**
 * GET/POST/DELETE /api/favorites — 收藏列表、收藏与取消（#95）/ favorites list, star and unstar (#95).
 */
import { authedRoute, parseBody, parseQuery, preflight } from '@/server/http';
import { addFavorite, listFavorites, quickListSchema, quickRecordSchema, removeFavorite } from '@/server/modules/quick-access';

export const GET = authedRoute(async (req, ctx) => Response.json(await listFavorites(ctx, parseQuery(req, quickListSchema))));
export const POST = authedRoute(async (req, ctx) => Response.json(await addFavorite(ctx, await parseBody(req, quickRecordSchema))));
export const DELETE = authedRoute(async (req, ctx) => {
  await removeFavorite(ctx, parseQuery(req, quickRecordSchema));
  return new Response(null, { status: 204 });
});
export const OPTIONS = preflight;
