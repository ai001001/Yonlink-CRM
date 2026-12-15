/**
 * 打印模板 端到端（第一轮界面功能，第三轮回归）：在“打印模板”页新建报价单默认模板（标题、抬头、页脚、签字栏），打开报价单
 * 打印页看到模板内容；切换为内置样式后恢复默认标题。结束时删除模板，避免影响其他用例。只在 E2E 测试组织中操作。
 * Print templates end to end: create a default quote template (title, header, footer, signatures) on the settings
 * page, see it on the quote print page, switch back to the built-in look. The template is deleted at the end so other
 * specs are unaffected. Only in the E2E organization.
 */
import { expect, test, type Page } from '@playwright/test';
import { nav, signIn } from './helpers';

/** 用当前会话调用接口 / call the API with the current session */
async function api(page: Page, method: string, path: string, data?: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok()).toBe(true);
  return res.status() === 204 ? null : res.json();
}

test('新建打印模板并用于报价单打印 / create a print template and print a quote with it', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const tag = Date.now().toString(36);
  const acc = await api(page, 'POST', '/api/accounts', { name: `E2E 打印客户 ${tag}` });
  const deal = await api(page, 'POST', '/api/deals', { name: `E2E 打印商机 ${tag}`, accountId: acc.id });
  const product = await api(page, 'POST', '/api/products', { sku: `E2E-PT-${tag}`, name: `E2E 打印产品 ${tag}`, unit: '台', unitPrice: '100' });
  await api(page, 'POST', `/api/deals/${deal.id}/items`, { productId: product.id, quantity: '2' });
  const quote = await api(page, 'POST', '/api/quotes', { dealId: deal.id });

  try {
    await nav(page, '打印模板');
    await page.getByTestId('print-template-new').click();
    const dialog = page.getByRole('dialog', { name: '新建打印模板' });
    await dialog.getByLabel('模板名称').fill(`E2E 模板 ${tag}`);
    await dialog.getByLabel('文档标题').fill('E2E 报价确认书');
    await dialog.getByLabel('抬头').fill(`E2E 地址 ${tag}`);
    await dialog.getByLabel('页脚条款').fill(`E2E 条款 ${tag}`);
    await dialog.getByLabel('显示签字栏').click();
    await dialog.getByLabel('默认').click();
    // 预览随输入更新 / the preview follows the input
    await expect(dialog.getByTestId('print-template-preview')).toContainText('E2E 报价确认书');
    await expect(dialog.getByTestId('print-template-preview')).toContainText(`E2E 条款 ${tag}`);
    await dialog.getByRole('button', { name: /保\s*存/ }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('row', { name: new RegExp(`E2E 模板 ${tag}`) })).toContainText('默认');

    // 打印页 / the print page
    await page.goto(`/print/quote?id=${quote.id}`);
    await expect(page.getByTestId('print-title')).toHaveText('E2E 报价确认书');
    await expect(page.getByTestId('print-header-text')).toHaveText(`E2E 地址 ${tag}`);
    await expect(page.getByTestId('print-footer')).toContainText(`E2E 条款 ${tag}`);
    await expect(page.getByTestId('print-signature')).toContainText('买方签字');
    // 切换为内置样式 / switch to the built-in look
    await page.getByLabel('打印模板').click();
    await page.locator('.ant-select-dropdown:visible').getByTitle('内置样式', { exact: true }).click();
    await expect(page.getByTestId('print-title')).toHaveText('报价单');
    await expect(page.getByTestId('print-footer')).toHaveCount(0);
  } finally {
    // 删除本用例的模板 / remove this spec's templates
    const rows = (await api(page, 'GET', '/api/print-templates?docType=QUOTE')) as { id: string; name: string }[];
    for (const r of rows.filter((x) => x.name.startsWith('E2E 模板'))) await api(page, 'DELETE', `/api/print-templates/${r.id}`);
  }
});
