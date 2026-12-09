/**
 * GET/POST /api/record-locks — 记录锁定规则列表与新建（#90）/ list and create record lock rules (#90).
 */
import { authedRoute, parseBody, parseQuery, preflight } from '@/server/http';
import { createLockRule, listLockRules, lockRuleCreateSchema, lockRuleListSchema } from '@/server/modules/record-locks';

export const GET = authedRoute(async (req, ctx) => Response.json(await listLockRules(ctx, parseQuery(req, lockRuleListSchema))));
export const POST = authedRoute(async (req, ctx) => Response.json(await createLockRule(ctx, await parseBody(req, lockRuleCreateSchema)), { status: 201 }));
export const OPTIONS = preflight;
