/**
 * POST /api/auth/mfa — 登录第二步：凭挑战与验证码（或恢复码）换取会话 / second sign-in step: challenge + code (or recovery code) for a session.
 */
import { z } from 'zod';
import { requestMeta } from '@/server/audit';
import { completeMfaLogin } from '@/server/auth';
import { parseBody, preflight, publicRoute } from '@/server/http';

const body = z.strictObject({ challenge: z.string().min(1).max(100), code: z.string().trim().min(6).max(20) });

export const POST = publicRoute(async (req) => {
  const { challenge, code } = await parseBody(req, body);
  return Response.json(await completeMfaLogin(challenge, code, requestMeta(req)));
});
export const OPTIONS = preflight;
