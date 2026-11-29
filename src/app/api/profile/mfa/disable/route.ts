/**
 * POST /api/profile/mfa/disable — 关闭两步验证（需密码与验证码）/ turn off two-step verification (password and code).
 */
import { authedRoute, parseBody, preflight } from '@/server/http';
import { disableMfa, mfaDisableSchema } from '@/server/modules/mfa';

export const POST = authedRoute(async (req, ctx) => {
  await disableMfa(ctx, await parseBody(req, mfaDisableSchema));
  return new Response(null, { status: 204 });
});
export const OPTIONS = preflight;
