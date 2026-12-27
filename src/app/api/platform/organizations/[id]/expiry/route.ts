/**
 * POST /api/platform/organizations/:id/expiry — 设置公司到期时间（null 为不到期；平台管理员）/ set a company's expiry (null = never; platform admins).
 */
import { authedRoute, parseBody, preflight, routeId } from '@/server/http';
import { expirySchema, setOrganizationExpiry } from '@/server/modules/platform';

export const POST = authedRoute(async (req, ctx, route) => Response.json(await setOrganizationExpiry(ctx, await routeId(route), await parseBody(req, expirySchema))));
export const OPTIONS = preflight;
