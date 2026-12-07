/**
 * POST /api/privacy/retention — 按保留期限匿名化线索（每次最多 200 条）/ anonymise leads past the retention period (up to 200 per run).
 */
import { authedRoute, preflight } from '@/server/http';
import { runRetention } from '@/server/modules/privacy';

export const POST = authedRoute(async (_req, ctx) => Response.json(await runRetention(ctx)));
export const OPTIONS = preflight;
