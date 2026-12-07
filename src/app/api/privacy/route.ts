/**
 * GET/PUT /api/privacy — 隐私设置（线索保留期限）与待处理数量 / privacy settings (lead retention) and due counts.
 */
import { authedRoute, parseBody, preflight } from '@/server/http';
import { getPrivacy, privacySettingsSchema, updatePrivacy } from '@/server/modules/privacy';

export const GET = authedRoute(async (_req, ctx) => Response.json(await getPrivacy(ctx)));
export const PUT = authedRoute(async (req, ctx) => Response.json(await updatePrivacy(ctx, await parseBody(req, privacySettingsSchema))));
export const OPTIONS = preflight;
