/**
 * GET/POST /api/sharing-rules — 共享规则列表与新建（需 user.manage）/ list and create sharing rules (user.manage).
 */
import { authedRoute, parseBody, preflight } from '@/server/http';
import { createSharingRule, listSharingRules, sharingCreateSchema } from '@/server/modules/sharing-rules';

export const GET = authedRoute(async (_req, ctx) => Response.json(await listSharingRules(ctx)));
export const POST = authedRoute(async (req, ctx) => Response.json(await createSharingRule(ctx, await parseBody(req, sharingCreateSchema)), { status: 201 }));
export const OPTIONS = preflight;
