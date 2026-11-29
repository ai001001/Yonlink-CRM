/**
 * POST /api/profile/mfa/enable — 输入验证码确认启用，返回恢复码（只此一次）/ confirm with a code; returns the recovery codes (once).
 */
import { authedRoute, parseBody, preflight } from '@/server/http';
import { enableMfa, mfaEnableSchema } from '@/server/modules/mfa';

export const POST = authedRoute(async (req, ctx) => Response.json(await enableMfa(ctx, await parseBody(req, mfaEnableSchema))), { allowMfaSetup: true });
export const OPTIONS = preflight;
