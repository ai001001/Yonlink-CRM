/**
 * 列表列设置 端到端（第一轮界面功能，第三轮回归）：线索列表打开“列设置”，取消勾选“公司”并保存，表头不再显示“公司”，
 * 刷新后保持；恢复默认后重新显示。只在 E2E 测试组织中操作。
 * List columns end to end: hide "Company" in the lead list's column settings, save, see it gone (kept after reload),
 * then reset to show it again. Only in the E2E organization.
 */
import { expect, test } from '@playwright/test';
import { nav, signIn } from './helpers';

test('线索列表列设置 / lead list columns', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await nav(page, '线索');
  const header = page.getByRole('columnheader', { name: '公司', exact: true });
  await expect(header).toBeVisible();
  await page.getByTestId('column-settings').click();
  const dialog = page.getByRole('dialog', { name: '列设置' });
  await dialog.getByRole('checkbox', { name: '公司', exact: true }).uncheck();
  await dialog.getByTestId('column-settings-save').click();
  await expect(dialog).toBeHidden();
  await expect(header).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('columnheader', { name: '负责人', exact: true })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: '公司', exact: true })).toHaveCount(0);
  // 恢复默认 / reset
  await page.getByTestId('column-settings').click();
  await page.getByRole('dialog', { name: '列设置' }).getByRole('button', { name: '恢复默认' }).click();
  await expect(page.getByRole('columnheader', { name: '公司', exact: true })).toBeVisible();
});
