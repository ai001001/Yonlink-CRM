/**
 * GET/POST/DELETE /api/follows — 我关注的记录、关注与取消关注（#89）/ my followed records, follow and unfollow (#89).
 */
import { authedRoute, parseBody, parseQuery, preflight } from '@/server/http';
import { followListSchema, followRecord, followSchema, listFollows, unfollowRecord } from '@/server/modules/follows';

export const GET = authedRoute(async (req, ctx) => Response.json(await listFollows(ctx, parseQuery(req, followListSchema))));
export const POST = authedRoute(async (req, ctx) => Response.json(await followRecord(ctx, await parseBody(req, followSchema))));
export const DELETE = authedRoute(async (req, ctx) => {
  await unfollowRecord(ctx, parseQuery(req, followSchema));
  return new Response(null, { status: 204 });
});
export const OPTIONS = preflight;
