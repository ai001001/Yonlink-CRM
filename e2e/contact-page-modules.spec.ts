/**
 * 联系人整页 + 自定义模块报表 端到端（第一轮界面功能，第三轮回归）：经理从联系人抽屉进入整页，直接修改职位，时间线
 * 出现修改记录，商机与工单页签可见；经理运行共享的演示模块报表（图表与合计）；在报表构建器中选择自定义模块、按合同
 * 类型分组并预览（不保存）。用例修改的是自己新建的客户与联系人，不改演示数据。
 * Contact full page + custom module reports end to end: drawer → full page, in-place edit, timeline and tabs; the shared
 * demo module report; building and previewing a module report (not saved).
 */
import { expect, test, type Page } from '@playwright/test';
import { DEMO_MODULE_REPORT } from '../prisma/demo-data';
import { nav, selectOption } from './helpers';

/** 演示账号登录 / demo sign-in */
async function demoSignIn(page: Page, name: string) {
  await page.goto('/login');
  await page.getByTestId('demo-accounts').getByRole('button', { name: `登录 ${name}` }).click();
  await expect(page.getByTestId('user-menu')).toContainText(name);
}

/** 用当前会话调用接口 / call the API with the current session */
async function api(page: Page, method: 'GET' | 'POST', path: string, data?: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok()).toBe(true);
  return res.json();
}

/** 某字段所在的行 / the row of a field */
const fieldRow = (page: Page, label: string) => page.getByTestId('record-field').filter({ hasText: label }).first();

test('经理：联系人整页直接修改职位，时间线与页签 / manager edits a contact on its full page', async ({ page }) => {
  test.setTimeout(90_000);
  await demoSignIn(page, '郑经理');
  const me = await api(page, 'GET', '/api/auth/me');
  const acct = await api(page, 'POST', '/api/accounts', { name: 'E2E 联系人整页客户', ownerId: me.id });
  const contact = await api(page, 'POST', `/api/accounts/${acct.id}/contacts`, { name: 'E2E 整页联系人', title: '采购' });
  await page.goto(`/contacts?id=${contact.id}`);
  const drawer = page.getByRole('dialog', { name: /联系人详情/ });
  await drawer.getByTestId('open-full-page').click();
  await expect(page).toHaveURL(/\/contacts\/view\/?\?id=/);
  await expect(page.getByTestId('record-title')).toHaveText('E2E 整页联系人');
  await expect(fieldRow(page, '所属客户')).toContainText('E2E 联系人整页客户');

  await fieldRow(page, '职位').getByRole('button', { name: /编辑/ }).click();
  await page.getByRole('textbox', { name: '职位', exact: true }).fill('采购总监');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(fieldRow(page, '职位')).toContainText('采购总监');

  const timeline = page.getByTestId('record-timeline');
  await expect(timeline.getByTestId('timeline-item')).toHaveCount(2);
  await expect(timeline).toContainText('采购总监');

  await page.getByRole('tab', { name: '商机' }).click();
  await expect(page.getByTestId('contact-deals')).toBeVisible();
  await page.getByRole('tab', { name: '服务工单' }).click();
  await expect(page.getByTestId('contact-tickets')).toBeVisible();
});

test('经理：运行演示模块报表，并在构建器中预览模块报表 / manager runs and builds module reports', async ({ page }) => {
  test.setTimeout(90_000);
  await demoSignIn(page, '郑经理');
  await nav(page, '自定义报表');
  const row = page.getByRole('row', { name: new RegExp(DEMO_MODULE_REPORT.name) });
  await expect(row).toContainText(DEMO_MODULE_REPORT.module);
  await page.getByRole('link', { name: DEMO_MODULE_REPORT.name }).click();
  await expect(page.getByTestId('report-chart')).toBeVisible();
  const result = page.getByTestId('report-result');
  await expect(result).toContainText('合计 · 合同金额');
  await expect(result).toContainText('年度框架');

  await page.goto('/custom-reports');
  await page.getByTestId('report-new').click();
  const main = page.getByRole('main');
  await selectOption(page, main, '对象', DEMO_MODULE_REPORT.module);
  await selectOption(page, main, '分组', '合同类型');
  await page.getByTestId('report-preview').click();
  await expect(page.getByTestId('report-result')).toContainText('维修服务');
  await expect(page.getByTestId('report-result')).toContainText('合计');
});
