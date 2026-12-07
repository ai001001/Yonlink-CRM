/**
 * POST /api/privacy/anonymize — 匿名化一条线索或联系人（不可恢复）/ anonymise a lead or contact (irreversible).
 */
import { authedRoute, parseBody, preflight } from '@/server/http';
import { anonymize, anonymizeSchema } from '@/server/modules/privacy';

export const POST = authedRoute(async (req, ctx) => Response.json(await anonymize(ctx, await parseBody(req, anonymizeSchema))));
export const OPTIONS = preflight;
