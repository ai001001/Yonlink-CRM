/**
 * POST /api/ai/summary — 生成记录的 AI 摘要 / generate an AI summary of a record.
 */
import { authedRoute, parseBody, preflight } from '@/server/http';
import { aiSummarySchema, summarize } from '@/server/modules/ai';

export const POST = authedRoute(async (req, ctx) => Response.json(await summarize(ctx, await parseBody(req, aiSummarySchema))));
export const OPTIONS = preflight;
