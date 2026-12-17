/**
 * PUT/DELETE /api/report-schedules/:id — 修改（整体替换）、删除定时任务（#104）/ update (replace) and delete a report schedule (#104).
 */
import { authedRoute, parseBody, preflight, routeId } from '@/server/http';
import { deleteSchedule, scheduleUpdateSchema, updateSchedule } from '@/server/modules/report-schedules';

export const PUT = authedRoute(async (req, ctx, route) => Response.json(await updateSchedule(ctx, await routeId(route), await parseBody(req, scheduleUpdateSchema))));
export const DELETE = authedRoute(async (_req, ctx, route) => {
  await deleteSchedule(ctx, await routeId(route));
  return new Response(null, { status: 204 });
});
export const OPTIONS = preflight;
