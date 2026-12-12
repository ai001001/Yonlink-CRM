/**
 * GET/POST /api/holidays — 节假日与调休列表、新建（#93）/ list and create holidays and make-up workdays (#93).
 */
import { authedRoute, parseBody, parseQuery, preflight } from '@/server/http';
import { createHoliday, holidayCreateSchema, holidayListSchema, listHolidays } from '@/server/modules/business-hours';

export const GET = authedRoute(async (req, ctx) => Response.json(await listHolidays(ctx, parseQuery(req, holidayListSchema))));
export const POST = authedRoute(async (req, ctx) => Response.json(await createHoliday(ctx, await parseBody(req, holidayCreateSchema)), { status: 201 }));
export const OPTIONS = preflight;
