/**
 * GET/PUT /api/business-hours — 工作时间（#93）/ business hours (#93).
 */
import { authedRoute, parseBody, preflight } from '@/server/http';
import { businessHoursSchema, getBusinessHours, saveBusinessHours } from '@/server/modules/business-hours';

export const GET = authedRoute(async (_req, ctx) => Response.json(await getBusinessHours(ctx)));
export const PUT = authedRoute(async (req, ctx) => Response.json(await saveBusinessHours(ctx, await parseBody(req, businessHoursSchema))));
export const OPTIONS = preflight;
