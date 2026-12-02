/**
 * PUT /api/ai/settings — 修改 AI 设置（管理员）/ update AI settings (admins).
 */
import { authedRoute, parseBody, preflight } from '@/server/http';
import { aiSettingsSchema, updateAiSettings } from '@/server/modules/ai';

export const PUT = authedRoute(async (req, ctx) => Response.json(await updateAiSettings(ctx, await parseBody(req, aiSettingsSchema))));
export const OPTIONS = preflight;
