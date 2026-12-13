/**
 * GET/POST /api/recent — 最近访问列表与记录一次访问（#95）/ recently viewed list and recording a view (#95).
 */
import { authedRoute, parseBody, parseQuery, preflight } from '@/server/http';
import { listRecent, quickListSchema, quickRecordSchema, recordView } from '@/server/modules/quick-access';

export const GET = authedRoute(async (req, ctx) => Response.json(await listRecent(ctx, parseQuery(req, quickListSchema))));
export const POST = authedRoute(async (req, ctx) => {
  await recordView(ctx, await parseBody(req, quickRecordSchema));
  return new Response(null, { status: 204 });
});
export const OPTIONS = preflight;
