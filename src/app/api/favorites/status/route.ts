/**
 * GET /api/favorites/status?entity=&recordId= — 是否已收藏（#95）/ favorite status (#95).
 */
import { authedRoute, parseQuery, preflight } from '@/server/http';
import { favoriteStatus, quickRecordSchema } from '@/server/modules/quick-access';

export const GET = authedRoute(async (req, ctx) => Response.json(await favoriteStatus(ctx, parseQuery(req, quickRecordSchema))));
export const OPTIONS = preflight;
