/**
 * 产品组合包 第二轮：集成测试（指定仓库发货时从该仓库扣减组件；发货后修改组成，取消仍按原发货流水退回；并发互设组件
 * 不会形成嵌套；数据库兜底；演示数据可组装数量正确）。
 * Product bundles round 2: integration tests (shipping from a named warehouse takes components from it; changing the
 * composition after shipping still returns the originally shipped components; concurrent cross-assignments cannot nest;
 * database guards; demo data buildable count).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as dealItems from '@/app/api/deals/[id]/items/route';
import * as deals from '@/app/api/deals/route';
import * as bundle from '@/app/api/products/[id]/bundle/route';
import * as stock from '@/app/api/products/[id]/stock/route';
import * as products from '@/app/api/products/route';
import * as quoteStatus from '@/app/api/quotes/[id]/status/route';
import * as quotes from '@/app/api/quotes/route';
import * as orderStatus from '@/app/api/sales-orders/[id]/status/route';
import * as orders from '@/app/api/sales-orders/route';
import * as warehouses from '@/app/api/warehouses/route';
import { DEMO_ORG_NAME } from '../../prisma/demo-data';
import { seedDemo } from '../../prisma/seed-demo';
import { prisma } from '@/server/db';
import { call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const newProduct = async (sku: string, unitPrice: string, currency = 'CNY') => (await call(products.POST, { token: a.token, body: { sku, name: sku, unit: '件', unitPrice, currency } })).json as { id: string };
const put = (id: string, items: object[], token = a.token) => call(bundle.PUT, { token, params: { id }, body: { items }, method: 'PUT' });
const adjust = (id: string, quantity: string, warehouseId?: string) => call(stock.POST, { token: a.token, params: { id }, body: { mode: 'add', quantity, note: '期初', ...(warehouseId ? { warehouseId } : {}) } });
const stockOf = async (id: string) => (await prisma.product.findUniqueOrThrow({ where: { id } })).stockQuantity.toString();

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

/** 从组合包建一张已接受报价单并生成订单 / build an order from an accepted quote of the bundle */
async function orderOf(productId: string, quantity: string) {
  const acc = (await call(accounts.POST, { token: a.token, body: { name: `客户${Math.random()}` } })).json;
  const deal = (await call(deals.POST, { token: a.token, body: { name: '单', accountId: acc.id } })).json;
  await call(dealItems.POST, { token: a.token, params: { id: deal.id }, body: { productId, quantity } });
  const q = (await call(quotes.POST, { token: a.token, body: { dealId: deal.id } })).json;
  await call(quoteStatus.POST, { token: a.token, params: { id: q.id }, body: { status: 'SENT' } });
  await call(quoteStatus.POST, { token: a.token, params: { id: q.id }, body: { status: 'ACCEPTED' } });
  return (await call(orders.POST, { token: a.token, body: { quoteId: q.id } })).json as { id: string };
}

describe('product bundles R2', () => {
  it('仓库与发货后修改组成 / warehouses and later composition changes', async () => {
    const kit = await newProduct('KIT', '100');
    const gk = await newProduct('GK', '10');
    const op = await newProduct('OP', '10');
    await put(kit.id, [{ productId: gk.id, quantity: 2 }]);
    // 先入默认仓库（自动建立），再建广州仓并入库 / stock the default warehouse first (created automatically), then add Guangzhou
    await adjust(gk.id, '10');
    const gz = (await call(warehouses.POST, { token: a.token, body: { code: 'gz', name: '广州仓' } })).json;
    await adjust(gk.id, '10', gz.id);
    const order = await orderOf(kit.id, '2');
    expect((await call(orderStatus.POST, { token: a.token, params: { id: order.id }, body: { status: 'SHIPPED', warehouseId: gz.id } })).status).toBe(200);
    const fromGz = await prisma.productStock.findFirstOrThrow({ where: { productId: gk.id, warehouseId: gz.id } });
    expect(fromGz.quantity.toString()).toBe('6');
    expect(await stockOf(gk.id)).toBe('16');
    // 发货后改为由油管组成，取消时仍退回原发货的垫片 / change the composition; cancelling still returns the shipped gaskets
    await put(kit.id, [{ productId: op.id, quantity: 1 }]);
    await call(orderStatus.POST, { token: a.token, params: { id: order.id }, body: { status: 'CANCELLED' } });
    expect([await stockOf(gk.id), await stockOf(op.id)]).toEqual(['20', '0']);
    expect((await prisma.productStock.findFirstOrThrow({ where: { productId: gk.id, warehouseId: gz.id } })).quantity.toString()).toBe('10');
  });

  it('并发与数据库兜底 / concurrency and database guards', async () => {
    for (let round = 0; round < 5; round++) {
      const x = await newProduct(`X${round}`, '1');
      const y = await newProduct(`Y${round}`, '1');
      const [r1, r2] = await Promise.all([put(x.id, [{ productId: y.id, quantity: 1 }]), put(y.id, [{ productId: x.id, quantity: 1 }])]);
      expect([r1.status, r2.status].sort()).toEqual([200, 400]);
    }
    const p = await newProduct('P', '1');
    const q = await newProduct('Q', '1');
    const r = await newProduct('R', '1');
    const base = { organizationId: a.org.id };
    await expect(prisma.productBundleItem.create({ data: { ...base, bundleId: p.id, componentId: p.id, quantity: '1' } })).rejects.toThrow();
    await expect(prisma.productBundleItem.create({ data: { ...base, bundleId: p.id, componentId: q.id, quantity: '0' } })).rejects.toThrow();
    await prisma.productBundleItem.create({ data: { ...base, bundleId: p.id, componentId: q.id, quantity: '1' } });
    await expect(prisma.productBundleItem.create({ data: { ...base, bundleId: r.id, componentId: p.id, quantity: '1' } })).rejects.toThrow(/bundle cannot be a component/);
    await expect(prisma.productBundleItem.create({ data: { ...base, bundleId: q.id, componentId: r.id, quantity: '1' } })).rejects.toThrow(/component cannot be a bundle/);
    // 组件不能直接删除（RESTRICT）/ components cannot be deleted directly (RESTRICT)
    await expect(prisma.product.delete({ where: { id: q.id } })).rejects.toThrow();
  });

  it('演示数据 / demo data', async () => {
    await seedDemo();
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const kit = await prisma.product.findFirstOrThrow({ where: { organizationId: org.id, sku: 'DT-KIT-SVC' } });
    expect(kit.name.startsWith('【演示】')).toBe(true);
    const items = await prisma.productBundleItem.findMany({ where: { bundleId: kit.id }, include: { component: { select: { sku: true, stockQuantity: true } } }, orderBy: { position: 'asc' } });
    expect(items.map((i) => [i.component.sku, i.quantity.toString()])).toEqual([['DT-GK-01', '2'], ['DT-OP-01', '2'], ['DT-CW-01', '1']]);
    // 可组装数量 = 各组件库存 ÷ 数量的最小值 / buildable = min(stock ÷ quantity)
    const expected = Math.min(...items.map((i) => Math.max(0, Math.floor(Number(i.component.stockQuantity) / Number(i.quantity)))));
    const admin = await prisma.user.findUniqueOrThrow({ where: { email: 'admin@demo.yonlink.test' } });
    const { contextForUser } = await import('@/server/auth');
    const { getBundle } = await import('@/server/modules/product-bundles');
    const ctx = (await contextForUser(org.id, admin.id))!;
    expect((await getBundle(ctx, kit.id)).buildable).toBe(String(expected));
    await seedDemo({ reset: true });
    expect(await prisma.productBundleItem.count({ where: { organizationId: org.id } })).toBe(3);
  });
});
