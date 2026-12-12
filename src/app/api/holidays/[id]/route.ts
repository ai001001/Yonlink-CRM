/**
 * DELETE /api/holidays/:id — 删除节假日（#93）/ delete a holiday (#93).
 */
import { authedRoute, preflight, routeId } from '@/server/http';
import { deleteHoliday } from '@/server/modules/business-hours';

export const DELETE = authedRoute(async (_req, ctx, route) => {
  await deleteHoliday(ctx, await routeId(route));
  return new Response(null, { status: 204 });
});
export const OPTIONS = preflight;
