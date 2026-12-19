/**
 * GET/PUT /api/products/:id/bundle — 产品组合包的组成（#105，整体替换）/ a product bundle's composition (#105, replaced as a whole).
 */
import { authedRoute, parseBody, preflight, routeId } from '@/server/http';
import { bundleSchema, getBundle, saveBundle } from '@/server/modules/product-bundles';

export const GET = authedRoute(async (_req, ctx, route) => Response.json(await getBundle(ctx, await routeId(route))));
export const PUT = authedRoute(async (req, ctx, route) => Response.json(await saveBundle(ctx, await routeId(route), await parseBody(req, bundleSchema))));
export const OPTIONS = preflight;
