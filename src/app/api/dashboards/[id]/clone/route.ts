/**
 * POST /api/dashboards/:id/clone — 复制为自己的私有仪表盘 / copy into a private dashboard of one's own.
 */
import { z } from 'zod';
import { authedRoute, parseBody, preflight, routeId } from '@/server/http';
import { cloneDashboard } from '@/server/modules/dashboards';
import { requiredText } from '@/server/validation';

const body = z.strictObject({ name: requiredText(100) });

export const POST = authedRoute(async (req, ctx, route) => Response.json(await cloneDashboard(ctx, await routeId(route), (await parseBody(req, body)).name), { status: 201 }));
export const OPTIONS = preflight;
