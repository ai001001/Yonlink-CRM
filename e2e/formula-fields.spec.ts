/**
 * 公式字段 端到端（第一轮界面功能，第三轮回归）：管理员在“自定义字段”中看到演示公式字段；新建商机公式字段时先输入错误的
 * 公式，表达式下方显示语法错误，改正后保存；商机详情显示演示公式与新公式的计算结果；编辑表单中没有公式字段。结束时删除
 * 新建的字段。
 * Formula fields end to end: the admin sees the demo formula fields, creating a deal formula first shows the syntax
 * error under the expression and then saves; the deal detail shows the computed values and the edit form has no
 * formula inputs. The new field is deleted at the end.
 */
import { expect, test, type Page } from '@playwright/test';
import { nav, pickOption as pick } from './helpers';

const SAVE = /保\s*存/;

/** 演示账号登录 / demo sign-in */
async function demoSignIn(page: Page, name: string) {
  await page.goto('/login');
  await page.getByTestId('demo-accounts').getByRole('button', { name: `登录 ${name}` }).click();
  await expect(page.getByTestId('user-menu')).toContainText(name);
}


test('管理员：新建商机公式字段并在详情中查看结果 / admin: create a deal formula and see it in the detail', async ({ page }) => {
  test.setTimeout(150_000);
  await demoSignIn(page, '林管理');
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const headers = { Authorization: `Bearer ${token}` };
  await nav(page, '自定义字段');
  await page.locator('.ant-segmented').getByText('商机', { exact: true }).click();
  const demoRow = page.getByRole('row', { name: /【演示】税额（13%）/ });
  await expect(demoRow).toContainText('公式（数字）');
  // 表达式中的字段键显示为名称 / field keys show as labels
  await expect(demoRow.getByTestId('formula-expression')).toHaveText('ROUND({商机金额} * 0.13, 2)');

  await page.getByTestId('custom-field-new').click();
  const dialog = page.getByRole('dialog', { name: '新建字段' });
  await dialog.getByLabel('字段名称').fill('E2E 双倍金额');
  await pick(page, dialog, '类型', '公式');
  await expect(dialog.getByLabel('必填')).toHaveCount(0);
  await expect(dialog).toContainText('可用函数：');
  // 先输入错误的公式 / an invalid formula first
  const expr = dialog.getByLabel('公式', { exact: true });
  await expr.fill('{amount} *');
  await dialog.getByRole('button', { name: SAVE }).click();
  await expect(dialog).toContainText('第 11 个字符附近有语法错误');
  // 改正：用“插入字段”加入金额 / fix it, inserting the amount with "Insert field"
  await expr.fill('');
  // 插入后下拉框自动清空，按表达式的值确认 / the picker clears after inserting, so confirm by the expression's value
  await expect(async () => {
    if ((await expr.inputValue()) !== '{amount}') {
      await expr.fill('');
      await dialog.getByLabel('插入字段', { exact: true }).click({ timeout: 2000 });
      await page.locator('.ant-select-dropdown:visible').getByTitle('商机金额', { exact: true }).click({ timeout: 2000 });
    }
    await expect(expr).toHaveValue('{amount}', { timeout: 1000 });
  }).toPass({ timeout: 15000 });
  await expr.fill('{amount} * 2');
  await dialog.getByRole('button', { name: SAVE }).click();
  await expect(dialog).toBeHidden();
  const row = page.getByRole('row', { name: /E2E 双倍金额/ });
  await expect(row.getByTestId('formula-expression')).toHaveText('{商机金额} * 2');

  // 商机详情显示计算结果 / the deal detail shows computed values
  const deals = await (await page.request.get('/api/deals?pageSize=1', { headers })).json();
  const deal = deals.items[0] as { id: string; amount: string };
  const twice = (Number(deal.amount) * 2).toFixed(2);
  const tax = (Math.round(Number(deal.amount) * 13) / 100).toFixed(2);
  await page.goto(`/deals?id=${deal.id}`);
  const values = page.getByTestId('custom-field-values');
  await expect(values).toContainText('E2E 双倍金额');
  await expect(values.locator('.ant-descriptions-item-label', { hasText: 'E2E 双倍金额' }).locator('xpath=following-sibling::*[1]')).toHaveText(twice);
  await expect(values.locator('.ant-descriptions-item-label', { hasText: '【演示】税额（13%）' }).locator('xpath=following-sibling::*[1]')).toHaveText(tax);

  // 编辑表单中没有公式字段 / the edit form has no formula inputs
  await page.locator('.ant-drawer:visible').getByRole('button', { name: /^编\s*辑$/ }).click();
  const form = page.getByRole('dialog', { name: '编辑商机' });
  await expect(form.getByTestId('custom-field-items')).toContainText('【演示】交付方式');
  await expect(form.getByTestId('custom-field-items')).not.toContainText('E2E 双倍金额');
  await form.getByRole('button', { name: /取\s*消/ }).click();

  // 整页详情：公式只读显示 / full page: formulas shown read-only
  await page.goto(`/deals/view?id=${deal.id}`);
  const full = page.getByTestId('record-page');
  await expect(full).toContainText('E2E 双倍金额');
  await expect(full).toContainText(twice);

  // 清理：删除新建的字段 / clean up the new field
  const list = await (await page.request.get('/api/custom-fields?entity=DEAL', { headers })).json();
  const mine = (list.items as { id: string; label: string }[]).find((f) => f.label === 'E2E 双倍金额')!;
  expect((await page.request.delete(`/api/custom-fields/${mine.id}`, { headers })).ok()).toBe(true);
});
