/**
 * GET /api/custom-buttons/render — 为一条可见记录生成当前用户的按钮链接（#103）/ build the user's button links for a visible record (#103).
 */
import { authedRoute, parseQuery, preflight } from '@/server/http';
import { buttonRenderSchema, renderButtons } from '@/server/modules/custom-buttons';

export const GET = authedRoute(async (req, ctx) => Response.json(await renderButtons(ctx, parseQuery(req, buttonRenderSchema))));
export const OPTIONS = preflight;
