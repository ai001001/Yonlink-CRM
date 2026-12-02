/**
 * GET/POST /api/email/messages — 记录的邮件列表与发送 / a record's emails and sending.
 */
import { authedRoute, parseBody, parseQuery, preflight } from '@/server/http';
import { emailListSchema, emailSendSchema, listEmails, sendEmail } from '@/server/modules/emails';

export const GET = authedRoute(async (req, ctx) => Response.json(await listEmails(ctx, parseQuery(req, emailListSchema))));
export const POST = authedRoute(async (req, ctx) => Response.json(await sendEmail(ctx, await parseBody(req, emailSendSchema)), { status: 202 }));
export const OPTIONS = preflight;
