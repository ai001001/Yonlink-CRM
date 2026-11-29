/**
 * POST /api/profile/mfa/setup — 开始设置两步验证（返回密钥与二维码地址）/ start setup (returns the secret and the QR URI).
 */
import { authedRoute, preflight } from '@/server/http';
import { startMfaSetup } from '@/server/modules/mfa';

export const POST = authedRoute(async (_req, ctx) => Response.json(await startMfaSetup(ctx)), { allowMfaSetup: true });
export const OPTIONS = preflight;
