/**
 * 自定义仪表盘 端到端（第一轮界面功能，第三轮回归）：管理员先保存一个自定义报表（接口），在“仪表盘”页新建仪表盘，添加报表组件与
 * 关键指标组件并保存，页面显示两个组件、关键指标为报表的记录数；编辑时调整顺序后保存，顺序随之变化；演示管理员林管理看到郑经理共享的
 * 【演示】仪表盘并可复制。只修改 E2E 测试组织的数据，演示组织中复制出的仪表盘在用例结束时删除。
 * Custom dashboards end to end: build a dashboard from a saved report (report and key figure), reorder components, and
 * copy the shared demo dashboard as the demo admin (the copy is removed afterwards).
 */
import { expect, test, type Page } from '@playwright/test';
import { DEMO_DASHBOARD } from '../prisma/demo-data';
import { nav, signIn } from './helpers';

const SAVE = /保\s*存/;

/** 演示账号登录 / demo sign-in */
async function demoSignIn(page: Page, name: string) {
  await page.goto('/login');
  await page.getByTestId('demo-accounts').getByRole('button', { name: `登录 ${name}` }).click();
  await expect(page.getByTestId('user-menu')).toContainText(name);
}

test('新建仪表盘并添加组件；复制共享的演示仪表盘 / build a dashboard; copy the shared demo dashboard', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const headers = { Authorization: `Bearer ${token}` };
  const leads = (await (await page.request.get('/api/leads?pageSize=1', { headers })).json()).total as number;
  const report = await page.request.post('/api/custom-reports', { headers, data: { name: 'E2E 线索名单', entity: 'LEAD', columns: ['name'], shared: false } });
  expect(report.ok(), await report.text()).toBe(true);

  await nav(page, '仪表盘');
  await page.getByTestId('dashboard-new').click();
  const dialog = page.getByRole('dialog', { name: '新建仪表盘' });
  await dialog.getByLabel('名称').fill('E2E 我的仪表盘');
  // 组件一：报表；组件二：关键指标（记录数）/ component one: the report; two: a key figure (record count)
  await dialog.getByTestId('component-add').click();
  await dialog.getByTestId('component-add').click();
  const rows = dialog.getByTestId('component-row');
  await expect(rows).toHaveCount(2);
  await rows.nth(1).getByLabel('类型').click();
  await page.locator('.ant-select-dropdown:visible').getByTitle('关键指标', { exact: true }).click();
  await rows.nth(1).getByLabel('标题（可选）').fill('线索数');
  await dialog.getByRole('button', { name: SAVE }).click();
  await expect(dialog).toBeHidden();
  const components = page.getByTestId('dashboard-component');
  await expect(components).toHaveCount(2);
  await expect(components.nth(0)).toContainText('E2E 线索名单');
  await expect(components.nth(1)).toContainText('线索数');
  await expect(components.nth(1).getByTestId('kpi-value')).toContainText(String(leads));

  // 调整顺序：关键指标上移 / reorder: move the key figure up
  await page.getByTestId('dashboard-edit').click();
  const edit = page.getByRole('dialog', { name: '编辑仪表盘' });
  await edit.getByTestId('component-row').nth(1).getByRole('button', { name: '上移' }).click();
  await edit.getByRole('button', { name: SAVE }).click();
  await expect(edit).toBeHidden();
  await expect(components.nth(0)).toContainText('线索数');

  // 演示管理员：郑经理共享的演示仪表盘可见并可复制 / the demo admin sees and copies the manager's shared demo dashboard
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const mgr = await ctx.newPage();
  await demoSignIn(mgr, '林管理');
  const mgrToken = await mgr.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  let copyId: string | undefined;
  try {
    await mgr.goto('/dashboards');
    await mgr.getByTestId('dashboard-select').click();
    await mgr.locator('.ant-select-dropdown:visible').getByTitle(new RegExp(DEMO_DASHBOARD.name)).click();
    await expect(mgr.getByTestId('dashboard-component')).toHaveCount(DEMO_DASHBOARD.components.length);
    await expect(mgr.getByTestId('dashboard-component').first()).toContainText('美元商机数');
    await mgr.getByTestId('dashboard-clone').click();
    await expect(mgr.getByText('已复制为你的仪表盘')).toBeVisible();
    await expect(mgr.getByTestId('dashboard-edit')).toBeVisible();
    const mine = (await (await mgr.request.get('/api/dashboards', { headers: { Authorization: `Bearer ${mgrToken}` } })).json()).items as { id: string; name: string; mine: boolean }[];
    copyId = mine.find((d) => d.mine && d.name.startsWith(DEMO_DASHBOARD.name))?.id;
    expect(copyId).toBeTruthy();
  } finally {
    if (copyId) await mgr.request.delete(`/api/dashboards/${copyId}`, { headers: { Authorization: `Bearer ${mgrToken}` } });
    await ctx.close();
  }
});
