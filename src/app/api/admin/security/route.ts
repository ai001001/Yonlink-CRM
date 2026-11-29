/**
 * GET/PUT /api/admin/security — 组织登录安全设置（是否要求两步验证、允许的 IP 范围）/ organization sign-in security (two-step requirement, allowed IP ranges).
 */
import { authedRoute, parseBody, preflight } from '@/server/http';
import { clientIp } from '@/server/ip-access';
import { getSecurity, securityUpdateSchema, updateSecurity } from '@/server/modules/mfa';

export const GET = authedRoute(async (req, ctx) => Response.json(await getSecurity(ctx, clientIp(req))));
export const PUT = authedRoute(async (req, ctx) => Response.json(await updateSecurity(ctx, await parseBody(req, securityUpdateSchema), clientIp(req))));
export const OPTIONS = preflight;
