/**
 * 字段依赖 端到端（第一轮界面功能，第三轮回归）：管理员新建自定义下拉“细分行业”，在“字段依赖”页设置行业 → 细分行业
 * 的对应；新建客户时选择“制造业”后细分行业只列出对应选项，改为“信息技术”后已选的细分行业被清空、选项随之变化。
 * 结束时删除依赖与自定义字段（不保存客户）。
 * Field dependencies end to end; deletes its dependency and custom field afterwards (no account is saved).
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { nav, signIn } from './helpers';

const SAVE = /保\s*存/;

/** 用当前会话调用接口 / call the API with the current session */
async function api(page: Page, method: 'GET' | 'POST' | 'DELETE', path: string, data?: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok()).toBe(true);
  return res.status() === 204 ? null : res.json();
}

/** 多选下拉中选若干项，按结果确认 / pick options in a multi-select, confirmed by outcome */
async function multiPick(page: Page, scope: Locator, label: string, options: string[]) {
  const select = scope.getByLabel(label, { exact: true });
  const box = select.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " ant-select ")][1]');
  for (const option of options) {
    await expect(async () => {
      if (!(await box.textContent())?.includes(option)) {
        await select.click({ timeout: 2000 });
        await page.locator('.ant-select-dropdown:visible').last().getByTitle(option, { exact: true }).click({ timeout: 2000 });
      }
      await expect(box).toContainText(option, { timeout: 1000 });
    }).toPass({ timeout: 15000 });
  }
  await page.keyboard.press('Escape');
  await expect(page.locator('.ant-select-dropdown:visible')).toHaveCount(0);
}

/** 按完整标签选单个下拉项，按结果确认（“行业”是“细分行业”的一部分）/ pick by exact label, confirmed by outcome ("行业" is part of "细分行业") */
async function pick(page: Page, scope: Locator, label: string, option: string) {
  const select = scope.getByLabel(label, { exact: true });
  const box = select.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " ant-select ")][1]');
  await expect(async () => {
    if (!(await box.textContent())?.includes(option)) {
      await select.click({ timeout: 2000 });
      await page.locator('.ant-select-dropdown:visible').last().getByTitle(option, { exact: true }).click({ timeout: 2000 });
    }
    await expect(box).toContainText(option, { timeout: 1000 });
  }).toPass({ timeout: 15000 });
}

/** 打开下拉，读取可见的选项 / open a select and read its visible options */
async function optionsOf(page: Page, scope: Locator, label: string): Promise<string[]> {
  await scope.getByLabel(label, { exact: true }).click();
  const dropdown = page.locator('.ant-select-dropdown:visible').last();
  await expect(dropdown.locator('.ant-select-item-option').first()).toBeVisible();
  const items = await dropdown.locator('.ant-select-item-option').allTextContents();
  await page.keyboard.press('Escape');
  await expect(page.locator('.ant-select-dropdown:visible')).toHaveCount(0);
  return items;
}

test('字段依赖：行业 → 细分行业 / industry → sub-industry', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const field = await api(page, 'POST', '/api/custom-fields', { entity: 'ACCOUNT', label: 'E2E 细分行业', type: 'PICKLIST', options: ['汽车零部件', '机床', '软件', '硬件'] });
  let depId: string | null = null;
  try {
    await nav(page, '字段依赖');
    await page.getByRole('radio', { name: '客户' }).check({ force: true });
    await page.getByTestId('dependency-new').click();
    const dialog = page.getByRole('dialog', { name: '新建字段依赖' });
    await pick(page, dialog, '父字段', '行业');
    await pick(page, dialog, '子字段（自定义下拉）', 'E2E 细分行业');
    await multiPick(page, dialog, '可选项 制造业', ['汽车零部件', '机床']);
    await multiPick(page, dialog, '可选项 信息技术', ['软件']);
    await dialog.getByRole('button', { name: SAVE }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('row', { name: /E2E 细分行业/ })).toContainText('制造业 → 汽车零部件机床');
    depId = (await api(page, 'GET', '/api/field-dependencies?entity=ACCOUNT')).items.find((d: { childField: string }) => d.childField === `custom.${field.key}`).id;

    await nav(page, '客户');
    await page.getByRole('button', { name: '新增客户' }).click();
    const form = page.getByRole('dialog', { name: '新增客户' });
    // 未选行业：不限制 / no industry: no restriction
    expect(await optionsOf(page, form, 'E2E 细分行业')).toEqual(['汽车零部件', '机床', '软件', '硬件']);
    await pick(page, form, '行业', '制造业');
    expect(await optionsOf(page, form, 'E2E 细分行业')).toEqual(['汽车零部件', '机床']);
    await pick(page, form, 'E2E 细分行业', '机床');
    // 改为信息技术：已选的“机床”被清空，选项随之变化 / switching to IT clears 机床 and changes the options
    await pick(page, form, '行业', '信息技术');
    await expect(form.getByLabel('E2E 细分行业', { exact: true }).locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " ant-select ")][1]')).not.toContainText('机床');
    expect(await optionsOf(page, form, 'E2E 细分行业')).toEqual(['软件']);
    await form.getByRole('button', { name: /取\s*消/ }).click();
  } finally {
    if (depId) await api(page, 'DELETE', `/api/field-dependencies/${depId}`);
    await api(page, 'DELETE', `/api/custom-fields/${field.id}`);
  }
});
