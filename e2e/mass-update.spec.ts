/**
 * 批量修改任意字段 端到端（第一轮界面功能，第三轮回归）：线索页勾选两条线索 → “修改字段” → 选“公司”并填写新值 →
 * 下一步 → 确认，两行的公司都变为新值。只在 E2E 测试组织中操作。
 * Mass update end to end: select two leads, "Update field", pick Company, enter a value, next, confirm; both rows
 * show the new company. Only in the E2E organization.
 */
import { expect, test, type Page } from '@playwright/test';
import { nav, pickOption, signIn } from './helpers';

/** 用当前会话调用接口 / call the API with the current session */
async function api(page: Page, path: string, data: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.post(path, { headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok()).toBe(true);
  return res.json();
}

test('批量修改线索公司 / mass update lead company', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const tag = Date.now().toString(36);
  for (const n of ['甲', '乙']) await api(page, '/api/leads', { name: `E2E 批改${n} ${tag}`, company: '旧公司' });
  await nav(page, '线索');
  await page.getByPlaceholder('搜索姓名、公司、邮箱、电话').fill(`E2E 批改`);
  await page.getByPlaceholder('搜索姓名、公司、邮箱、电话').press('Enter');
  await expect(page.getByRole('row', { name: new RegExp(tag) })).toHaveCount(2);
  for (const n of ['甲', '乙']) await page.getByRole('row', { name: new RegExp(`E2E 批改${n} ${tag}`) }).locator('.ant-checkbox-input').check();
  await page.getByTestId('bulk-bar').getByTestId('bulk-mass-update').click();
  const dialog = page.getByRole('dialog', { name: '批量修改字段（已选 2 条）' });
  await pickOption(page, dialog, '字段', '公司');
  await dialog.getByLabel('新值').fill(`新公司 ${tag}`);
  await dialog.getByTestId('mass-update-ok').click();
  await expect(page.locator('.ant-modal-confirm-title')).toHaveText('确认把选中的 2 条记录的“公司”改为新值？');
  await page.getByRole('button', { name: /保\s*存/ }).click();
  await expect(page.getByText('已处理 2 条').first()).toBeVisible();
  for (const n of ['甲', '乙']) await expect(page.getByRole('row', { name: new RegExp(`E2E 批改${n} ${tag}`) })).toContainText(`新公司 ${tag}`);
});
