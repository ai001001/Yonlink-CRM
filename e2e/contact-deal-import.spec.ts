/**
 * 联系人与商机导入 端到端（第一轮界面功能，第三轮回归）：联系人页导入 CSV（一行挂到已有客户，一行客户不存在），预检列出错误后
 * 导入；商机页按阶段名称导入；在“导入记录”中撤销商机（放入回收站）与联系人（直接删除）。只在 E2E 测试组织中操作。
 * Contact & deal import end to end on the E2E organization: import contacts (one row on an existing account, one on a
 * missing account) with the dry-run error listed, import deals by stage label, then undo both from the import history.
 */
import { expect, test, type Page } from '@playwright/test';
import { nav, searchList, signIn } from './helpers';

/** 用当前登录令牌调用 API / call the API with the current session */
async function apiPost(page: Page, path: string, data: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.post(path, { headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok()).toBe(true);
  return res.json();
}

/** 在导入对话框中选择 CSV 文件 / choose a CSV file in the import dialog */
async function chooseCsv(page: Page, title: string, name: string, csv: string) {
  const dialog = page.getByRole('dialog', { name: title });
  // 按结果确认：页面刚加载时点击可能落空，直到对话框出现 / confirm by result: an early click may be lost, retry until the dialog shows
  await expect(async () => {
    if (!(await dialog.isVisible())) await page.getByRole('button', { name: /^(upload )?导\s*入$/ }).click();
    await expect(dialog).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  await dialog.locator('input[type=file]').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from('﻿' + csv, 'utf8') });
  await expect(dialog.getByTestId('import-file')).toHaveText(name);
  await expect(dialog.getByTestId('import-mapping')).toBeVisible();
  return dialog;
}

test('联系人与商机导入、撤销 / contact and deal import, undo', async ({ page }) => {
  test.setTimeout(150_000);
  const tag = Date.now().toString(36);
  const account = `E2E 批量客户 ${tag}`;
  await signIn(page);
  await apiPost(page, '/api/accounts', { name: account });

  // 联系人：预检列出找不到的客户；不提供“更新已有记录” / contacts: the dry run lists the missing account; no "update existing"
  await nav(page, '联系人');
  const contactFile = `联系人-${tag}.csv`;
  let dialog = await chooseCsv(page, '导入联系人', contactFile, `姓名,所属客户,职位,邮箱\nE2E 批量联系人 ${tag},${account},采购经理,imp-${tag}@example.com\nE2E 无客户联系人,不存在的客户 ${tag},,`);
  await expect(dialog).toContainText('“所属客户”填写已有客户的名称');
  await expect(dialog.getByRole('radio', { name: '更新已有记录' })).toHaveCount(0);
  await dialog.getByRole('button', { name: /预\s*检/ }).click();
  const report = dialog.getByTestId('import-report');
  await expect(report).toContainText('共 2 行：可导入 1 条，重复 0 条，错误 1 条');
  await expect(report.getByRole('row', { name: /所属客户/ })).toContainText('找不到该名称的客户（或无权查看）');
  await dialog.getByRole('button', { name: '确认导入 1 条' }).click();
  await expect(page.getByText('已导入 1 条').first()).toBeVisible();
  await searchList(page, '搜索姓名、职位、电话、邮箱、客户名称', `E2E 批量联系人 ${tag}`);
  await expect(page.getByRole('row', { name: new RegExp(`E2E 批量联系人 ${tag}`) })).toContainText(account);

  // 商机：按阶段名称与默认管道导入 / deals: by stage label in the default pipeline
  await nav(page, '商机');
  const dealFile = `商机-${tag}.csv`;
  dialog = await chooseCsv(page, '导入商机', dealFile, `商机名称,关联客户,商机金额,销售阶段\nE2E 批量商机 ${tag},${account},"8,800",商务谈判`);
  await dialog.getByRole('button', { name: /预\s*检/ }).click();
  await expect(dialog.getByTestId('import-report')).toContainText('共 1 行：可导入 1 条，重复 0 条，错误 0 条');
  await dialog.getByRole('button', { name: '确认导入 1 条' }).click();
  await expect(page.getByText('已导入 1 条').first()).toBeVisible();
  await searchList(page, '搜索商机名称、客户名称', `E2E 批量商机 ${tag}`);
  await expect(page.getByRole('row', { name: new RegExp(`E2E 批量商机 ${tag}`) })).toContainText('商务谈判');

  // 导入记录：撤销商机（回收站）与联系人（直接删除）/ history: undo the deals (recycle bin) and the contacts (deleted)
  await nav(page, '导入记录');
  const dealRow = page.getByRole('row', { name: new RegExp(dealFile) });
  await expect(dealRow).toContainText('商机');
  await dealRow.getByTestId('import-undo').click();
  await page.locator('.ant-popconfirm:visible').getByRole('button', { name: /确\s*定|OK/ }).click();
  await expect(page.getByText('已撤销，1 条记录放入回收站')).toBeVisible();
  await expect(dealRow).toContainText('已于');
  const contactRow = page.getByRole('row', { name: new RegExp(contactFile) });
  await expect(contactRow).toContainText('联系人');
  await contactRow.getByTestId('import-undo').click();
  const confirm = page.locator('.ant-popconfirm:visible');
  await expect(confirm).toContainText('联系人没有回收站，无法恢复');
  await confirm.getByRole('button', { name: /确\s*定|OK/ }).click();
  await expect(page.getByText('已撤销，删除 1 个联系人')).toBeVisible();
  await expect(contactRow).toContainText('已于');

  await nav(page, '联系人');
  await searchList(page, '搜索姓名、职位、电话、邮箱、客户名称', `E2E 批量联系人 ${tag}`);
  await expect(page.getByRole('row', { name: new RegExp(`E2E 批量联系人 ${tag}`) })).toHaveCount(0);
});
