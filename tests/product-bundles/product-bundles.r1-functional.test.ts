/**
 * 产品组合包 第一轮：功能测试（保存与读取组成、可组装数量与参考价（含不同币种提示）、整体替换与清空、审计；校验：自身、
 * 嵌套、停用或其他组织的产品、数量格式、重复、超过 20 个；权限：只有 product.manage 可维护，所有人可查看；被用作组件的
 * 产品不能删除；销售订单发货时按组件扣减库存，取消时按原流水退回组件）。
 * Product bundles round 1: functional tests (save and read the composition, buildable count and reference price
 * (with the mixed-currency flag), whole replacement and clearing, audit; validation: self, nesting, inactive or
 * other-tenant products, quantity format, duplicates, more than 20; permissions: product.manage maintains, everyone
 * views; component products cannot be deleted; shipping takes stock from components and cancelling returns them).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as dealItems from '@/app/api/deals/[id]/items/route';
import * as deals from '@/app/api/deals/route';
import * as bundle from '@/app/api/products/[id]/bundle/route';
import * as productItem from '@/app/api/products/[id]/route';
import * as stock from '@/app/api/products/[id]/stock/route';
import * as products from '@/app/api/products/route';
import * as quoteStatus from '@/app/api/quotes/[id]/status/route';
import * as quotes from '@/app/api/quotes/route';
import * as orderStatus from '@/app/api/sales-orders/[id]/status/route';
import * as orders from '@/app/api/sales-orders/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const newProduct = async (sku: string, unitPrice: string, currency = 'CNY') => (await call(products.POST, { token: a.token, body: { sku, name: sku, unit: '件', unitPrice, currency } })).json as { id: string };
const put = (id: string, items: object[], token = a.token) => call(bundle.PUT, { token, params: { id }, body: { items }, method: 'PUT' });
const get = (id: string, token = a.token) => call(bundle.GET, { token, params: { id } });
const adjust = (id: string, quantity: string) => call(stock.POST, { token: a.token, params: { id }, body: { mode: 'add', quantity, note: '期初' } });
const stockOf = async (id: string) => (await prisma.product.findUniqueOrThrow({ where: { id } })).stockQuantity.toString();

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('product bundles R1', () => {
  it('组成、可组装数量与参考价 / composition, buildable and reference price', async () => {
    const kit = await newProduct('KIT', '100');
    const gasket = await newProduct('GK', '12');
    const pipe = await newProduct('OP', '18.5');
    const usd = await newProduct('USD-PART', '5', 'USD');
    expect((await get(kit.id)).json).toMatchObject({ isBundle: false, items: [], buildable: null, referencePrice: null });
    await adjust(gasket.id, '9');
    await adjust(pipe.id, '10');
    const r = await put(kit.id, [{ productId: gasket.id, quantity: 2 }, { productId: pipe.id, quantity: '1.5' }]);
    expect(r.status).toBe(200);
    // 垫片 9 ÷ 2 = 4，油管 10 ÷ 1.5 = 6 → 4；参考价 12×2 + 18.5×1.5 = 51.75 / buildable 4; reference 51.75
    expect(r.json).toMatchObject({ isBundle: true, buildable: '4', referencePrice: '51.75', currency: 'CNY', mixedCurrency: false });
    expect(r.json.items.map((i: { sku: string; quantity: string }) => [i.sku, i.quantity])).toEqual([['GK', '2.00'], ['OP', '1.50']]);
    // 不同币种的组件不计入参考价 / other-currency components are left out of the reference
    const mixed = (await put(kit.id, [{ productId: gasket.id, quantity: 1 }, { productId: usd.id, quantity: 1 }])).json;
    expect(mixed).toMatchObject({ referencePrice: '12.00', mixedCurrency: true, buildable: '0' });
    // 列表标记组合包 / the list flags bundles
    const list = (await call(products.GET, { token: a.token, query: { pageSize: '50' } })).json.items as { sku: string; _count: { bundleItems: number } }[];
    expect(list.find((p) => p.sku === 'KIT')!._count.bundleItems).toBe(2);
    // 清空 / clear
    expect((await put(kit.id, [])).json.isBundle).toBe(false);
    const logs = await prisma.auditLog.findMany({ where: { action: 'product.bundle', entityId: kit.id }, orderBy: { createdAt: 'asc' } });
    expect(logs).toHaveLength(3);
    // 相同内容不写审计 / unchanged composition writes no audit
    await put(kit.id, []);
    expect(await prisma.auditLog.count({ where: { action: 'product.bundle', entityId: kit.id } })).toBe(3);
  });

  it('校验与权限 / validation and permissions', async () => {
    const kit = await newProduct('KIT', '100');
    const part = await newProduct('P1', '10');
    const other = await newProduct('P2', '10');
    const details = async (id: string, items: object[]) => (await put(id, items)).json.error?.details;
    expect(await details(kit.id, [{ productId: kit.id, quantity: 1 }])).toEqual({ items: ['self'] });
    await put(kit.id, [{ productId: part.id, quantity: 1 }]);
    // 嵌套：组件不能成为组合包，组合包不能作组件 / nesting both ways
    expect(await details(part.id, [{ productId: other.id, quantity: 1 }])).toEqual({ items: ['nested'] });
    expect(await details(other.id, [{ productId: kit.id, quantity: 1 }])).toEqual({ items: ['nested'] });
    expect((await get(part.id)).json.usedAsComponent).toBe(true);
    // 停用与其他组织 / inactive and other tenants
    await call(productItem.PATCH, { token: a.token, params: { id: other.id }, body: { isActive: false }, method: 'PATCH' });
    expect(await details(kit.id, [{ productId: other.id, quantity: 1 }])).toEqual({ items: ['invalid_product'] });
    const b = await createTenant('B');
    const foreign = (await call(products.POST, { token: b.token, body: { sku: 'F1', name: 'F1', unit: '件', unitPrice: '1' } })).json;
    expect(await details(kit.id, [{ productId: foreign.id, quantity: 1 }])).toEqual({ items: ['invalid_product'] });
    expect((await get(kit.id, b.token)).status).toBe(404);
    for (const items of [
      [{ productId: part.id, quantity: 0 }],
      [{ productId: part.id, quantity: -1 }],
      [{ productId: part.id, quantity: '1.234' }],
      [{ productId: part.id, quantity: 1 }, { productId: part.id, quantity: 2 }],
      [{ productId: part.id }],
      [{ productId: part.id, quantity: 1, price: '1' }],
      Array.from({ length: 21 }, () => ({ productId: part.id, quantity: 1 })),
    ]) expect((await put(kit.id, items)).status).toBe(400);
    // 权限 / permissions
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    expect((await get(kit.id, rep.token)).status).toBe(200);
    expect((await put(kit.id, [], rep.token)).status).toBe(403);
    // 被用作组件的产品不能删除 / component products cannot be deleted
    expect((await call(productItem.DELETE, { token: a.token, params: { id: part.id }, method: 'DELETE' })).json.error.details).toEqual({ product: ['bundle_component'] });
    // 删除组合包时组成一并删除 / deleting the bundle removes its composition
    expect((await call(productItem.DELETE, { token: a.token, params: { id: kit.id }, method: 'DELETE' })).status).toBe(204);
    expect(await prisma.productBundleItem.count()).toBe(0);
  });

  it('发货按组件扣减库存 / shipping takes stock from components', async () => {
    const kit = await newProduct('KIT', '100');
    const gasket = await newProduct('GK', '12');
    const pipe = await newProduct('OP', '18');
    const plain = await newProduct('PLAIN', '50');
    await put(kit.id, [{ productId: gasket.id, quantity: 2 }, { productId: pipe.id, quantity: 1 }]);
    for (const id of [gasket.id, pipe.id, plain.id]) await adjust(id, '20');
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
    const deal = (await call(deals.POST, { token: a.token, body: { name: '单', accountId: acc.id } })).json;
    await call(dealItems.POST, { token: a.token, params: { id: deal.id }, body: { productId: kit.id, quantity: '3' } });
    await call(dealItems.POST, { token: a.token, params: { id: deal.id }, body: { productId: plain.id, quantity: '2' } });
    const q = (await call(quotes.POST, { token: a.token, body: { dealId: deal.id } })).json;
    await call(quoteStatus.POST, { token: a.token, params: { id: q.id }, body: { status: 'SENT' } });
    await call(quoteStatus.POST, { token: a.token, params: { id: q.id }, body: { status: 'ACCEPTED' } });
    const order = (await call(orders.POST, { token: a.token, body: { quoteId: q.id } })).json;
    const shipped = await call(orderStatus.POST, { token: a.token, params: { id: order.id }, body: { status: 'SHIPPED' } });
    expect(shipped.status).toBe(200);
    // 3 套 × 2 垫片 = 6，3 × 1 油管 = 3，普通产品 2；组合包本身不记库存 / 6 gaskets, 3 pipes, 2 plain; the bundle holds no stock
    expect([await stockOf(gasket.id), await stockOf(pipe.id), await stockOf(plain.id), await stockOf(kit.id)]).toEqual(['14', '17', '18', '0']);
    expect(await prisma.stockMovement.count({ where: { productId: kit.id } })).toBe(0);
    // 取消后按原流水退回组件 / cancelling returns the components
    expect((await call(orderStatus.POST, { token: a.token, params: { id: order.id }, body: { status: 'CANCELLED' } })).status).toBe(200);
    expect([await stockOf(gasket.id), await stockOf(pipe.id), await stockOf(plain.id)]).toEqual(['20', '20', '20']);
  });
});
