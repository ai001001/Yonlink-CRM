/**
 * GET/POST /api/print-templates — 打印模板列表与新建（#100）/ list and create print templates (#100).
 */
import { authedRoute, parseBody, parseQuery, preflight } from '@/server/http';
import { createPrintTemplate, listPrintTemplates, printTemplateCreateSchema, printTemplateListSchema } from '@/server/modules/print-templates';

export const GET = authedRoute(async (req, ctx) => Response.json(await listPrintTemplates(ctx, parseQuery(req, printTemplateListSchema))));
export const POST = authedRoute(async (req, ctx) => Response.json(await createPrintTemplate(ctx, await parseBody(req, printTemplateCreateSchema)), { status: 201 }));
export const OPTIONS = preflight;
