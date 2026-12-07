/**
 * GET /api/lookup?entity=&ids= — 查找字段的记录名称（只返回可见的）/ names for lookup values (visible records only).
 */
import { authedRoute, parseQuery, preflight } from '@/server/http';
import { lookupNames, lookupNamesSchema } from '@/server/modules/lookups';

export const GET = authedRoute(async (req, ctx) => {
  const q = parseQuery(req, lookupNamesSchema);
  return Response.json({ names: await lookupNames(ctx, q.entity, q.ids) });
});
export const OPTIONS = preflight;
