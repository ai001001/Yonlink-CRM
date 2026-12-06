/**
 * POST /api/contacts/import/analyze — 分析导入文件：表头、样例、建议的列对应与可选字段 / analyse an import file: headers, samples, suggested mapping and fields.
 */
import { authedRoute, parseBody, preflight } from '@/server/http';
import { analyzeImport, importFileSchema } from '@/server/modules/import-export';

export const POST = authedRoute(async (req, ctx) => Response.json(await analyzeImport(ctx, 'contacts', await parseBody(req, importFileSchema))));
export const OPTIONS = preflight;
