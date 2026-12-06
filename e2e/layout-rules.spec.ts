/**
 * 布局规则 端到端（第一轮界面功能，第三轮回归）：管理员在“布局规则”页新建“商机阶段为输单时显示并必填备注”的规则；
 * 新建商机时备注平时隐藏，选择“输单”后出现且必填，未填写时提示，填写后保存成功。结束时删除规则与商机。
 * Layout rules end to end; deletes its rule and deal afterwards.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { nav, pickRecord, selectOption, signIn } from './helpers';

const SAVE = /保\s*存/;

/** 用当前会话调用接口 / call the API with the current session */
async function api(page: Page, method: 'GET' | 'POST' | 'DELETE', path: string, data?: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok()).toBe(true);
  return res.status() === 204 ? null : res.json();
}

/**
 * 在多选下拉中选一项，按结果确认（选择框中出现该标签），然后关闭下拉。
 * Pick one option in a multi-select and confirm by outcome (the tag appears), then close the dropdown.
 */
async function multiPick(page: Page, scope: Locator, label: string, option: string) {
  const select = scope.getByLabel(label, { exact: true });
  const box = select.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " ant-select ")][1]');
  await expect(async () => {
    if (!(await box.textContent())?.includes(option)) {
      await select.click({ timeout: 2000 });
      await page.locator('.ant-select-dropdown:visible').last().getByTitle(option, { exact: true }).click({ timeout: 2000 });
    }
    await expect(box).toContainText(option, { timeout: 1000 });
  }).toPass({ timeout: 15000 });
  await page.keyboard.press('Escape');
  await expect(page.locator('.ant-select-dropdown:visible')).toHaveCount(0);
}

test('布局规则：输单时显示并必填备注 / show and require the note when lost', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await api(page, 'POST', '/api/accounts', { name: 'E2E 布局客户' });
  let ruleId: string | null = null;
  try {
    await nav(page, '布局规则');
    await page.getByTestId('layout-rule-new').click();
    const dialog = page.getByRole('dialog', { name: '新建布局规则' });
    await dialog.getByLabel('规则名称').fill('E2E 输单写备注');
    await selectOption(page, dialog, '对象', '商机');
    await selectOption(page, dialog, '字段 1', '阶段');
    await selectOption(page, dialog, '比较 1', '等于');
    await selectOption(page, dialog, '值 1', '输单');
    await multiPick(page, dialog, '显示字段', '描述');
    await multiPick(page, dialog, '必填字段', '描述');
    await dialog.getByRole('button', { name: SAVE }).click();
    await expect(dialog).toBeHidden();
    const row = page.getByRole('row', { name: /E2E 输单写备注/ });
    await expect(row).toContainText('阶段 等于 输单');
    ruleId = (await api(page, 'GET', '/api/layout-rules?entity=DEAL')).items.find((r: { name: string }) => r.name === 'E2E 输单写备注').id;

    await nav(page, '商机');
    await page.getByRole('button', { name: '新增商机' }).click();
    const form = page.getByRole('dialog', { name: '新增商机' });
    await form.getByLabel('商机名称').fill('E2E 布局商机');
    await pickRecord(page, form, '关联客户', '布局客户', 'E2E 布局客户');
    // 备注平时隐藏 / the note is hidden by default
    await expect(form.getByLabel('备注')).toHaveCount(0);
    await selectOption(page, form, '销售阶段', '输单');
    await expect(form.getByLabel('备注')).toBeVisible();
    await form.getByRole('button', { name: SAVE }).click();
    await expect(form.getByText('按布局规则，请填写备注')).toBeVisible();
    await form.getByLabel('备注').fill('预算取消');
    await form.getByRole('button', { name: SAVE }).click();
    await expect(page.getByText('保存成功').first()).toBeVisible();
    await expect(page.getByRole('row', { name: /E2E 布局商机/ })).toBeVisible();
  } finally {
    if (ruleId) await api(page, 'DELETE', `/api/layout-rules/${ruleId}`);
    const d = (await api(page, 'GET', '/api/deals?q=E2E%20布局商机&pageSize=10')).items as { id: string }[];
    for (const x of d) await api(page, 'DELETE', `/api/deals/${x.id}`);
  }
});
