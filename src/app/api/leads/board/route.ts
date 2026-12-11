/**
 * GET /api/leads/board — 线索看板（按状态分列，#92）；卡片按字段权限去掉隐藏字段 / lead board by status (#92); hidden fields are removed from cards.
 */
import { authedRoute, parseQuery, preflight } from '@/server/http';
import { maskRecords } from '@/server/field-security';
import { leadBoard, leadBoardSchema } from '@/server/modules/leads';

export const GET = authedRoute(async (req, ctx) => {
  const board = await leadBoard(ctx, parseQuery(req, leadBoardSchema));
  return Response.json({ columns: board.columns.map((c) => ({ ...c, items: maskRecords(ctx, 'LEAD', c.items) })) });
});
export const OPTIONS = preflight;
