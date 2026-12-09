/**
 * GET /api/record-locks/status?entity=&recordId= — 记录是否锁定、规则名称、当前用户能否修改（#90）/ lock status of a record (#90).
 */
import { authedRoute, parseQuery, preflight } from '@/server/http';
import { lockStatus, lockStatusSchema } from '@/server/modules/record-locks';

export const GET = authedRoute(async (req, ctx) => Response.json(await lockStatus(ctx, parseQuery(req, lockStatusSchema))));
export const OPTIONS = preflight;
