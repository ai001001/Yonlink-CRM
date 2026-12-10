/**
 * 通用审批流程 端到端（第一轮界面功能，第三轮回归）：
 * 1. 管理员在“审批流程”中新建商机流程（阶段等于赢单、管理员级），列表显示条件与审批人，随后删除。
 * 2. 演示销售王芳新建商务谈判商机，详情显示适用“【演示】商务谈判审批”，提交审批后显示等待审批、没有“编辑”按钮。
 * 3. 郑经理在审批页的“记录审批”中批准；商机详情显示已批准。结束时删除商机与客户。
 * Approval processes end to end: the admin creates and deletes a process; the demo rep submits a negotiation deal and
 * loses the Edit button; the manager approves it on the approvals page and the deal shows as approved.
 */
import { expect, test, type Page } from '@playwright/test';
import { closeDrawer, nav, pickOption, signIn } from './helpers';

const SAVE = /保\s*存/;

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
async function api(page: Page, method: 'GET' | 'POST' | 'DELETE', path: string, data?: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok()).toBe(true);
  return res.status() === 204 ? null : res.json();
}

test('管理员维护审批流程 / the admin maintains approval processes', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const name = `E2E 赢单审批 ${Date.now().toString(36)}`;
  await nav(page, '审批流程');
  await page.getByTestId('approval-process-new').click();
  const dialog = page.getByRole('dialog', { name: '新建审批流程' });
  await dialog.getByLabel('规则名称').fill(name);
  await pickOption(page, dialog, '字段 1', '阶段');
  await pickOption(page, dialog, '值 1', '赢单');
  await pickOption(page, dialog, '审批人', '管理员级');
  await dialog.getByRole('button', { name: SAVE }).click();
  await expect(dialog).toBeHidden();
  const row = page.getByTestId('approval-process-table').getByRole('row', { name: new RegExp(name) });
  await expect(row).toContainText('阶段 等于 赢单');
  await expect(row).toContainText('管理员级');
  await row.getByRole('button', { name: /删\s*除/ }).click();
  await page.locator('.ant-popconfirm:visible').getByRole('button', { name: /确\s*定|OK/ }).click();
  await expect(row).toHaveCount(0);
});

test('提交审批并由经理批准 / submit and approve', async ({ page }) => {
  test.setTimeout(180_000);
  const tag = Date.now().toString(36);
  const dealName = `E2E 审批商机 ${tag}`;
  await demoSignIn(page, '王芳');
  const acc = await api(page, 'POST', '/api/accounts', { name: `E2E 审批客户 ${tag}` });
  const deal = await api(page, 'POST', '/api/deals', { name: dealName, accountId: acc.id, stage: 'NEGOTIATION' });
  try {
    await page.goto(`/deals?id=${deal.id}`);
    const drawer = page.getByRole('dialog', { name: `商机详情 · ${dealName}` });
    const panel = drawer.getByTestId('record-approval');
    await expect(panel.getByTestId('record-approval-status')).toHaveText('适用审批流程：【演示】商务谈判审批（审批人：经理级（经理或管理员））');
    await expect(drawer.getByRole('button', { name: /^编\s*辑$/ })).toBeVisible();
    await panel.getByTestId('record-approval-submit').click();
    const modal = page.getByRole('dialog', { name: '提交审批' });
    await modal.getByLabel('审批意见').fill(`E2E 请审批 ${tag}`);
    await modal.getByRole('button', { name: SAVE }).click();
    await expect(modal).toBeHidden();
    await expect(panel.getByTestId('record-approval-status')).toContainText('等待经理级（经理或管理员）审批');
    await expect(panel).toContainText(`提交说明：E2E 请审批 ${tag}`);
    await expect(drawer.getByRole('button', { name: /^编\s*辑$/ })).toHaveCount(0);

    // 郑经理在审批页批准（先关闭抽屉，它挡住用户菜单）/ the manager approves (close the drawer first: it covers the user menu)
    await closeDrawer(page, drawer);
    await signOut(page);
    await demoSignIn(page, '郑经理');
    await nav(page, '审批');
    const list = page.getByTestId('record-approval-list');
    const row = list.getByRole('row', { name: new RegExp(dealName) });
    await expect(row).toContainText('【演示】商务谈判审批');
    await expect(row).toContainText('王芳');
    await row.getByRole('button', { name: /批\s*准/ }).click();
    const decide = page.getByRole('dialog', { name: `批准 · ${dealName}` });
    await decide.getByRole('button', { name: SAVE }).click();
    await expect(decide).toBeHidden();
    await expect(row).toHaveCount(0);

    // 商机详情显示已批准 / the deal shows as approved
    await page.goto(`/deals?id=${deal.id}`);
    await expect(page.getByRole('dialog', { name: `商机详情 · ${dealName}` }).getByTestId('record-approval-status')).toContainText('已批准（郑经理');
  } finally {
    await api(page, 'DELETE', `/api/deals/${deal.id}`);
    await api(page, 'DELETE', `/api/accounts/${acc.id}`);
  }
});
