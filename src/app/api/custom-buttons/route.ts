/**
 * GET/POST /api/custom-buttons — 自定义按钮列表（含合并字段目录）与新建（#103）/ list (with merge fields) and create custom buttons (#103).
 */
import { authedRoute, parseBody, parseQuery, preflight } from '@/server/http';
import { buttonCreateSchema, buttonListSchema, createButton, listButtons } from '@/server/modules/custom-buttons';

export const GET = authedRoute(async (req, ctx) => Response.json(await listButtons(ctx, parseQuery(req, buttonListSchema))));
export const POST = authedRoute(async (req, ctx) => Response.json(await createButton(ctx, await parseBody(req, buttonCreateSchema)), { status: 201 }));
export const OPTIONS = preflight;
