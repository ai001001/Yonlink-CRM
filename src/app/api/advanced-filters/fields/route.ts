/**
 * GET /api/advanced-filters/fields?entity= — 高级筛选可用的字段（#96）/ fields usable in advanced filters (#96).
 */
import { authedRoute, parseQuery, preflight } from '@/server/http';
import { advancedFields, advancedFieldsSchema } from '@/server/modules/advanced-filters';

export const GET = authedRoute(async (req, ctx) => Response.json(await advancedFields(ctx, parseQuery(req, advancedFieldsSchema).entity)));
export const OPTIONS = preflight;
