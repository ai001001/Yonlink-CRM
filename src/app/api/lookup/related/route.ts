/**
 * GET /api/lookup/related?entity=&id= — 查找字段的相关列表（哪些可见记录关联了这条记录）/ lookup related lists (visible records linking this one).
 */
import { authedRoute, parseQuery, preflight } from '@/server/http';
import { lookupRelated, lookupRelatedSchema } from '@/server/modules/lookups';

export const GET = authedRoute(async (req, ctx) => {
  const q = parseQuery(req, lookupRelatedSchema);
  return Response.json(await lookupRelated(ctx, q.entity, q.id));
});
export const OPTIONS = preflight;
