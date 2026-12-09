/**
 * 更多字段类型 端到端（第一轮界面功能，第三轮回归）：管理员在“自定义字段”中新建线索自动编号字段（前缀、起始号码、位数，
 * 没有“必填”），列表显示下一个号码；新增线索表单中没有自动编号，多选下拉选两项、货币填写金额后保存；线索详情显示生成的
 * 编号、按选项顺序的多选值与格式化的金额。结束时删除新建的字段。只在 E2E 测试组织中操作。
 * More field types end to end: the admin creates a lead auto-number field (prefix, start, digits; no "required") and
 * the list shows the next number; the new-lead form has no auto-number input, two multi-select values and a currency
 * amount are saved; the lead detail shows the generated number, the values in option order and the formatted amount.
 * The fields are deleted afterwards.
 */
import { expect, test, type Page } from '@playwright/test';
import { dropdownsClosed, nav, searchPick, signIn } from './helpers';

const SAVE = /保\s*存/;

/** 用当前会话调用接口 / call the API with the current session */
async function api(page: Page, method: 'GET' | 'POST' | 'DELETE', path: string, data?: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok()).toBe(true);
  return res.status() === 204 ? null : res.json();
}

test('自动编号、多选与货币字段 / auto-number, multi-select and currency fields', async ({ page }) => {
  test.setTimeout(150_000);
  await signIn(page);
  const tag = Date.now().toString(36);
  const prefix = `E${tag}-`;
  const created: string[] = [];
  try {
    const multi = await api(page, 'POST', '/api/custom-fields', { entity: 'LEAD', label: `E2E 行业 ${tag}`, type: 'MULTI_PICKLIST', options: ['制造', '零售', '金融'] });
    created.push(multi.id);
    const money = await api(page, 'POST', '/api/custom-fields', { entity: 'LEAD', label: `E2E 预算 ${tag}`, type: 'CURRENCY' });
    created.push(money.id);

    // 在界面中新建自动编号字段 / create the auto-number field in the UI
    await nav(page, '自定义字段');
    await page.locator('.ant-segmented').getByText('线索', { exact: true }).click();
    await page.getByTestId('custom-field-new').click();
    const dialog = page.getByRole('dialog', { name: '新建字段' });
    await dialog.getByLabel('字段名称').fill(`E2E 线索编号 ${tag}`);
    // 类型较多（虚拟列表），输入后选择 / many types (virtual list): type, then pick
    await searchPick(page, dialog, '类型', '自动编号');
    await expect(dialog.getByLabel('必填')).toHaveCount(0);
    await dialog.getByLabel('前缀', { exact: true }).fill(prefix);
    await dialog.getByLabel('起始号码', { exact: true }).fill('7');
    await dialog.getByLabel('位数', { exact: true }).fill('3');
    await dialog.getByRole('button', { name: SAVE }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('row', { name: new RegExp(`E2E 线索编号 ${tag}`) })).toContainText(`自动编号（下一个：${prefix}007）`);
    const auto = ((await api(page, 'GET', '/api/custom-fields?entity=LEAD')).items as { id: string; key: string; label: string }[]).find((f) => f.label === `E2E 线索编号 ${tag}`)!;
    created.push(auto.id);

    // 新增线索：没有自动编号输入；多选两项、填写金额 / new lead: no auto-number input; two values and an amount
    await page.goto('/leads');
    await page.getByRole('button', { name: '新增线索' }).click();
    const form = page.getByRole('dialog', { name: '新增线索' });
    await form.getByLabel('姓名').fill(`E2E 字段类型线索 ${tag}`);
    await expect(form.getByTestId('custom-field-items')).not.toContainText(`E2E 线索编号 ${tag}`);
    const select = form.getByLabel(`E2E 行业 ${tag}`, { exact: true });
    const box = select.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " ant-select ")][1]');
    await expect(async () => {
      for (const option of ['零售', '制造']) {
        if ((await box.locator('.ant-select-selection-item', { hasText: option }).count()) === 0) {
          if ((await page.locator('.ant-select-dropdown:visible').count()) === 0) await select.click({ timeout: 2000 });
          await page.locator('.ant-select-dropdown:visible').last().getByTitle(option, { exact: true }).click({ timeout: 2000 });
        }
      }
      await expect(box.locator('.ant-select-selection-item')).toHaveCount(2, { timeout: 1000 });
    }).toPass({ timeout: 15000 });
    await page.keyboard.press('Escape');
    await dropdownsClosed(page);
    await form.getByLabel(`E2E 预算 ${tag}`, { exact: true }).fill('1234.5');
    await form.getByRole('button', { name: SAVE }).click();
    await expect(form).toBeHidden();

    // 保存的值：编号由系统生成，多选按选项顺序 / stored values: generated number, options in order
    const found = (await api(page, 'GET', `/api/leads?q=${encodeURIComponent(`E2E 字段类型线索 ${tag}`)}`)).items as { id: string; custom: Record<string, unknown> }[];
    expect(found).toHaveLength(1);
    expect(found[0]!.custom).toEqual({ [auto.key]: `${prefix}007`, [multi.key]: ['制造', '零售'], [money.key]: '1234.50' });

    // 详情显示 / the detail
    await page.goto(`/leads?id=${found[0]!.id}`);
    const values = page.getByTestId('custom-field-values');
    const valueOf = (label: string) => values.locator('.ant-descriptions-item-label', { hasText: label }).locator('xpath=following-sibling::*[1]');
    await expect(valueOf(`E2E 线索编号 ${tag}`)).toHaveText(`${prefix}007`);
    await expect(valueOf(`E2E 行业 ${tag}`)).toHaveText('制造、零售');
    await expect(valueOf(`E2E 预算 ${tag}`)).toContainText('1,234.50');
  } finally {
    for (const id of created) await api(page, 'DELETE', `/api/custom-fields/${id}`);
  }
});
