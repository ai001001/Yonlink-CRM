/**
 * 查找字段 端到端（第一轮界面功能，第三轮回归）：管理员在“自定义字段”中新建商机的查找字段（关联联系人）；在商机编辑
 * 表单中搜索并选择联系人后保存；详情显示联系人名称链接；结束时删除字段。只在 E2E 测试组织中操作。
 * Lookup fields end to end: create a deal lookup to contacts, pick a contact in the edit form, see the linked name in
 * the detail, then delete the field.
 */
import { expect, test, type Page } from '@playwright/test';
import { nav, pickOption, searchPick, signIn } from './helpers';

const SAVE = /保\s*存/;

/** 用当前会话调用接口 / call the API with the current session */
async function api(page: Page, method: 'GET' | 'POST' | 'DELETE', path: string, data?: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok()).toBe(true);
  return res.status() === 204 ? null : res.json();
}

test('新建查找字段并在商机中关联联系人 / create a lookup and link a contact from a deal', async ({ page }) => {
  test.setTimeout(150_000);
  await signIn(page);
  const tag = Date.now().toString(36);
  const label = `E2E 对接人 ${tag}`;
  const acc = await api(page, 'POST', '/api/accounts', { name: `E2E 查找客户 ${tag}` });
  await api(page, 'POST', `/api/accounts/${acc.id}/contacts`, { name: `E2E 王工 ${tag}` });
  const deal = await api(page, 'POST', '/api/deals', { name: `E2E 查找商机 ${tag}`, accountId: acc.id });
  let fieldId: string | null = null;
  try {
    await nav(page, '自定义字段');
    await expect(page).toHaveURL(/\/custom-fields\/?$/);
    await page.locator('.ant-segmented').getByText('商机', { exact: true }).click();
    await page.getByTestId('custom-field-new').click();
    const dialog = page.getByRole('dialog', { name: '新建字段' });
    await dialog.getByLabel('字段名称').fill(label);
    await searchPick(page, dialog, '类型', '查找（关联记录）');
    await pickOption(page, dialog, '关联对象', '联系人');
    await dialog.getByRole('button', { name: SAVE }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('row', { name: new RegExp(label) })).toContainText('关联：联系人');
    fieldId = ((await api(page, 'GET', '/api/custom-fields?entity=DEAL')).items as { id: string; label: string }[]).find((f) => f.label === label)!.id;

    // 编辑商机：搜索并选择联系人 / edit the deal: search and pick the contact
    await page.goto(`/deals?id=${deal.id}`);
    await page.locator('.ant-drawer:visible').getByRole('button', { name: /^编\s*辑$/ }).click();
    const form = page.getByRole('dialog', { name: '编辑商机' });
    const input = form.getByLabel(label, { exact: true });
    await expect(async () => {
      const box = input.locator('.ant-select');
      if (!(await box.textContent())?.includes(`E2E 王工 ${tag}`)) {
        await box.click({ timeout: 2000 });
        await page.keyboard.type(`王工 ${tag}`);
        await page.locator('.ant-select-dropdown:visible').getByTitle(`E2E 王工 ${tag}`, { exact: true }).click({ timeout: 3000 });
      }
      await expect(box).toContainText(`E2E 王工 ${tag}`, { timeout: 1000 });
    }).toPass({ timeout: 20000 });
    await form.getByRole('button', { name: SAVE }).click();
    await expect(form).toBeHidden();

    // 详情显示联系人链接 / the detail shows the contact link
    const values = page.getByTestId('custom-field-values');
    await expect(values.getByTestId('lookup-link')).toHaveText(`E2E 王工 ${tag}`);
    await expect(values.getByTestId('lookup-link')).toHaveAttribute('href', /\/contacts\?id=/);
  } finally {
    if (fieldId) await api(page, 'DELETE', `/api/custom-fields/${fieldId}`);
  }
});
