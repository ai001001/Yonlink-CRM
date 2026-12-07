/**
 * 单条记录共享 端到端（第一轮界面功能，第三轮回归）：演示数据中王芳的一条商机只读共享给陈静。陈静能看到该商机、
 * 共享名单只读、没有“编辑”；王芳在共享对话框中把权限改为读写后，陈静出现“编辑”；陈静取消自己的共享后，商机列表中
 * 不再有该商机。
 * Manual record sharing end to end: a demo deal of 王芳 is shared read-only with 陈静. 陈静 sees it with a read-only
 * share list and no Edit; after 王芳 switches the share to read/write in the dialog, 陈静 gets Edit; once 陈静 removes
 * the share, the deal leaves her list.
 */
import { expect, test, type Page } from '@playwright/test';
import { pickOption, searchList } from './helpers';

/** 演示账号一键登录 / demo one-click sign-in */
async function demoSignIn(page: Page, name: string): Promise<void> {
  await page.goto('/login');
  await page.getByTestId('demo-accounts').getByRole('button', { name: `登录 ${name}` }).click();
  await expect(page.getByTestId('user-menu')).toContainText(name);
}

/** 退出登录（先回到首页，避免抽屉遮挡）/ sign out (from the home page so no drawer covers the menu) */
async function signOut(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByTestId('user-menu').hover();
  await page.getByText('退出登录').click();
  await expect(page).toHaveURL(/\/login/);
}

/** 用当前会话调用接口 / call the API with the current session */
async function api(page: Page, path: string) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.get(path, { headers: { Authorization: `Bearer ${token}` } });
  expect(res.ok()).toBe(true);
  return res.json();
}

/** 打开商机详情抽屉 / open the deal drawer */
async function openDeal(page: Page, id: string) {
  await page.goto(`/deals?id=${id}`);
  const drawer = page.locator('.ant-drawer:visible');
  await expect(drawer.getByTestId('record-share')).toBeVisible();
  return drawer;
}

test('单条共享：只读、改为读写、被共享人取消 / manual share: read-only, read/write, removal by the recipient', async ({ page }) => {
  test.setTimeout(150_000);
  await demoSignIn(page, '陈静');
  const list = await api(page, '/api/deals?pageSize=100');
  // 按共享名单找出共享的那条（不依赖演示数据的顺序）/ find the shared deal by its share list (independent of demo order)
  let deal: { id: string; name: string } | undefined;
  for (const d of (list.items as { id: string; name: string; owner: { name: string } | null }[]).filter((x) => x.owner?.name === '王芳')) {
    const shares = await api(page, `/api/record-shares?entity=DEAL&recordId=${d.id}`);
    if ((shares.items as { user: { name: string } }[]).some((x) => x.user.name === '陈静')) deal = d;
  }
  if (!deal) throw new Error('demo share not found');

  // 陈静：只读 / 陈静: read-only
  let drawer = await openDeal(page, deal.id);
  await expect(drawer.getByTestId('record-share')).toHaveText(/共享（1）/);
  await expect(drawer.getByRole('button', { name: /^编\s*辑$/ })).toHaveCount(0);
  await drawer.getByTestId('record-share').click();
  let dialog = page.getByRole('dialog', { name: '共享这条记录' });
  await expect(dialog.getByRole('row', { name: /陈静/ })).toContainText('只读');
  await expect(dialog.getByTestId('record-share-add')).toHaveCount(0);
  await dialog.getByRole('button', { name: /关\s*闭|Close/ }).first().click();
  await signOut(page);

  // 王芳：改为读写 / 王芳: switch to read/write
  await demoSignIn(page, '王芳');
  drawer = await openDeal(page, deal.id);
  await drawer.getByTestId('record-share').click();
  dialog = page.getByRole('dialog', { name: '共享这条记录' });
  await expect(dialog.getByTestId('record-share-add')).toBeVisible();
  await pickOption(page, dialog, '权限 陈静', '读写');
  // 按结果确认已保存（提示可能已消失）/ confirm the save by outcome (the toast may be gone already)
  await expect(async () => {
    const shares = await api(page, `/api/record-shares?entity=DEAL&recordId=${deal!.id}`);
    expect((shares.items as { access: string; user: { name: string } }[]).find((x) => x.user.name === '陈静')?.access).toBe('READ_WRITE');
  }).toPass({ timeout: 15000 });
  await signOut(page);

  // 陈静：可以编辑；取消自己的共享后看不到 / 陈静: can edit; after removing her share the deal is gone
  await demoSignIn(page, '陈静');
  drawer = await openDeal(page, deal.id);
  await expect(drawer.getByRole('button', { name: /^编\s*辑$/ })).toBeVisible();
  await drawer.getByTestId('record-share').click();
  dialog = page.getByRole('dialog', { name: '共享这条记录' });
  await dialog.getByRole('button', { name: '取消共享 陈静' }).click();
  await page.locator('.ant-popconfirm:visible').getByRole('button', { name: /确\s*定|OK/ }).click();
  await expect(page.getByText('已取消共享').first()).toBeVisible();
  await page.goto('/deals');
  await searchList(page, '搜索商机名称、客户名称', deal.name);
  await expect(page.getByRole('row', { name: new RegExp(deal.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) })).toHaveCount(0);
});
