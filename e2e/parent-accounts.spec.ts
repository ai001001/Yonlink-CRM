/**
 * 客户层级 端到端（第一轮界面功能，第三轮回归）：在客户编辑表单中选择上级客户并保存，详情显示上级客户链接；“层级”页签
 * 以树形显示上级与下级，点击上级打开上级客户。只在 E2E 测试组织中操作。
 * Account hierarchy end to end: pick a parent account in the edit form and save, see the parent link in the details;
 * the "Hierarchy" tab shows the tree and clicking the parent opens it. Only in the E2E organization.
 */
import { expect, test, type Page } from '@playwright/test';
import { pickRecord, signIn } from './helpers';

/** 用当前会话调用接口 / call the API with the current session */
async function api(page: Page, path: string, data: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.post(path, { headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok()).toBe(true);
  return res.json();
}

test('设置上级客户并查看层级 / set a parent account and view the hierarchy', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const tag = Date.now().toString(36);
  await api(page, '/api/accounts', { name: `E2E 集团 ${tag}` });
  const child = await api(page, '/api/accounts', { name: `E2E 子公司 ${tag}` });
  await api(page, '/api/accounts', { name: `E2E 门店 ${tag}`, parentId: child.id });

  await page.goto(`/accounts?id=${child.id}`);
  const drawer = page.locator('.ant-drawer:visible');
  await expect(drawer).toContainText(`E2E 子公司 ${tag}`);
  await drawer.getByRole('button', { name: /编\s*辑/ }).click();
  const form = page.getByRole('dialog', { name: '编辑客户' });
  await pickRecord(page, form, '上级客户', `E2E 集团 ${tag}`, `E2E 集团 ${tag}`);
  await form.getByRole('button', { name: /保\s*存/ }).click();
  await expect(form).toBeHidden();
  await expect(drawer.getByTestId('lookup-link')).toHaveText(`E2E 集团 ${tag}`);

  // 层级页签 / the hierarchy tab
  await drawer.getByRole('tab', { name: '层级' }).click();
  const tree = drawer.getByTestId('account-hierarchy');
  await expect(tree).toContainText(`E2E 集团 ${tag}`);
  await expect(tree).toContainText(`E2E 子公司 ${tag}`);
  await expect(tree).toContainText(`E2E 门店 ${tag}`);
  await tree.getByText(`E2E 集团 ${tag}`, { exact: true }).click();
  await expect(drawer.locator('.ant-drawer-title')).toContainText(`E2E 集团 ${tag}`);
});
