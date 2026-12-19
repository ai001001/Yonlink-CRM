/**
 * 产品组合包（#105，参考 Zoho CRM / Inventory 的组合产品）。
 * - 组成：维护产品（product.manage）可为产品设置组件与数量（整体替换，最多 20 个），设置后该产品即为组合包；清空即恢复
 *   为普通产品。不允许嵌套（组合包不能作组件，组件不能是组合包）与包含自身，组件须为本组织启用的产品；写审计。
 * - 价格：组合包按自身单价销售；同时给出“按组件合计”的参考价（同币种组件的单价 × 数量之和，币种不同的组件不计入并提示）。
 * - 库存：销售订单发货时，组合包明细按组件扣减（组合包数量 × 组件数量），组合包本身不记库存；取消已发货订单时按原发货
 *   流水退回组件（见 stock.ts）。可组装数量 = 各组件库存 ÷ 所需数量的最小值（向下取整，库存不足为 0）。
 * - 所有用户可查看组成。
 * Product bundles (#105, cf. Zoho CRM / Inventory composite items).
 * - Composition: product maintainers (product.manage) set components and quantities (replaced as a whole, at most 20);
 *   a product with components is a bundle, clearing them makes it a plain product again. No nesting (a bundle cannot be
 *   a component, a component cannot be a bundle) or self reference; components are active products of the
 *   organization; audited.
 * - Price: a bundle sells at its own unit price; a reference price "by components" is the sum of same-currency
 *   component prices × quantities (other currencies are left out and flagged).
 * - Stock: shipping a sales order takes bundle lines from their components (bundle quantity × component quantity);
 *   the bundle itself holds no stock; cancelling a shipped order returns the components by the original movements (see
 *   stock.ts). Buildable = the minimum over components of stock ÷ required quantity (rounded down, 0 when short).
 * - Everyone may view the composition.
 */
import { z } from 'zod';
import { Prisma } from '@/generated/prisma/client';
import { audit, by } from '../audit';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import { requirePermission } from '../permissions';

/** 每个组合包最多组件数 / max components per bundle */
export const MAX_COMPONENTS = 20;

const quantity = z
  .union([z.number(), z.string()])
  .transform((v) => String(v).trim())
  .refine((v) => /^\d{1,14}(\.\d{1,2})?$/.test(v) && Number(v) > 0, 'invalid_quantity');

/** 保存组成（整体替换）/ save the composition (replaces it) */
export const bundleSchema = z.strictObject({
  items: z
    .array(z.strictObject({ productId: z.uuid(), quantity }))
    .max(MAX_COMPONENTS)
    .refine((v) => new Set(v.map((x) => x.productId)).size === v.length, 'duplicate'),
});

const componentSelect = { quantity: true, component: { select: { id: true, sku: true, name: true, unit: true, unitPrice: true, currency: true, stockQuantity: true, isActive: true } } } satisfies Prisma.ProductBundleItemSelect;

/**
 * 产品的组成、可组装数量与参考价。
 * A product's composition, buildable count and reference price.
 */
export async function getBundle(ctx: AuthContext, productId: string) {
  const product = await prisma.product.findFirst({ where: { id: productId, organizationId: ctx.organizationId }, select: { id: true, currency: true, _count: { select: { componentOf: true } } } });
  if (!product) throw notFound();
  const rows = await prisma.productBundleItem.findMany({ where: { organizationId: ctx.organizationId, bundleId: productId }, select: componentSelect, orderBy: [{ position: 'asc' }, { id: 'asc' }] });
  let buildable: Prisma.Decimal | null = null;
  let reference = new Prisma.Decimal(0);
  let mixedCurrency = false;
  for (const r of rows) {
    const can = r.component.stockQuantity.lte(0) ? new Prisma.Decimal(0) : r.component.stockQuantity.div(r.quantity).floor();
    buildable = buildable === null || can.lt(buildable) ? can : buildable;
    if (r.component.currency === product.currency) reference = reference.plus(r.component.unitPrice.times(r.quantity));
    else mixedCurrency = true;
  }
  return {
    isBundle: rows.length > 0,
    // 已被用作组件的产品不能设为组合包 / products used as components cannot become bundles
    usedAsComponent: product._count.componentOf > 0,
    items: rows.map((r) => ({ ...r.component, unitPrice: r.component.unitPrice.toFixed(2), stockQuantity: r.component.stockQuantity.toFixed(2), quantity: r.quantity.toFixed(2) })),
    buildable: buildable === null ? null : buildable.toFixed(0),
    referencePrice: rows.length ? reference.toFixed(2) : null,
    currency: product.currency,
    mixedCurrency,
  };
}

/**
 * 保存组成（整体替换）。
 * Save the composition (replaces it).
 * @throws ApiError 400 items: self / nested / invalid_product；404 产品不存在 / missing product
 */
export async function saveBundle(ctx: AuthContext, productId: string, input: z.infer<typeof bundleSchema>) {
  requirePermission(ctx, 'product.manage');
  const org = ctx.organizationId;
  const fail = (code: string): never => {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid bundle', { items: [code] });
  };
  if (!(await prisma.product.count({ where: { id: productId, organizationId: org } }))) throw notFound();
  const ids = input.items.map((i) => i.productId);
  if (ids.includes(productId)) fail('self');
  await prisma.$transaction(async (tx) => {
    // 与数据库触发器使用同一把锁 / the same lock as the database trigger
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('product_bundles:' || ${org}::text))`;
    if (ids.length) {
      if (await tx.productBundleItem.count({ where: { organizationId: org, componentId: productId } })) fail('nested');
      if (await tx.productBundleItem.count({ where: { organizationId: org, bundleId: { in: ids } } })) fail('nested');
      const found = await tx.product.findMany({ where: { organizationId: org, id: { in: ids }, isActive: true }, select: { id: true } });
      if (found.length !== ids.length) fail('invalid_product');
    }
    const before = await tx.productBundleItem.findMany({ where: { organizationId: org, bundleId: productId }, select: { componentId: true, quantity: true }, orderBy: [{ position: 'asc' }, { id: 'asc' }] });
    await tx.productBundleItem.deleteMany({ where: { organizationId: org, bundleId: productId } });
    if (input.items.length) await tx.productBundleItem.createMany({ data: input.items.map((i, position) => ({ organizationId: org, bundleId: productId, componentId: i.productId, quantity: i.quantity, position })) });
    const fmt = (list: { componentId: string; quantity: Prisma.Decimal | string }[]) => list.map((x) => ({ productId: x.componentId, quantity: new Prisma.Decimal(x.quantity).toFixed(2) }));
    const after = fmt(input.items.map((i) => ({ componentId: i.productId, quantity: i.quantity })));
    if (JSON.stringify(fmt(before)) !== JSON.stringify(after)) await audit(tx, { ...by(ctx), action: 'product.bundle', entityType: 'product', entityId: productId, changes: { before: fmt(before), after } });
  });
  return getBundle(ctx, productId);
}

/**
 * 把单据明细展开为库存明细：组合包换成其组件（数量相乘），普通产品不变（在业务事务内调用）。
 * Expand document lines for stock: bundles become their components (quantities multiplied), plain products stay
 * (call inside the business transaction).
 */
export async function expandBundles(tx: Prisma.TransactionClient, organizationId: string, lines: { sku: string; quantity: Prisma.Decimal | string }[]): Promise<{ sku: string; quantity: Prisma.Decimal }[]> {
  const skus = [...new Set(lines.map((l) => l.sku.toUpperCase()))];
  const bundles = await tx.product.findMany({
    where: { organizationId, sku: { in: skus }, bundleItems: { some: {} } },
    select: { sku: true, bundleItems: { select: { quantity: true, component: { select: { sku: true } } }, orderBy: [{ position: 'asc' }, { id: 'asc' }] } },
  });
  const bySku = new Map(bundles.map((b) => [b.sku, b.bundleItems]));
  return lines.flatMap((l) => {
    const q = new Prisma.Decimal(l.quantity);
    const items = bySku.get(l.sku.toUpperCase());
    return items ? items.map((i) => ({ sku: i.component.sku, quantity: q.times(i.quantity) })) : [{ sku: l.sku, quantity: q }];
  });
}
