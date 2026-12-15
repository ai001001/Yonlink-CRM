/**
 * 商机团队 端到端（第一轮界面功能，第三轮回归）：郑经理新建商机，在“销售团队”页签添加王芳为售前、拆分 30%，看到负责人
 * 获得剩余 70%；保存后表格显示两行；“业绩拆分”中本月列出郑经理与王芳。结束时删除该商机。只在演示组织（测试库）中操作。
 * Deal teams end to end: the manager creates a deal, adds 王芳 as pre-sales with 30% on the "Sales team" tab, sees the
 * owner keeps 70%, saves and sees both rows; "Revenue splits" lists both for this month. The deal is deleted at the end.
 * Demo organization in the test database only.
 */
import { expect, test, type Page } from '@playwright/test';
import { pickOption } from './helpers';

async function demoSignIn(page: Page, name: string) {
  await page.goto('/login');
  await page.getByTestId('demo-accounts').getByRole('button', { name: `登录 ${name}` }).click();
  await expect(page.getByTestId('user-menu')).toContainText(name);
}

async function api(page: Page, method: 'GET' | 'POST' | 'DELETE', path: string, data?: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok(), `${method} ${path}`).toBe(true);
  return res.status() === 204 ? null : res.json();
}

test('商机销售团队与业绩拆分 / deal team and revenue splits', async ({ page }) => {
  test.setTimeout(150_000);
  await demoSignIn(page, '郑经理');
  const tag = Date.now().toString(36);
  const account = (await api(page, 'GET', '/api/accounts?pageSize=1')).items[0];
  const deal = await api(page, 'POST', '/api/deals', { name: `E2E 团队商机 ${tag}`, accountId: account.id, amount: '80000', currency: 'CNY', expectedCloseDate: new Date().toISOString().slice(0, 10) });
  try {
    await page.goto(`/deals?id=${deal.id}`);
    const drawer = page.locator('.ant-drawer:visible');
    await drawer.getByRole('tab', { name: '销售团队' }).click();
    const panel = drawer.getByTestId('deal-team');
    await expect(panel).toContainText('郑经理');
    await expect(panel).toContainText('100%');
    await panel.getByTestId('deal-team-edit').click();
    const dialog = page.getByRole('dialog', { name: '编辑销售团队' });
    await dialog.getByTestId('deal-team-add').click();
    await pickOption(page, dialog, '成员 1', '王芳');
    await pickOption(page, dialog, '角色 1', '售前');
    await dialog.getByLabel('拆分比例 1').fill('30');
    await expect(dialog.getByTestId('deal-team-owner-share')).toHaveText('负责人获得剩余 70%');
    await dialog.getByRole('button', { name: /保\s*存/ }).click();
    await expect(dialog).toBeHidden();
    await expect(panel.getByRole('row', { name: /王芳/ })).toContainText('30%');
    await expect(panel.getByRole('row', { name: /郑经理/ })).toContainText('70%');

    // 业绩拆分 / revenue splits
    await page.keyboard.press('Escape');
    await page.getByTestId('deal-splits-open').click();
    const splits = page.getByRole('dialog', { name: '业绩拆分' }).getByTestId('deal-splits');
    await expect(splits.getByRole('row', { name: /王芳/ })).toBeVisible();
    await expect(splits.getByRole('row', { name: /郑经理/ })).toBeVisible();
  } finally {
    await api(page, 'DELETE', `/api/deals/${deal.id}`).catch(() => undefined);
  }
});
