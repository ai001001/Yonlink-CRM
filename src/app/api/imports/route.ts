/**
 * GET /api/imports — 导入记录（本人的；能管理用户的角色看全组织）/ import history (own; user managers see the organization's).
 */
import { authedRoute, preflight } from '@/server/http';
import { listImports } from '@/server/modules/imports';

export const GET = authedRoute(async (_req, ctx) => Response.json(await listImports(ctx)));
export const OPTIONS = preflight;
