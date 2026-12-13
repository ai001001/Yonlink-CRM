/**
 * 最近访问与收藏 端到端（第一轮界面功能，第三轮回归）：打开一个客户的详情并点星标收藏；顶部栏“最近与收藏”的“最近访问”与
 * “收藏”都列出该客户，点击可打开；取消收藏后“收藏”中不再显示。只在 E2E 测试组织中操作。
 * Recent and favorites end to end: open an account and star it; the header's "Recent" and "Favorites" tabs list it and
 * link to it; unstarring removes it from "Favorites". Only in the E2E organization.
 */
import { expect, test, type Page } from '@playwright/test';
import { closeDrawer, signIn } from './helpers';

/** 用当前会话调用接口 / call the API with the current session */
async function api(page: Page, method: 'GET' | 'POST', path: string, data?: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok()).toBe(true);
  return res.json();
}

test('收藏与最近访问 / favorites and recent views', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const name = `E2E 常用客户 ${Date.now().toString(36)}`;
  const acc = await api(page, 'POST', '/api/accounts', { name });
  await page.goto(`/accounts?id=${acc.id}`);
  const drawer = page.getByRole('dialog', { name: `客户详情 · ${name}` });
  const star = drawer.getByTestId('record-favorite');
  await expect(star).toHaveAttribute('aria-pressed', 'false', { timeout: 15_000 });
  await star.click();
  await expect(star).toHaveAttribute('aria-pressed', 'true');
  await closeDrawer(page, drawer);

  // 顶部栏：最近访问与收藏 / header: recent and favorites
  await page.getByTestId('quick-access-open').click();
  const panel = page.getByTestId('quick-access');
  await expect(panel.getByRole('link', { name: new RegExp(name) })).toBeVisible();
  await panel.getByRole('tab', { name: '收藏' }).click();
  const fav = panel.getByRole('tabpanel', { name: '收藏' }).getByRole('link', { name: new RegExp(name) });
  await expect(fav).toHaveAttribute('href', new RegExp(`/accounts\\?id=${acc.id}`));

  // 点击打开详情后取消收藏 / open it from the list, then unstar
  await fav.click();
  await expect(star).toHaveAttribute('aria-pressed', 'true');
  await star.click();
  await expect(star).toHaveAttribute('aria-pressed', 'false');
  expect(((await api(page, 'GET', '/api/favorites')).items as { recordId: string }[]).some((i) => i.recordId === acc.id)).toBe(false);
});
