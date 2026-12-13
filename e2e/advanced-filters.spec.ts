/**
 * 高级筛选 端到端（第一轮界面功能，第三轮回归）：线索页打开“高级筛选”，添加“公司 包含 …”，应用后列表只剩匹配的线索、
 * 按钮显示条件数；清除条件后恢复。只在 E2E 测试组织中操作。
 * Advanced filters end to end: on the lead list add "Company contains …", apply, see only matching leads and the
 * condition count; clearing restores the list. Only in the E2E organization.
 */
import { expect, test, type Page } from '@playwright/test';
import { nav, pickOption, signIn } from './helpers';

/** 用当前会话调用接口 / call the API with the current session */
async function api(page: Page, path: string, data: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok()).toBe(true);
  return res.json();
}

test('线索高级筛选 / advanced filter on leads', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const tag = Date.now().toString(36);
  await api(page, '/api/leads', { name: `E2E 高筛甲 ${tag}`, company: `高筛公司 ${tag}` });
  await api(page, '/api/leads', { name: `E2E 高筛乙 ${tag}`, company: `其他公司 ${tag}` });
  await nav(page, '线索');
  await page.getByTestId('adv-filter-open').click();
  const dialog = page.getByRole('dialog', { name: '高级筛选' });
  await dialog.getByTestId('adv-filter-add').click();
  await pickOption(page, dialog, '字段 1', '公司');
  await pickOption(page, dialog, '比较 1', '包含');
  await dialog.getByLabel('值 1', { exact: true }).fill(`高筛公司 ${tag}`);
  await dialog.getByTestId('adv-filter-apply').click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('row', { name: new RegExp(`E2E 高筛甲 ${tag}`) })).toBeVisible();
  await expect(page.getByRole('row', { name: new RegExp(`E2E 高筛乙 ${tag}`) })).toHaveCount(0);
  await expect(page.locator('.ant-badge').filter({ has: page.getByTestId('adv-filter-open') })).toContainText('1');
  // 清除条件 / clear
  await page.getByTestId('adv-filter-open').click();
  await dialog.getByRole('button', { name: '清除条件' }).click();
  await expect(page.getByRole('row', { name: new RegExp(`E2E 高筛乙 ${tag}`) })).toBeVisible();
});
