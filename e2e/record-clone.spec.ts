/**
 * 复制记录 端到端（第一轮界面功能，第三轮回归）：线索详情点“复制”，表单标题为“复制线索”、名称带“（副本）”、公司已预填，
 * 保存后出现新线索；商机详情点“复制”，勾选“同时复制产品明细”保存后，新商机有同样的明细、金额为合计。只在 E2E 测试组织中操作。
 * Record clone end to end: clone a lead (title, suffix, prefilled company) and a deal with its line items.
 */
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const SAVE = /保\s*存/;

/** 用当前会话调用接口 / call the API with the current session */
async function api(page: Page, method: 'GET' | 'POST', path: string, data?: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok()).toBe(true);
  return res.json();
}

test('复制线索与带产品明细的商机 / clone a lead and a deal with line items', async ({ page }) => {
  test.setTimeout(150_000);
  await signIn(page);
  const tag = Date.now().toString(36);

  // 线索 / lead
  const lead = await api(page, 'POST', '/api/leads', { name: `E2E 复制线索 ${tag}`, company: `E2E 复制公司 ${tag}` });
  await page.goto(`/leads?id=${lead.id}`);
  await page.locator('.ant-drawer:visible').getByTestId('record-clone').click();
  let form = page.getByRole('dialog', { name: '复制线索', exact: true });
  await expect(form.getByLabel('姓名')).toHaveValue(`E2E 复制线索 ${tag}（副本）`);
  await expect(form.getByLabel('公司')).toHaveValue(`E2E 复制公司 ${tag}`);
  await form.getByRole('button', { name: SAVE }).click();
  await expect(form).toBeHidden();
  const found = await api(page, 'GET', `/api/leads?q=${encodeURIComponent(`E2E 复制线索 ${tag}`)}`);
  expect((found.items as { name: string }[]).map((l) => l.name).sort()).toEqual([`E2E 复制线索 ${tag}`, `E2E 复制线索 ${tag}（副本）`]);

  // 商机：复制产品明细 / deal: copy line items
  const acc = await api(page, 'POST', '/api/accounts', { name: `E2E 复制客户 ${tag}` });
  const product = await api(page, 'POST', '/api/products', { sku: `E2E-CL-${tag}`, name: `E2E 复制产品 ${tag}`, unitPrice: '120' });
  const deal = await api(page, 'POST', '/api/deals', { name: `E2E 复制商机 ${tag}`, accountId: acc.id });
  await api(page, 'POST', `/api/deals/${deal.id}/items`, { productId: product.id, quantity: '3' });
  await page.goto(`/deals?id=${deal.id}`);
  await page.locator('.ant-drawer:visible').getByTestId('record-clone').click();
  form = page.getByRole('dialog', { name: '复制商机', exact: true });
  await expect(form.getByLabel('商机名称')).toHaveValue(`E2E 复制商机 ${tag}（副本）`);
  // 复选框按名称定位（测试标识在内部的 input 上）/ the checkbox by its label (the test id sits on the inner input)
  await expect(form.getByRole('checkbox', { name: /同时复制产品明细（1 条/ })).toBeChecked();
  await form.getByRole('button', { name: SAVE }).click();
  await expect(form).toBeHidden();
  const copies = (await api(page, 'GET', `/api/deals?q=${encodeURIComponent(`E2E 复制商机 ${tag}（副本）`)}`)).items as { id: string; amount: string }[];
  expect(copies).toHaveLength(1);
  expect(copies[0]!.amount).toBe('360');
  const items = await api(page, 'GET', `/api/deals/${copies[0]!.id}/items`);
  expect((items.items as { productName: string; quantity: string }[]).map((i) => [i.productName, i.quantity])).toEqual([[`E2E 复制产品 ${tag}`, '3']]);
});
