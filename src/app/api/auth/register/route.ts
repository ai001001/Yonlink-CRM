/**
 * POST /api/auth/register — 用邀请码注册新公司（公开接口，按 IP 限流）/ register a new company with an invite code (public, limited per IP).
 */
import { requestMeta } from '@/server/audit';
import { parseBody, preflight, publicRoute } from '@/server/http';
import { appBaseUrl } from '@/server/modules/email-verification';
import { registerOrganization, registerSchema } from '@/server/modules/registration';

export const POST = publicRoute(async (req) => Response.json(await registerOrganization(await parseBody(req, registerSchema), appBaseUrl(req), requestMeta(req)), { status: 201 }));
export const OPTIONS = preflight;
