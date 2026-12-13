/**
 * 工单分配规则 端到端（第一轮界面功能，第三轮回归）：管理员在工单页“工单分配规则”中新建一条规则（紧急优先级 → 指定负责人），
 * 保存后新建一张未指定负责人的紧急工单，负责人为规则中的人；工单详情“按规则重新分配”提示负责人未变化。结束时清空规则。
 * 只在 E2E 测试组织中操作。
 * Ticket assignment end to end: the admin adds a rule (urgent → a user) in the dialog; a new urgent ticket without an
 * owner goes to that user; "Reassign by rules" in the detail keeps the owner. Rules are cleared afterwards.
 */
import { expect, test, type Page } from '@playwright/test';
import { dropdownsClosed, nav, pickOption, signIn } from './helpers';

const SAVE = /保\s*存/;

/** 用当前会话调用接口 / call the API with the current session */
async function api(page: Page, method: 'GET' | 'POST' | 'PUT', path: string, data?: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok()).toBe(true);
  return res.json();
}

test('工单按规则分配 / tickets assigned by rules', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const tag = Date.now().toString(36);
  // E2E 组织管理员的姓名 / the E2E organization admin's name
  const meName = '系统管理员';
  const acc = await api(page, 'POST', '/api/accounts', { name: `E2E 分配客户 ${tag}` });
  try {
    await nav(page, '服务工单');
    await page.getByTestId('ticket-assignment-open').click();
    const dialog = page.getByRole('dialog', { name: '工单分配规则' });
    await dialog.getByTestId('assignment-add').click();
    await dialog.getByLabel('规则名称 1').fill(`E2E 紧急 ${tag}`);
    await pickOption(page, dialog, '分配方式 1', '未解决最少');
    // 多选：选中后下拉不关闭，按 Esc 关闭 / multi-select keeps the dropdown open: close it with Esc
    const users = dialog.getByLabel('分配给 1', { exact: true });
    const box = users.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " ant-select ")][1]');
    await expect(async () => {
      if ((await box.locator('.ant-select-selection-item', { hasText: meName }).count()) === 0) {
        if ((await page.locator('.ant-select-dropdown:visible').count()) === 0) await users.click({ timeout: 2000 });
        await page.locator('.ant-select-dropdown:visible').last().getByTitle(meName, { exact: true }).click({ timeout: 2000 });
      }
      await expect(box.locator('.ant-select-selection-item', { hasText: meName })).toHaveCount(1, { timeout: 1000 });
    }).toPass({ timeout: 15000 });
    await page.keyboard.press('Escape');
    await dropdownsClosed(page);
    await dialog.getByTestId('assignment-add-condition').click();
    await pickOption(page, dialog, '值 1.1', '紧急');
    await dialog.getByRole('button', { name: SAVE }).click();
    await expect(dialog).toBeHidden();

    const tk = await api(page, 'POST', '/api/tickets', { accountId: acc.id, subject: `E2E 紧急工单 ${tag}`, priority: 'URGENT' });
    const rules = (await api(page, 'GET', '/api/tickets/assignment-rules')).rules as { name: string; strategy: string; users: { name: string }[] }[];
    expect(rules.map((r) => [r.name, r.strategy, r.users.map((u) => u.name)])).toEqual([[`E2E 紧急 ${tag}`, 'LEAST_OPEN', [meName]]]);
    expect(tk.owner?.name).toBe(meName);

    // 详情：按规则重新分配，负责人未变化 / detail: reassign by rules keeps the owner
    await page.goto(`/tickets?id=${tk.id}`);
    await page.getByTestId('ticket-reassign').click();
    await expect(page.getByText(`按规则“E2E 紧急 ${tag}”分配，负责人未变化`)).toBeVisible();
  } finally {
    await api(page, 'PUT', '/api/tickets/assignment-rules', { rules: [] });
  }
});
