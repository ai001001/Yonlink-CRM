/**
 * GET/POST /api/email/templates — 邮件模板列表与新建 / list and create email templates.
 */
import { authedRoute, parseBody, preflight } from '@/server/http';
import { createTemplate, listTemplates, templateCreateSchema } from '@/server/modules/emails';

export const GET = authedRoute(async (_req, ctx) => Response.json(await listTemplates(ctx)));
export const POST = authedRoute(async (req, ctx) => Response.json(await createTemplate(ctx, await parseBody(req, templateCreateSchema)), { status: 201 }));
export const OPTIONS = preflight;
