/**
 * 线索与工单看板 端到端（第一轮界面功能，第三轮回归）：
 * 1. 线索页切换到看板，新线索在“新线索”列；用“移动到”移到“已联系”，卡片出现在该列，状态已保存；“移动到”中没有“已转化”。
 * 2. 工单页切换到看板，新工单在“待处理”列；移到“已解决”时要求填写解决方案，保存后卡片在“已解决”列。
 * 只在 E2E 测试组织中操作。
 * Lead and ticket boards end to end: move a lead card to "Contacted" (no "Converted" target); move a ticket to
 * "Resolved", filling in the requested resolution. Only in the E2E organization.
 */
import { expect, test, type Page } from '@playwright/test';
import { dropdownsClosed, nav, readOptions, signIn } from './helpers';

const SAVE = /保\s*存/;

/** 用当前会话调用接口 / call the API with the current session */
async function api(page: Page, method: 'GET' | 'POST', path: string, data?: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok()).toBe(true);
  return res.json();
}

test('线索看板：移动状态 / lead board moves', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const name = `E2E 看板线索 ${Date.now().toString(36)}`;
  const lead = await api(page, 'POST', '/api/leads', { name, company: 'E2E 看板公司' });
  await nav(page, '线索');
  await page.getByTestId('lead-view').getByText('看板', { exact: true }).click();
  const inColumn = (status: string) => page.getByTestId(`lead-col-${status}`).getByTestId('lead-card').filter({ hasText: name });
  await expect(inColumn('NEW')).toBeVisible();
  // “移动到”中没有“已转化” / no "Converted" target
  const select = page.getByLabel(`移动到 ${name}`, { exact: true });
  expect(await readOptions(page, select)).not.toContain('已转化');
  // 选中后卡片离开本列，按结果确认 / the card leaves the column once picked: confirm by outcome
  await expect(async () => {
    if (await inColumn('NEW').isVisible()) {
      await select.click({ timeout: 2000 });
      await page.locator('.ant-select-dropdown:visible').last().getByTitle('已联系', { exact: true }).click({ timeout: 2000 });
    }
    await expect(inColumn('CONTACTED')).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15000 });
  await dropdownsClosed(page);
  await expect(inColumn('NEW')).toHaveCount(0);
  expect((await api(page, 'GET', `/api/leads/${lead.id}`)).status).toBe('CONTACTED');
});

test('工单看板：解决须填写解决方案 / ticket board needs a resolution', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const tag = Date.now().toString(36);
  const acc = await api(page, 'POST', '/api/accounts', { name: `E2E 看板客户 ${tag}` });
  const tk = await api(page, 'POST', '/api/tickets', { accountId: acc.id, subject: `E2E 看板工单 ${tag}` });
  await nav(page, '服务工单');
  await page.getByTestId('ticket-view').getByText('看板', { exact: true }).click();
  const label = `移动到 ${tk.ticketNumber} E2E 看板工单 ${tag}`;
  await expect(page.getByTestId('ticket-col-OPEN').getByTestId('ticket-card').filter({ hasText: tk.ticketNumber })).toBeVisible();
  // 选“已解决”：弹出解决方案对话框 / pick "Resolved": the resolution dialog opens
  const select = page.getByLabel(label, { exact: true });
  await expect(async () => {
    if (!(await page.getByRole('dialog', { name: `已解决 · ${tk.ticketNumber}` }).isVisible())) {
      await select.click({ timeout: 2000 });
      await page.locator('.ant-select-dropdown:visible').last().getByTitle('已解决', { exact: true }).click({ timeout: 2000 });
    }
    await expect(page.getByRole('dialog', { name: `已解决 · ${tk.ticketNumber}` })).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15000 });
  const dialog = page.getByRole('dialog', { name: `已解决 · ${tk.ticketNumber}` });
  await expect(dialog.getByRole('button', { name: SAVE })).toBeDisabled();
  await dialog.getByLabel('解决方案').fill('E2E 远程指导重启后恢复');
  await dialog.getByRole('button', { name: SAVE }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('ticket-col-RESOLVED').getByTestId('ticket-card').filter({ hasText: tk.ticketNumber })).toBeVisible();
  const saved = await api(page, 'GET', `/api/tickets/${tk.id}`);
  expect([saved.status, saved.resolution]).toEqual(['RESOLVED', 'E2E 远程指导重启后恢复']);
});
