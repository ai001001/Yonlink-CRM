/**
 * 产品组合包 端到端（第一轮界面功能，第三轮回归）：管理员在产品列表打开组合包对话框，添加两个组件与数量并保存；看到
 * 可组装数量、按组件合计的参考价与“组合包”标记。只在 E2E 测试组织中操作，产品使用本次唯一的 SKU。
 * Product bundles end to end: an admin opens the bundle dialog on the product list, adds two components with
 * quantities and saves; sees the buildable count, the reference price and the "Bundle" tag. E2E organization only,
 * with SKUs unique to the run.
 */
import { expect, test, type Page } from '@playwright/test';
import { nav, pickRecord, signIn } from './helpers';

async function api(page: Page, path: string, data: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.post(path, { headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok(), path).toBe(true);
  return res.json();
}

test('设置组合包组件 / set bundle components', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const tag = Date.now().toString(36).toUpperCase();
  await api(page, '/api/products', { sku: `E2E-KIT-${tag}`, name: `E2E 套装 ${tag}`, unit: '套', unitPrice: '100' });
  const gk = await api(page, '/api/products', { sku: `E2E-GK-${tag}`, name: `E2E 垫片 ${tag}`, unit: '件', unitPrice: '10' });
  const op = await api(page, '/api/products', { sku: `E2E-OP-${tag}`, name: `E2E 油管 ${tag}`, unit: '件', unitPrice: '15' });
  await api(page, `/api/products/${gk.id}/stock`, { mode: 'add', quantity: '9', note: 'E2E 期初' });
  await api(page, `/api/products/${op.id}/stock`, { mode: 'add', quantity: '5', note: 'E2E 期初' });

  await nav(page, '产品');
  const search = page.getByPlaceholder('搜索 SKU、名称、分类', { exact: true });
  await search.fill(`E2E-KIT-${tag}`);
  await search.press('Enter');
  const row = page.getByRole('row', { name: new RegExp(`E2E 套装 ${tag}`) });
  await row.getByTestId('product-bundle-open').click();
  const dialog = page.getByRole('dialog', { name: `组合包 · E2E 套装 ${tag}` });
  await expect(dialog).toContainText('这个产品还不是组合包');
  await dialog.getByTestId('bundle-edit').click();
  await dialog.getByTestId('bundle-add').click();
  await pickRecord(page, dialog, '组件 1', `E2E-GK-${tag}`, `E2E-GK-${tag} · E2E 垫片 ${tag}`);
  await dialog.getByLabel('数量 1').fill('2');
  await dialog.getByTestId('bundle-add').click();
  await pickRecord(page, dialog, '组件 2', `E2E-OP-${tag}`, `E2E-OP-${tag} · E2E 油管 ${tag}`);
  await dialog.getByTestId('bundle-save').click();
  // 垫片 9 ÷ 2 = 4，油管 5 ÷ 1 = 5 → 4；参考价 10×2 + 15 = 35 / buildable 4; reference 35
  await expect(dialog.getByTestId('bundle-buildable')).toHaveText('4');
  await expect(dialog.getByTestId('bundle-reference')).toContainText('35.00');
  await page.keyboard.press('Escape');
  await expect(row).toContainText('组合包');
});
