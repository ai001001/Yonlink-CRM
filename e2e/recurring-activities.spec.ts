/**
 * 重复跟进 端到端（第一轮界面功能，第三轮回归）：在跟进页新建“每 2 周、再重复 2 次”的任务，列表显示重复标签；
 * 标记完成后自动出现下一次（截止日期推后 2 周、标签显示还剩 1 次）；详情显示重复设置；编辑改为不重复后标签消失。
 * 结束时删除用例产生的跟进。
 * Recurring activities end to end; deletes its activities afterwards.
 */
import { expect, test } from '@playwright/test';
import { nav, selectOption, signIn } from './helpers';

const SAVE = /保\s*存/;

test('新建重复任务，完成后出现下一次 / a recurring task creates its next occurrence', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  await nav(page, '跟进');
  await page.getByRole('button', { name: '新增跟进' }).click();
  const dialog = page.getByRole('dialog', { name: '新增跟进' });
  await selectOption(page, dialog, '类型', '任务');
  await dialog.getByLabel('主题').fill('E2E 双周例会');
  await dialog.getByLabel('截止/计划时间').fill('2031-03-03 09:00');
  await dialog.getByLabel('截止/计划时间').press('Enter');
  await selectOption(page, dialog, '重复', '每周');
  await dialog.getByLabel('间隔').fill('2');
  await selectOption(page, dialog, '结束', '再重复 N 次');
  await dialog.getByLabel('再重复次数').fill('2');
  await dialog.getByRole('button', { name: SAVE }).click();
  await expect(page.getByText('保存成功').first()).toBeVisible();
  const first = page.getByRole('row', { name: /E2E 双周例会.*2031-03-03 09:00/ });
  await expect(first.getByTestId('recur-tag')).toHaveText('每 2 周，还剩 2 次');

  try {
    // 标记完成：出现下一次（3 月 17 日），还剩 1 次 / completing shows the next (17 March), 1 left
    await page.getByRole('checkbox', { name: '标记完成 E2E 双周例会' }).click();
    const next = page.getByRole('row', { name: /E2E 双周例会.*2031-03-17 09:00/ });
    await expect(next).toBeVisible();
    await expect(next.getByTestId('recur-tag')).toHaveText('每 2 周，还剩 1 次');

    // 详情显示重复设置；编辑改为不重复 / the detail shows the recurrence; switch it off
    await next.getByRole('button', { name: 'E2E 双周例会' }).click();
    const drawer = page.getByRole('dialog', { name: 'E2E 双周例会' });
    await expect(drawer).toContainText('每 2 周，还剩 1 次');
    await drawer.getByRole('button', { name: /编\s*辑/ }).click();
    const edit = page.getByRole('dialog', { name: '编辑跟进' });
    // “重复”也是“再重复次数”的一部分，按完整名称选择下拉框 / "重复" is part of "再重复次数", so match the combobox by its exact name
    await expect(async () => {
      await edit.getByRole('combobox', { name: '重复', exact: true }).click({ timeout: 2000 });
      await page.locator('.ant-select-dropdown:visible').getByTitle('不重复', { exact: true }).click({ timeout: 2000 });
      await expect(edit.getByLabel('再重复次数')).toHaveCount(0, { timeout: 1000 });
    }).toPass({ timeout: 15000 });
    await edit.getByRole('button', { name: SAVE }).click();
    await expect(page.getByText('保存成功').first()).toBeVisible();
    await expect(page.getByRole('row', { name: /E2E 双周例会.*2031-03-17 09:00/ }).getByTestId('recur-tag')).toHaveCount(0);
  } finally {
    // 清理 / clean up
    const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
    const res = await page.request.fetch('/api/activities?q=E2E%20双周例会&pageSize=50', { headers: { Authorization: `Bearer ${token}` } });
    for (const x of (await res.json()).items as { id: string }[]) await page.request.fetch(`/api/activities/${x.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
  }
});
