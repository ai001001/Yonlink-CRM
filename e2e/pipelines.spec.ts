/**
 * 销售管道 端到端（第一轮界面功能，第三轮回归）：管理员在“销售管道”页新建只含部分阶段的管道；新增商机时选该管道，阶段只列出
 * 管道中的阶段；列表按管道筛选只显示该商机；看板切换到该管道，只有它的阶段列。只在 E2E 测试组织中操作。
 * Sales pipelines end to end on the E2E organization: create a pipeline with some stages, create a deal in it (only
 * its stages are offered), filter the list and switch the board to it.
 */
import { expect, test } from '@playwright/test';
import { nav, pickRecord, selectOption, signIn } from './helpers';

const SAVE = /保\s*存/;

test('管理员新建管道，商机按管道选择阶段、筛选与看板 / pipelines: create, pick stages, filter and board', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const acc = await page.request.post('/api/accounts', { headers: { Authorization: `Bearer ${token}` }, data: { name: 'E2E 管道客户' } });
  expect(acc.ok()).toBe(true);

  // 新建管道：去掉“需求分析”“方案报价” / a pipeline without needs analysis and proposal
  await nav(page, '销售管道');
  await expect(page.getByRole('row', { name: /标准管道/ })).toContainText('默认');
  await page.getByTestId('pipeline-new').click();
  const dialog = page.getByRole('dialog', { name: '新建管道' });
  await dialog.getByLabel('管道名称').fill('E2E 续约管道');
  await dialog.getByRole('checkbox', { name: '需求分析' }).uncheck();
  await dialog.getByRole('checkbox', { name: '方案报价' }).uncheck();
  await expect(dialog.getByRole('checkbox', { name: '赢单' })).toBeDisabled();
  await dialog.getByRole('button', { name: SAVE }).click();
  await expect(dialog).toBeHidden();
  const row = page.getByRole('row', { name: /E2E 续约管道/ });
  await expect(row).toContainText('资格确认');
  await expect(row).toContainText('商务谈判');
  await expect(row).not.toContainText('方案报价');

  // 新增商机：选管道后阶段只列管道中的 / new deal: after picking the pipeline only its stages are offered
  await nav(page, '商机');
  await page.getByRole('button', { name: '新增商机' }).click();
  const form = page.getByRole('dialog', { name: '新增商机' });
  await form.getByLabel('商机名称').fill('E2E 管道商机');
  await pickRecord(page, form, '关联客户', '管道客户', 'E2E 管道客户');
  await selectOption(page, form, '管道', 'E2E 续约管道');
  await form.getByLabel('销售阶段').click();
  const options = page.locator('.ant-select-dropdown:visible');
  await expect(options.getByTitle('商务谈判', { exact: true })).toBeVisible();
  await expect(options.getByTitle('方案报价', { exact: true })).toHaveCount(0);
  // 用按结果重试的选择函数（负载高时展开动画期间的点击可能被忽略）/ select via the retrying helper (clicks during the opening animation can be ignored under load)
  await selectOption(page, form, '销售阶段', '商务谈判');
  await form.getByRole('button', { name: SAVE }).click();
  await expect(form).toBeHidden();

  // 列表按管道筛选 / filter the list by pipeline
  await selectOption(page, page.getByRole('main'), '管道', 'E2E 续约管道');
  const rows = page.locator('tr.ant-table-row');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('E2E 管道商机');
  await expect(rows.first()).toContainText('E2E 续约管道');
  await expect(rows.first()).toContainText('商务谈判');

  // 看板：该管道只有 4 列 / board: four columns for this pipeline
  await page.getByText('看板', { exact: true }).click();
  // 列的测试标识为 board-col-阶段（不含数量与合计）/ columns are board-col-<stage> (count and sum excluded)
  await expect(page.locator('[data-testid^="board-col-"]:not([data-testid="board-col-count"]):not([data-testid="board-col-sum"])')).toHaveCount(4);
  await expect(page.getByTestId('board-col-NEGOTIATION')).toContainText('E2E 管道商机');
  await expect(page.getByTestId('board-col-PROPOSAL')).toHaveCount(0);
});
