/**
 * 商机赢单预测 端到端（第一轮界面功能，第三轮回归）：经理打开进行中的演示商机整页，摘要中有“赢单预测 N%”标签；
 * “赢单预测”页签显示与接口一致的可能性、样本说明与影响因素；已赢单的商机页签显示不再预测。只读查看，不改数据。
 * Deal win prediction end to end: read-only checks on demo deals.
 */
import { expect, test, type Page } from '@playwright/test';

/** 演示账号登录 / demo sign-in */
async function demoSignIn(page: Page, name: string) {
  await page.goto('/login');
  await page.getByTestId('demo-accounts').getByRole('button', { name: `登录 ${name}` }).click();
  await expect(page.getByTestId('user-menu')).toContainText(name);
}

/** 用当前会话调用接口 / call the API with the current session */
async function api(page: Page, path: string) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { headers: { Authorization: `Bearer ${token}` } });
  expect(res.ok()).toBe(true);
  return res.json();
}

test('经理：查看商机的赢单预测 / manager views deal win predictions', async ({ page }) => {
  await demoSignIn(page, '郑经理');
  const list = (await api(page, '/api/deals?pageSize=100')).items as { id: string; stage: string }[];
  const open = list.find((d) => !['CLOSED_WON', 'CLOSED_LOST'].includes(d.stage))!;
  const won = list.find((d) => d.stage === 'CLOSED_WON')!;
  const p = await api(page, `/api/deals/${open.id}/prediction`);
  expect(p.status).toBe('ok');

  await page.goto(`/deals/view?id=${open.id}`);
  await expect(page.getByTestId('prediction-tag')).toContainText(`赢单预测 ${p.probability}%`);
  await page.getByRole('tab', { name: '赢单预测' }).click();
  const panel = page.getByTestId('prediction-panel');
  await expect(panel).toContainText(`${p.probability}%`);
  await expect(panel).toContainText(`最近两年已结束 ${p.closed} 个，其中赢单 ${p.won} 个`);
  await expect(panel.getByTestId('prediction-factor')).toHaveCount(p.factors.length);
  await expect(panel.getByTestId('prediction-risk')).toHaveCount(p.risks.length);
  await expect(panel).toContainText('不使用 AI 模型');

  await page.goto(`/deals/view?id=${won.id}`);
  await expect(page.getByTestId('record-title')).toBeVisible();
  await expect(page.getByTestId('prediction-tag')).toHaveCount(0);
  await page.getByRole('tab', { name: '赢单预测' }).click();
  await expect(page.getByText('商机已赢单，不再预测')).toBeVisible();
});
