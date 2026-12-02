/**
 * GET /api/email/status — 邮件发送状态（是否配置、发件地址、今日已发）/ email status (configured, sender, sent today).
 */
import { authedRoute, preflight } from '@/server/http';
import { getEmailStatus } from '@/server/modules/emails';

export const GET = authedRoute(async (_req, ctx) => Response.json(await getEmailStatus(ctx)));
export const OPTIONS = preflight;
