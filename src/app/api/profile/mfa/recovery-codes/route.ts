/**
 * POST /api/profile/mfa/recovery-codes — 重新生成恢复码（需验证码）/ regenerate recovery codes (needs a code).
 */
import { authedRoute, parseBody, preflight } from '@/server/http';
import { mfaRegenerateSchema, regenerateRecoveryCodes } from '@/server/modules/mfa';

export const POST = authedRoute(async (req, ctx) => Response.json(await regenerateRecoveryCodes(ctx, await parseBody(req, mfaRegenerateSchema))));
export const OPTIONS = preflight;
