/**
 * GET /api/layout-rules/fields?entity= — 布局规则可用的字段 / fields usable in layout rules.
 */
import { z } from 'zod';
import { CustomEntity } from '@/generated/prisma/enums';
import { authedRoute, parseQuery, preflight } from '@/server/http';
import { layoutCatalog } from '@/server/modules/layout-rules';

const query = z.strictObject({ entity: z.enum(CustomEntity) });
export const GET = authedRoute(async (req, ctx) => Response.json(await layoutCatalog(ctx, parseQuery(req, query).entity)));
export const OPTIONS = preflight;
