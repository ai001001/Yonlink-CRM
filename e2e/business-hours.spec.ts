/**
 * 工作时间与节假日 端到端（第一轮界面功能，第三轮回归）：管理员在“工作时间”中开启周六 09:00–12:00 并保存，刷新后保持；
 * 添加一个节假日，列表显示后删除。只在 E2E 测试组织中操作。
 * Business hours end to end: the admin opens Saturday 09:00–12:00 and saves (kept after reload); adds a holiday, sees
 * it listed and deletes it. Only in the E2E organization.
 */
import { expect, test } from '@playwright/test';
import { nav, signIn } from './helpers';

const SAVE = /保\s*存/;

test('工作时间与节假日 / business hours and holidays', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await nav(page, '工作时间');
  const week = page.getByTestId('business-week');
  const saturday = week.getByRole('switch', { name: '上班 周六' });
  await expect(week.getByRole('switch', { name: '上班 周一' })).toBeChecked();
  if (!(await saturday.isChecked())) await saturday.click();
  await week.getByLabel('下班时间 周六').fill('12:00');
  await page.getByTestId('business-hours-save').click();
  await expect(page.getByText('保存成功').first()).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('business-week').getByLabel('下班时间 周六')).toHaveValue('12:00');

  // 节假日：添加后删除 / holiday: add, then delete
  const year = new Date().getFullYear();
  const name = `E2E 假日 ${Date.now().toString(36)}`;
  await page.getByTestId('holiday-new').click();
  const dialog = page.getByRole('dialog', { name: '添加节假日' });
  await dialog.getByLabel('日期').fill(`${year}-12-26`);
  await dialog.getByLabel('日期').press('Enter');
  await dialog.getByLabel('名称').fill(name);
  await dialog.getByRole('button', { name: SAVE }).click();
  await expect(dialog).toBeHidden();
  const row = page.getByTestId('holiday-table').getByRole('row', { name: new RegExp(name) });
  await expect(row).toContainText(`${year}-12-26`);
  await expect(row).toContainText('休息');
  await row.getByRole('button', { name: /删\s*除/ }).click();
  await page.locator('.ant-popconfirm:visible').getByRole('button', { name: /确\s*定|OK/ }).click();
  await expect(row).toHaveCount(0);
});
