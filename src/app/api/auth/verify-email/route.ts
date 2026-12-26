/**
 * POST /api/auth/verify-email — 用邮件中的令牌验证注册邮箱（公开接口，按 IP 限流）/ verify the registration email with the emailed token (public, limited per IP).
 */
import { requestMeta } from '@/server/audit';
import { parseBody, preflight, publicRoute } from '@/server/http';
import { verifyEmail, verifySchema } from '@/server/modules/email-verification';

export const POST = publicRoute(async (req) => Response.json(await verifyEmail(await parseBody(req, verifySchema), requestMeta(req))));
export const OPTIONS = preflight;
