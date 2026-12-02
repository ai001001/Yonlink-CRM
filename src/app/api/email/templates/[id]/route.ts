/**
 * PATCH/DELETE /api/email/templates/:id — 修改、删除邮件模板 / update and delete an email template.
 */
import { authedRoute, parseBody, preflight, routeId } from '@/server/http';
import { deleteTemplate, templateUpdateSchema, updateTemplate } from '@/server/modules/emails';

export const PATCH = authedRoute(async (req, ctx, route) => Response.json(await updateTemplate(ctx, await routeId(route), await parseBody(req, templateUpdateSchema))));
export const DELETE = authedRoute(async (_req, ctx, route) => {
  await deleteTemplate(ctx, await routeId(route));
  return new Response(null, { status: 204 });
});
export const OPTIONS = preflight;
