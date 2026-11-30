/**
 * 导入向导 端到端（第一轮界面功能，第三轮回归）：线索页上传表头不标准的 Excel 文件，向导显示字段对应与样例；
 * 把两列分别对应到“姓名”“邮箱”后预检并导入；在“导入记录”中看到该批次并撤销，记录进入回收站。只在 E2E 测试组织中操作。
 * Import wizard end to end on the E2E organization: upload an Excel file with non-standard headers, map two columns,
 * check and import; the batch shows in the import history and is undone.
 */
import { expect, test } from '@playwright/test';
import { toXlsx } from '../src/server/xlsx';
import { nav, searchList, selectOption, signIn } from './helpers';

test('Excel 导入：手工对应字段、导入、撤销 / Excel import: map fields, import, undo', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await nav(page, '线索');
  await page.getByRole('button', { name: /导\s*入/ }).click();
  const dialog = page.getByRole('dialog', { name: '导入线索' });
  const book = toXlsx([{ name: '名单', rows: [['联系人称呼', '电邮地址', '其他'], ['E2E 向导线索甲', 'wizard.a@example.com', 'x'], ['E2E 向导线索乙', 'wizard.b@example.com', 'y']] }]);
  await dialog.locator('input[type=file]').setInputFiles({ name: '名单.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: book });
  await expect(dialog.getByTestId('import-file')).toHaveText('名单.xlsx');
  // 对应字段：表头不认识，必填的姓名还没有对应，预检不可用 / mapping: unknown headers, the required name is unmapped, no check yet
  const mapping = dialog.getByTestId('import-mapping');
  await expect(mapping).toContainText('共 2 行数据');
  await expect(mapping).toContainText('E2E 向导线索甲');
  await expect(mapping).toContainText('以下必填字段还没有对应的列：姓名');
  await expect(dialog.getByRole('button', { name: /预\s*检/ })).toBeDisabled();
  await selectOption(page, mapping, '“联系人称呼”导入到', '姓名 *');
  await selectOption(page, mapping, '“电邮地址”导入到', '邮箱');
  await dialog.getByRole('button', { name: /预\s*检/ }).click();
  await expect(dialog.getByTestId('import-report')).toContainText('共 2 行：可导入 2 条，重复 0 条，错误 0 条');
  await dialog.getByRole('button', { name: '确认导入 2 条' }).click();
  await expect(page.getByText('已导入 2 条').first()).toBeVisible();
  await searchList(page, '搜索姓名、公司、邮箱、电话', 'E2E 向导线索');
  await expect(page.getByRole('row', { name: /E2E 向导线索/ })).toHaveCount(2);

  // 导入记录：撤销 / import history: undo
  await nav(page, '导入记录');
  const row = page.getByRole('row', { name: /名单\.xlsx/ });
  await expect(row).toContainText('线索');
  await row.getByTestId('import-undo').click();
  await page.locator('.ant-popconfirm:visible').getByRole('button', { name: /确\s*定|OK/ }).click();
  await expect(page.getByText('已撤销，2 条记录放入回收站')).toBeVisible();
  await expect(row).toContainText('已于');
  await nav(page, '线索');
  await searchList(page, '搜索姓名、公司、邮箱、电话', 'E2E 向导线索');
  await expect(page.getByRole('row', { name: /E2E 向导线索/ })).toHaveCount(0);
});
