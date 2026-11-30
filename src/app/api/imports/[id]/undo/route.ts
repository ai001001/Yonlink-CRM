/**
 * POST /api/imports/:id/undo — 撤销导入（新建的记录放入回收站）/ undo an import (created records go to the recycle bin).
 */
import { authedRoute, preflight, routeId } from '@/server/http';
import { undoImport } from '@/server/modules/imports';

export const POST = authedRoute(async (_req, ctx, route) => Response.json(await undoImport(ctx, await routeId(route))));
export const OPTIONS = preflight;
