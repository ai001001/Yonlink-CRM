/**
 * POST /api/admin/users/:id/mfa-reset — 管理员重置用户的两步验证（并注销其会话）/ admin resets a user's two-step setup (and revokes sessions).
 */
import { authedRoute, preflight, routeId } from '@/server/http';
import { resetUserMfa } from '@/server/modules/mfa';

export const POST = authedRoute(async (_req, ctx, route) => {
  await resetUserMfa(ctx, await routeId(route));
  return new Response(null, { status: 204 });
});
export const OPTIONS = preflight;
