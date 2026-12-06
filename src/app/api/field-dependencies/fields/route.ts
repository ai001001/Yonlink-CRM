/**
 * GET /api/field-dependencies/fields?entity= — 字段依赖可用的父字段与子字段 / parents and children usable in dependencies.
 */
import { z } from 'zod';
import { CustomEntity } from '@/generated/prisma/enums';
import { authedRoute, parseQuery, preflight } from '@/server/http';
import { dependencyCatalog } from '@/server/modules/field-dependencies';

const query = z.strictObject({ entity: z.enum(CustomEntity) });
export const GET = authedRoute(async (req, ctx) => Response.json(await dependencyCatalog(ctx, parseQuery(req, query).entity)));
export const OPTIONS = preflight;
