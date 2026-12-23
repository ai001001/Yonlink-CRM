/**
 * POST /api/profile/password — 修改我的密码（需当前密码；其他会话失效）/ change my password (current password required; other sessions revoked).
 */
import { authedRoute, parseBody, preflight } from '@/server/http';
import { changePassword, passwordChangeSchema } from '@/server/modules/profile';

// 须改密码或须设置两步验证时都可以改密码 / allowed while a password change or two-step setup is pending
export const POST = authedRoute(async (req, ctx) => Response.json(await changePassword(ctx, await parseBody(req, passwordChangeSchema))), { allowMfaSetup: true, allowPasswordChange: true });
export const OPTIONS = preflight;
