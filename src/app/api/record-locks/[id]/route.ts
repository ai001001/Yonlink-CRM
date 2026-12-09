/**
 * PATCH/DELETE /api/record-locks/:id — 修改、删除记录锁定规则（#90）/ update and delete a record lock rule (#90).
 */
import { authedRoute, parseBody, preflight, routeId } from '@/server/http';
import { deleteLockRule, lockRuleUpdateSchema, updateLockRule } from '@/server/modules/record-locks';

export const PATCH = authedRoute(async (req, ctx, route) => Response.json(await updateLockRule(ctx, await routeId(route), await parseBody(req, lockRuleUpdateSchema))));
export const DELETE = authedRoute(async (_req, ctx, route) => {
  await deleteLockRule(ctx, await routeId(route));
  return new Response(null, { status: 204 });
});
export const OPTIONS = preflight;
