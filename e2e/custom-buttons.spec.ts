/**
 * 自定义按钮 端到端（第一轮界面功能，第三轮回归）：管理员在“自定义按钮”页为线索新建按钮，点击合并字段标签插入 {{name}}，
 * 保存后打开线索详情，看到按钮且链接按线索名称编码、在新窗口打开。结束时删除按钮。只在 E2E 测试组织中操作。
 * Custom buttons end to end: an admin creates a lead button, inserts {{name}} by clicking its tag, saves, opens a lead
 * and sees the button with the encoded link opening in a new window. The button is deleted at the end. E2E
 * organization only.
 */
import { expect, test, type Page } from '@playwright/test';
import { nav, signIn } from './helpers';

async function api(page: Page, method: 'GET' | 'POST' | 'DELETE', path: string, data?: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok(), `${method} ${path}`).toBe(true);
  return res.status() === 204 ? null : res.json();
}

test('新建线索按钮并在详情中使用 / create a lead button and use it in details', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const tag = Date.now().toString(36);
  const lead = await api(page, 'POST', '/api/leads', { name: `E2E 按钮线索 ${tag}` });
  try {
    await nav(page, '自定义按钮');
    await page.getByTestId('custom-button-new').click();
    const dialog = page.getByRole('dialog', { name: '新建按钮' });
    await dialog.getByLabel('按钮名称').fill(`E2E 查询 ${tag}`);
    await dialog.getByLabel('URL 模板').fill('https://example.com/lookup?q=');
    await dialog.getByTestId('merge-fields').getByText('{{name}}', { exact: true }).click();
    await expect(dialog.getByLabel('URL 模板')).toHaveValue('https://example.com/lookup?q={{name}}');
    await dialog.getByRole('button', { name: /保\s*存/ }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('row', { name: new RegExp(`E2E 查询 ${tag}`) })).toContainText('全部角色');

    await page.goto(`/leads?id=${lead.id}`);
    const button = page.locator('.ant-drawer:visible').getByRole('link', { name: `E2E 查询 ${tag}` });
    await expect(button).toHaveAttribute('href', `https://example.com/lookup?q=${encodeURIComponent(`E2E 按钮线索 ${tag}`)}`);
    await expect(button).toHaveAttribute('target', '_blank');
    await expect(button).toHaveAttribute('rel', 'noopener noreferrer');
  } finally {
    const rows = (await api(page, 'GET', '/api/custom-buttons?entity=LEAD')).items as { id: string; label: string }[];
    for (const r of rows.filter((x) => x.label.startsWith('E2E 查询'))) await api(page, 'DELETE', `/api/custom-buttons/${r.id}`);
  }
});
