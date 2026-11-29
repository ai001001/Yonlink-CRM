/**
 * 角色层级与记录共享 端到端（第一轮界面功能，第三轮回归）：管理员在用户管理中看到演示汇报关系（王芳汇报给郑经理），
 * 在“共享规则”页看到停用的演示规则，新建“陈静及其下属的客户只读共享给王芳”；王芳在独立的浏览器上下文中登录，
 * 能打开陈静负责的客户详情但没有编辑按钮。用例结束时删除新建的规则，不改演示数据。
 * Role hierarchy and sharing end to end: the admin sees the demo reporting line and the inactive demo rule, creates a
 * read-only rule; the rep opens the shared account without an edit button. The rule is removed afterwards.
 */
import { expect, test, type Page } from '@playwright/test';
import { DEMO_SHARING } from '../prisma/demo-data';
import { nav, selectOption } from './helpers';

/** 演示账号登录 / demo sign-in */
async function demoSignIn(page: Page, name: string) {
  await page.goto('/login');
  await page.getByTestId('demo-accounts').getByRole('button', { name: `登录 ${name}` }).click();
  await expect(page.getByTestId('user-menu')).toContainText(name);
}

/** 用给定令牌调用接口 / call the API with a token */
async function api(page: Page, token: string | null, method: 'GET' | 'DELETE', path: string) {
  const res = await page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` } });
  expect(res.ok(), await res.text()).toBe(true);
  return method === 'GET' ? res.json() : null;
}

test('管理员新建只读共享规则，被共享的销售能查看但不能编辑 / admin shares accounts read-only; the rep can view but not edit', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await demoSignIn(page, '林管理');
  const admin = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  let created: string | undefined;
  try {
    // 用户管理：演示汇报关系 / user management: the demo reporting line
    await nav(page, '用户管理');
    await expect(page.getByRole('row', { name: /^王芳/ })).toContainText('郑经理');

    // 共享规则页：停用的演示规则，新建规则 / sharing rules: the inactive demo rule, then a new rule
    await nav(page, '共享规则');
    await expect(page.getByRole('row', { name: new RegExp(DEMO_SHARING.name.replace(/[()（）]/g, '.')) })).toContainText('停用');
    await page.getByTestId('sharing-new').click();
    const dialog = page.getByRole('dialog', { name: '新建共享规则' });
    await dialog.getByLabel('规则名称').fill('E2E 陈静的客户给王芳');
    await selectOption(page, dialog, '负责人', '陈静');
    await selectOption(page, dialog, '目标用户', '王芳');
    await dialog.getByRole('button', { name: /保\s*存/ }).click();
    await expect(dialog).toBeHidden();
    const row = page.getByRole('row', { name: /E2E 陈静的客户给王芳/ });
    await expect(row).toContainText('陈静 及其下属');
    await expect(row).toContainText('只读');
    await expect(row).toContainText('启用');
    const rules = await api(page, admin, 'GET', '/api/sharing-rules');
    created = rules.items.find((r: { name: string }) => r.name === 'E2E 陈静的客户给王芳').id;

    // 陈静负责的一个客户 / one of 陈静's accounts
    const users = await api(page, admin, 'GET', '/api/users');
    const chen = users.items.find((u: { name: string }) => u.name === '陈静');
    const acc = (await api(page, admin, 'GET', `/api/accounts?ownerId=${chen.id}&pageSize=1`)).items[0];

    // 王芳：能打开详情，没有编辑按钮 / 王芳 opens the detail without an edit button
    const repContext = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    const repPage = await repContext.newPage();
    await demoSignIn(repPage, '王芳');
    await repPage.goto(`/accounts?id=${acc.id}`);
    const drawer = repPage.getByRole('dialog', { name: /客户详情/ });
    await expect(drawer.getByText(acc.name).first()).toBeVisible();
    await expect(drawer.getByRole('button', { name: /^编\s*辑$/ })).toHaveCount(0);
    await repContext.close();
  } finally {
    if (created) await api(page, admin, 'DELETE', `/api/sharing-rules/${created}`);
  }
});
