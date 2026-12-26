/**
 * GET /api/platform/organizations — 各公司概况（平台管理员）/ every company's overview (platform admins).
 */
import { authedRoute, preflight } from '@/server/http';
import { listOrganizations } from '@/server/modules/platform';

export const GET = authedRoute(async (_req, ctx) => Response.json(await listOrganizations(ctx)));
export const OPTIONS = preflight;
