/**
 * POST /api/auth/verify-email/resend — 重新发送验证邮件（公开接口；结果不泄露邮箱是否存在）/ resend the verification email (public; the answer never reveals whether the email exists).
 */
import { requestMeta } from '@/server/audit';
import { parseBody, preflight, publicRoute } from '@/server/http';
import { appBaseUrl, resendSchema, resendVerification } from '@/server/modules/email-verification';

export const POST = publicRoute(async (req) => Response.json(await resendVerification(await parseBody(req, resendSchema), appBaseUrl(req), requestMeta(req)), { status: 202 }));
export const OPTIONS = preflight;
