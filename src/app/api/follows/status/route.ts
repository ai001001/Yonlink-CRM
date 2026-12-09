/**
 * GET /api/follows/status?entity=&recordId= — 是否关注与关注人数（#89）/ follow status and follower count (#89).
 */
import { authedRoute, parseQuery, preflight } from '@/server/http';
import { followSchema, followStatus } from '@/server/modules/follows';

export const GET = authedRoute(async (req, ctx) => Response.json(await followStatus(ctx, parseQuery(req, followSchema))));
export const OPTIONS = preflight;
