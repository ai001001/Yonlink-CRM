/**
 * 记录锁定规则 端到端（第一轮界面功能，第三轮回归）：
 * 1. 管理员在“记录锁定”中新建商机规则（阶段等于赢单、豁免销售经理），列表显示条件与豁免角色，随后删除。
 * 2. 演示销售王芳打开自己的赢单商机：详情显示“已锁定：【演示】赢单商机锁定”，没有“编辑”按钮；直接调用接口修改被拒（423）。
 * Record lock rules end to end: the admin creates a deal rule (stage equals won, managers exempt) and sees it listed,
 * then deletes it; the demo rep opens a won deal, sees the lock tag and no Edit button, and the API refuses the edit.
 */
import { expect, test, type Page } from '@playwright/test';
import { dropdownsClosed, nav, pickOption, signIn } from './helpers';

const SAVE = /保\s*存/;

/** 演示账号一键登录 / demo one-click sign-in */
async function demoSignIn(page: Page, name: string): Promise<void> {
  await page.goto('/login');
  await page.getByTestId('demo-accounts').getByRole('button', { name: `登录 ${name}` }).click();
  await expect(page.getByTestId('user-menu')).toContainText(name);
}

/** 用当前会话调用接口 / call the API with the current session */
async function api(page: Page, method: 'GET' | 'PATCH' | 'DELETE', path: string, data?: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  return page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` }, data });
}

test('管理员维护锁定规则 / the admin maintains lock rules', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const name = `E2E 赢单锁定 ${Date.now().toString(36)}`;
  await nav(page, '记录锁定');
  await page.getByTestId('record-lock-new').click();
  const dialog = page.getByRole('dialog', { name: '新建锁定规则' });
  await dialog.getByLabel('规则名称').fill(name);
  await pickOption(page, dialog, '字段 1', '阶段');
  await pickOption(page, dialog, '值 1', '赢单');
  // 多选：选中后按 Esc 关闭下拉 / multi-select: close the dropdown with Esc after picking
  const roles = dialog.getByLabel('可以修改锁定记录的角色', { exact: true });
  const box = roles.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " ant-select ")][1]');
  await expect(async () => {
    if ((await box.locator('.ant-select-selection-item', { hasText: '销售经理' }).count()) === 0) {
      if ((await page.locator('.ant-select-dropdown:visible').count()) === 0) await roles.click({ timeout: 2000 });
      await page.locator('.ant-select-dropdown:visible').last().getByTitle('销售经理', { exact: true }).click({ timeout: 2000 });
    }
    await expect(box.locator('.ant-select-selection-item', { hasText: '销售经理' })).toHaveCount(1, { timeout: 1000 });
  }).toPass({ timeout: 15000 });
  await page.keyboard.press('Escape');
  await dropdownsClosed(page);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: SAVE }).click();
  await expect(dialog).toBeHidden();
  const row = page.getByTestId('record-lock-table').getByRole('row', { name: new RegExp(name) });
  await expect(row).toContainText('阶段 等于 赢单');
  await expect(row).toContainText('系统管理员');
  await expect(row).toContainText('销售经理');
  // 删除 / delete
  await row.getByRole('button', { name: /删\s*除/ }).click();
  await page.locator('.ant-popconfirm:visible').getByRole('button', { name: /确\s*定|OK/ }).click();
  await expect(row).toHaveCount(0);
});

test('锁定的商机不能修改 / locked deals cannot be edited', async ({ page }) => {
  test.setTimeout(120_000);
  await demoSignIn(page, '王芳');
  const res = await api(page, 'GET', '/api/deals?stage=CLOSED_WON&pageSize=1');
  const won = ((await res.json()).items as { id: string; name: string }[])[0]!;
  await page.goto(`/deals?id=${won.id}`);
  const drawer = page.getByRole('dialog', { name: `商机详情 · ${won.name}` });
  await expect(drawer.getByTestId('record-locked')).toHaveText('已锁定：【演示】赢单商机锁定');
  await expect(drawer.getByRole('button', { name: /^编\s*辑$/ })).toHaveCount(0);
  const patch = await api(page, 'PATCH', `/api/deals/${won.id}`, { description: 'E2E 尝试修改' });
  expect(patch.status()).toBe(423);
});
