/**
 * GET/POST /api/record-shares — 记录的共享名单与新建共享 / list a record's shares and share a record.
 */
import { authedRoute, parseBody, parseQuery, preflight } from '@/server/http';
import { createRecordShare, listRecordShares, recordShareCreateSchema, recordShareListSchema } from '@/server/modules/record-shares';

export const GET = authedRoute(async (req, ctx) => Response.json(await listRecordShares(ctx, parseQuery(req, recordShareListSchema))));
export const POST = authedRoute(async (req, ctx) => Response.json(await createRecordShare(ctx, await parseBody(req, recordShareCreateSchema)), { status: 201 }));
export const OPTIONS = preflight;
