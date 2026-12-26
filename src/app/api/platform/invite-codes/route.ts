/**
 * GET/POST /api/platform/invite-codes — 邀请码列表与生成（平台管理员；邀请码只在生成时返回一次）/ list and issue invite codes (platform admins; the code is returned once).
 */
import { authedRoute, parseBody, preflight } from '@/server/http';
import { createInviteCode, inviteCreateSchema, listInviteCodes } from '@/server/modules/platform';

export const GET = authedRoute(async (_req, ctx) => Response.json(await listInviteCodes(ctx)));
export const POST = authedRoute(async (req, ctx) => Response.json(await createInviteCode(ctx, await parseBody(req, inviteCreateSchema)), { status: 201 }));
export const OPTIONS = preflight;
