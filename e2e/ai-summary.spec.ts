/**
 * AI 智能摘要 端到端（第一轮界面功能，第三轮回归）：管理员在集成页看到模型服务已配置，开启 AI 并设每日上限；
 * 在线索整页点“AI 摘要”，弹窗按纯文本显示结果（HTML 原样显示，不被渲染），并显示今日用量；关闭后按钮消失。
 * 模型服务由本用例在 127.0.0.1:3199 启动的本地 HTTP 服务模拟（只在测试中使用）。结束时关闭 AI。
 * AI summaries end to end; the model service is a local HTTP server on 127.0.0.1:3199 started by this spec (tests
 * only). AI is switched off at the end.
 */
import { createServer, type Server } from 'node:http';
import { expect, test, type Page } from '@playwright/test';
import { nav } from './helpers';

const SUMMARY = '<b>重点</b> 客户关注交期，建议本周安排报价。';
let server: Server;
let requests = 0;

test.beforeAll(async () => {
  server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      requests += 1;
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: SUMMARY } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(3199, '127.0.0.1', resolve));
});
test.afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

/** 演示账号登录 / demo sign-in */
async function demoSignIn(page: Page, name: string) {
  await page.goto('/login');
  await page.getByTestId('demo-accounts').getByRole('button', { name: `登录 ${name}` }).click();
  await expect(page.getByTestId('user-menu')).toContainText(name);
}

/** 用当前会话调用接口 / call the API with the current session */
async function api(page: Page, method: 'GET' | 'PUT', path: string, data?: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok()).toBe(true);
  return res.json();
}

test('管理员：开启 AI，在线索整页生成摘要 / admin enables AI and summarizes a lead', async ({ page }) => {
  test.setTimeout(90_000);
  await demoSignIn(page, '林管理');
  try {
    await nav(page, '集成');
    const card = page.getByTestId('ai-settings');
    await expect(card).toContainText('已配置');
    await expect(card).toContainText('e2e-test-model');
    await card.getByLabel('启用 AI 助手').click();
    await card.getByLabel('每人每日次数上限').fill('5');
    await card.getByTestId('ai-save').click();
    await expect(page.getByText('保存成功')).toBeVisible();
    await expect(card).toContainText('今日已用 0 / 5 次');

    const lead = (await api(page, 'GET', '/api/leads?pageSize=1')).items[0];
    await page.goto(`/leads/view?id=${lead.id}`);
    await page.getByTestId('ai-summary').click();
    const dialog = page.getByRole('dialog', { name: 'AI 摘要' });
    // 纯文本显示：HTML 标签原样出现 / plain text: the HTML tags appear literally
    await expect(dialog.getByTestId('ai-summary-text')).toHaveText(SUMMARY);
    await expect(dialog.locator('b')).toHaveCount(0);
    await expect(dialog).toContainText('今日已用 1 / 5 次');
    expect(requests).toBe(1);
    await page.keyboard.press('Escape');

    // 关闭后按钮消失 / the button disappears once switched off
    await api(page, 'PUT', '/api/ai/settings', { enabled: false, dailyLimit: 5 });
    await page.reload();
    await expect(page.getByTestId('record-title')).toBeVisible();
    await expect(page.getByTestId('ai-summary')).toHaveCount(0);
  } finally {
    await api(page, 'PUT', '/api/ai/settings', { enabled: false, dailyLimit: 20 });
  }
});
