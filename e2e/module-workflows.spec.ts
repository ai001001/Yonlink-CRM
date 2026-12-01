/**
 * 自定义模块工作流 端到端（第一轮界面功能，第三轮回归）：经理在工作流规则页看到【演示】合同的演示规则 → 新建以【演示】合同
 * 为对象的规则，触发时机里没有“无跟进”、动作里没有“加标签” → 合同类型变化且已盖章时通知负责人 → 修改合同记录后收到通知，
 * 通知链接打开模块页的该记录。结束时停用新建的规则并删除测试记录，避免影响其他用例。
 * Custom module workflows end to end; disables its rule and deletes its record afterwards.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { DEMO_MODULE_WORKFLOW } from '../prisma/demo-data';
import { nav } from './helpers';

const SAVE = /保\s*存/;

/** 演示账号登录 / demo sign-in */
async function demoSignIn(page: Page, name: string) {
  await page.goto('/login');
  await page.getByTestId('demo-accounts').getByRole('button', { name: `登录 ${name}` }).click();
  await expect(page.getByTestId('user-menu')).toContainText(name);
}

/** 用当前登录令牌调用 API / call the API with the current session */
async function api(page: Page, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, data?: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok()).toBe(true);
  return res.status() === 204 ? null : res.json();
}

/**
 * 在弹窗内按标签选择下拉选项，按结果确认（下拉框显示该选项）。
 * Pick an option in a dialog select by label and confirm by outcome (the select shows it).
 */
async function pick(page: Page, scope: Locator, label: string, option: string) {
  const select = scope.getByLabel(label, { exact: true });
  const box = select.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " ant-select ")][1]');
  await expect(async () => {
    if (!(await box.textContent())?.includes(option)) {
      await select.click({ timeout: 2000 });
      await page.locator('.ant-select-dropdown:visible').getByTitle(option, { exact: true }).click({ timeout: 2000 });
    }
    await expect(box).toContainText(option, { timeout: 1000 });
  }).toPass({ timeout: 15000 });
}

test('经理：新建自定义模块的工作流规则并触发 / manager: a custom module workflow rule fires', async ({ page }) => {
  test.setTimeout(150_000);
  await demoSignIn(page, '郑经理');
  await nav(page, '工作流规则');
  await expect(page.getByRole('row', { name: new RegExp(DEMO_MODULE_WORKFLOW.name) })).toContainText(DEMO_MODULE_WORKFLOW.module);
  await expect(page.getByRole('row', { name: new RegExp(DEMO_MODULE_WORKFLOW.name) })).toContainText('合同金额 ≥ 300000');

  await page.getByRole('button', { name: '新建工作流规则' }).click();
  const dialog = page.getByRole('dialog', { name: '新建工作流规则' });
  await dialog.getByLabel('规则名称').fill('E2E 合同类型变化');
  await pick(page, dialog, '对象', DEMO_MODULE_WORKFLOW.module);
  // 自定义模块没有“无跟进”触发，也没有“加标签”动作 / no inactivity trigger and no tag action for custom modules
  await dialog.getByLabel('触发时机').click();
  await expect(page.locator('.ant-select-dropdown:visible').getByTitle('无跟进（定时）', { exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await dialog.getByLabel('动作类型 1').click();
  await expect(page.locator('.ant-select-dropdown:visible').getByTitle('加标签', { exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await pick(page, dialog, '触发时机', '指定字段变化时');
  await pick(page, dialog, '变化的字段', '合同类型');
  await dialog.getByTestId('workflow-add-condition').click();
  await pick(page, dialog, '字段 1', '已盖章');
  await pick(page, dialog, '值 1', '是');
  await dialog.getByLabel('提醒内容 1', { exact: true }).fill('E2E 合同类型变化');
  await dialog.getByRole('button', { name: SAVE }).click();
  await expect(dialog).toBeHidden();
  const row = page.getByRole('row', { name: /E2E 合同类型变化/ });
  await expect(row).toContainText(DEMO_MODULE_WORKFLOW.module);
  await expect(row).toContainText('合同类型变化时');
  await expect(row).toContainText('已盖章 等于 是');

  const rule = (await api(page, 'GET', '/api/workflows?entity=CUSTOM')).items.find((r: { name: string }) => r.name === 'E2E 合同类型变化');
  const mod = await api(page, 'GET', `/api/custom-modules/${rule.moduleId}`);
  const field = (label: string) => mod.fields.find((f: { label: string }) => f.label === label);
  const kind = field('合同类型');
  let recordId: string | null = null;
  try {
    const me = await api(page, 'GET', '/api/auth/me');
    const rec = await api(page, 'POST', '/api/custom-records', { moduleId: mod.id, name: 'E2E 工作流合同', ownerId: me.id, custom: { [field('合同金额').key]: '1000', [kind.key]: kind.options[0], [field('已盖章').key]: true } });
    recordId = rec.id;
    await api(page, 'PATCH', `/api/custom-records/${rec.id}`, { custom: { [field('合同金额').key]: '1000', [kind.key]: kind.options[1], [field('已盖章').key]: true } });
    // 通知中心：点击通知打开模块页的该记录 / the notification opens the record on the module page
    await page.goto('/notifications');
    await page.getByText('E2E 合同类型变化 · E2E 工作流合同').first().click();
    await expect(page).toHaveURL(new RegExp(`/modules/?\\?m=${mod.id}&id=${rec.id}`));
    await expect(page.getByRole('dialog')).toContainText('E2E 工作流合同');
  } finally {
    await api(page, 'PATCH', `/api/workflows/${rule.id}`, { isActive: false });
    if (recordId) await api(page, 'DELETE', `/api/custom-records/${recordId}`);
  }
});
