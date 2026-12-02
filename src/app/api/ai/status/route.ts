/**
 * GET /api/ai/status — AI 状态（是否配置、是否开启、今日用量）/ AI status (configured, enabled, today's usage).
 */
import { authedRoute, preflight } from '@/server/http';
import { getAiStatus } from '@/server/modules/ai';

export const GET = authedRoute(async (_req, ctx) => Response.json(await getAiStatus(ctx)));
export const OPTIONS = preflight;
