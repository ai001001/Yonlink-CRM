/**
 * POST /api/contacts/import — CSV 或 Excel 导入（dryRun=true 时只预检不写入）/ CSV or Excel import (dry run validates only).
 */
import { authedRoute, parseBody, preflight } from '@/server/http';
import { importSchema } from '@/server/modules/import-export';
import { importRelated } from '@/server/modules/import-related';

export const POST = authedRoute(async (req, ctx) => Response.json(await importRelated(ctx, 'contacts', await parseBody(req, importSchema))));
export const OPTIONS = preflight;
