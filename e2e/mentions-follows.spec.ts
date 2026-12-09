/**
 * @提及与关注记录 端到端（第一轮界面功能，第三轮回归）：
 * 1. 林管理新建一个王芳负责的商机，在详情中点“关注”，按钮变为“已关注 · 1”。
 * 2. 林管理在备注中提到郑经理，备注下显示“@郑经理”；“我关注的”页面列出该商机。
 * 3. 郑经理的通知中心显示“林管理 在商机…的备注中提到了你”，然后郑经理修改该商机。
 * 4. 林管理的通知中心显示“郑经理 更新了你关注的商机…”。
 * 结束时删除新建的商机与客户（关注随之删除）。
 * Mentions and follows end to end: the admin follows a new deal, mentions the manager in a note and sees it under
 * "Following"; the manager sees the mention in the notification center and edits the deal; the admin sees the follow
 * notice. The deal and account are deleted afterwards.
 */
import { expect, test, type Page } from '@playwright/test';
import { closeDrawer, dropdownsClosed, nav } from './helpers';

/** 演示账号一键登录 / demo one-click sign-in */
async function demoSignIn(page: Page, name: string): Promise<void> {
  await page.goto('/login');
  await page.getByTestId('demo-accounts').getByRole('button', { name: `登录 ${name}` }).click();
  await expect(page.getByTestId('user-menu')).toContainText(name);
}

/** 退出登录 / Sign out */
async function signOut(page: Page): Promise<void> {
  await page.getByTestId('user-menu').hover();
  await page.getByText('退出登录').click();
  await expect(page).toHaveURL(/\/login/);
}

/** 用当前会话调用接口 / call the API with the current session */
async function api(page: Page, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, data?: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok()).toBe(true);
  return res.status() === 204 ? null : res.json();
}

test('提到同事并关注商机 / mention a colleague and follow a deal', async ({ page }) => {
  test.setTimeout(180_000);
  const tag = Date.now().toString(36);
  const dealName = `E2E 关注商机 ${tag}`;
  await demoSignIn(page, '林管理');
  const users = (await api(page, 'GET', '/api/users')).items as { id: string; name: string }[];
  const wang = users.find((u) => u.name === '王芳')!;
  const acc = await api(page, 'POST', '/api/accounts', { name: `E2E 关注客户 ${tag}`, ownerId: wang.id });
  const deal = await api(page, 'POST', '/api/deals', { name: dealName, accountId: acc.id, ownerId: wang.id });
  try {
    // 关注 / follow
    await page.goto(`/deals?id=${deal.id}`);
    const drawer = page.getByRole('dialog', { name: `商机详情 · ${dealName}` });
    const followBtn = drawer.getByTestId('record-follow');
    await expect(followBtn).toHaveText(/关注/);
    await followBtn.click();
    await expect(followBtn).toHaveText(/已关注 · 1/);
    await expect(followBtn).toHaveAttribute('aria-pressed', 'true');

    // 备注提到郑经理（备注在“备注”标签页）/ a note mentioning the manager (notes live in the Notes tab)
    await drawer.getByRole('tab', { name: '备注' }).click();
    const panel = drawer.getByTestId('notes-panel');
    await panel.getByLabel('添加备注').fill(`E2E 请看报价 ${tag}`);
    const select = panel.getByLabel('提到同事', { exact: true });
    const box = panel.getByTestId('note-mentions');
    await expect(async () => {
      if ((await box.locator('.ant-select-selection-item', { hasText: '郑经理' }).count()) === 0) {
        await select.click({ timeout: 2000 });
        await page.locator('.ant-select-dropdown:visible').last().getByTitle('郑经理', { exact: true }).click({ timeout: 2000 });
      }
      await expect(box.locator('.ant-select-selection-item', { hasText: '郑经理' })).toHaveCount(1, { timeout: 1000 });
    }).toPass({ timeout: 15000 });
    await page.keyboard.press('Escape');
    await dropdownsClosed(page);
    await panel.getByRole('button', { name: /添加备注/ }).click();
    const note = panel.getByTestId('note-item').filter({ hasText: `E2E 请看报价 ${tag}` });
    await expect(note.getByTestId('note-mentioned')).toHaveText('@郑经理');

    // 我关注的（先关闭详情抽屉）/ following (close the drawer first)
    await closeDrawer(page, drawer);
    await nav(page, '我关注的');
    await expect(page.getByTestId('following-table')).toContainText(dealName);
    await expect(page.getByTestId('following-table').getByRole('link', { name: dealName })).toHaveAttribute('href', new RegExp(`/deals\\?id=${deal.id}`));

    // 郑经理：收到提及并修改商机 / the manager sees the mention and edits the deal
    await signOut(page);
    await demoSignIn(page, '郑经理');
    await page.goto('/notifications');
    await expect(page.getByText(`林管理 在商机“${dealName}”的备注中提到了你`)).toBeVisible();
    await api(page, 'PATCH', `/api/deals/${deal.id}`, { description: `E2E 已跟进 ${tag}` });

    // 林管理：收到关注通知 / the admin sees the follow notice
    await signOut(page);
    await demoSignIn(page, '林管理');
    await page.goto('/notifications');
    await expect(page.getByText(`郑经理 更新了你关注的商机“${dealName}”`)).toBeVisible();
  } finally {
    await api(page, 'DELETE', `/api/deals/${deal.id}`);
    await api(page, 'DELETE', `/api/accounts/${acc.id}`);
  }
});
