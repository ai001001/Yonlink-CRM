/**
 * PATCH/DELETE /api/print-templates/:id — 修改、删除打印模板（#100）/ update and delete a print template (#100).
 */
import { authedRoute, parseBody, preflight, routeId } from '@/server/http';
import { deletePrintTemplate, printTemplateUpdateSchema, updatePrintTemplate } from '@/server/modules/print-templates';

export const PATCH = authedRoute(async (req, ctx, route) => Response.json(await updatePrintTemplate(ctx, await routeId(route), await parseBody(req, printTemplateUpdateSchema))));
export const DELETE = authedRoute(async (_req, ctx, route) => {
  await deletePrintTemplate(ctx, await routeId(route));
  return new Response(null, { status: 204 });
});
export const OPTIONS = preflight;
