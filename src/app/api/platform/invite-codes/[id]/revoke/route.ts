/**
 * POST /api/platform/invite-codes/:id/revoke — 作废未使用的邀请码（平台管理员）/ void an unused invite code (platform admins).
 */
import { authedRoute, preflight, routeId } from '@/server/http';
import { revokeInviteCode } from '@/server/modules/platform';

export const POST = authedRoute(async (_req, ctx, route) => {
  await revokeInviteCode(ctx, await routeId(route));
  return new Response(null, { status: 204 });
});
export const OPTIONS = preflight;
