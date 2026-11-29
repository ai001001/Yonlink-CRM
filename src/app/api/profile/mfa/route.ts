/**
 * GET /api/profile/mfa — 当前用户的两步验证状态（组织要求而未启用时也可访问）/ the user's two-step status (allowed during required setup).
 */
import { authedRoute, preflight } from '@/server/http';
import { mfaStatus } from '@/server/modules/mfa';

export const GET = authedRoute(async (_req, ctx) => Response.json(await mfaStatus(ctx)), { allowMfaSetup: true });
export const OPTIONS = preflight;
