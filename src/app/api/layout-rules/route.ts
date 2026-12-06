/**
 * GET/POST /api/layout-rules — 布局规则列表与新建 / list and create layout rules.
 */
import { authedRoute, parseBody, parseQuery, preflight } from '@/server/http';
import { createLayoutRule, layoutRuleCreateSchema, layoutRuleListSchema, listLayoutRules } from '@/server/modules/layout-rules';

export const GET = authedRoute(async (req, ctx) => Response.json(await listLayoutRules(ctx, parseQuery(req, layoutRuleListSchema))));
export const POST = authedRoute(async (req, ctx) => Response.json(await createLayoutRule(ctx, await parseBody(req, layoutRuleCreateSchema)), { status: 201 }));
export const OPTIONS = preflight;
