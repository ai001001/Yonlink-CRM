/**
 * 邮件框架 端到端（第一轮界面功能，第三轮回归）：经理在“邮件模板”页新建模板；在线索整页的“邮件”
 * 页签选择模板发送，列表显示“排队中”；运行真实的投递脚本 scripts/email-sweep.ts 后，模拟 SMTP 收到邮件（收件人、
 * 合并后的主题），列表显示“已发送”，状态接口显示已配置与今日已发 1 封。结束时删除模板。
 * SMTP 由本用例在 127.0.0.1:3125 启动的本地模拟服务提供（只在测试中使用）。
 * Email framework end to end; SMTP is a local mock on 127.0.0.1:3125 started by this spec (tests only).
 */
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test, type Page } from '@playwright/test';
import { E2E_EMAIL_ENV } from '../playwright.config';
import { startSmtpMock, type SmtpMock } from '../tests/email/smtp-mock';
import { nav } from './helpers';

let smtp: SmtpMock;

test.beforeAll(async () => {
  smtp = await startSmtpMock(Number(E2E_EMAIL_ENV.SMTP_PORT));
});
test.afterAll(async () => {
  await smtp.close();
});

/** 演示账号登录 / demo sign-in */
async function demoSignIn(page: Page, name: string) {
  await page.goto('/login');
  await page.getByTestId('demo-accounts').getByRole('button', { name: `登录 ${name}` }).click();
  await expect(page.getByTestId('user-menu')).toContainText(name);
}

/** 用当前会话调用接口 / call the API with the current session */
async function api(page: Page, method: 'GET' | 'POST' | 'DELETE', path: string, data?: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok()).toBe(true);
  return res.status() === 204 ? null : res.json();
}

test('经理：新建邮件模板，从线索发送并投递 / manager: template, send from a lead, deliver', async ({ page }) => {
  test.setTimeout(120_000);
  await demoSignIn(page, '郑经理');
  let templateId: string | null = null;
  try {
    await nav(page, '邮件模板');
    await page.getByTestId('template-new').click();
    const dialog = page.getByRole('dialog', { name: '新建模板' });
    await dialog.getByLabel('模板名称').fill('E2E 首次联系');
    await dialog.getByLabel('主题').fill('{{name}}，您好');
    await dialog.getByLabel('正文').fill('您好 {{name}}，我是 {{sender}}。');
    await dialog.getByRole('button', { name: /保\s*存/ }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('row', { name: /E2E 首次联系/ })).toBeVisible();
    templateId = (await api(page, 'GET', '/api/email/templates')).items.find((x: { name: string }) => x.name === 'E2E 首次联系').id;

    const lead = await api(page, 'POST', '/api/leads', { name: 'E2E 邮件线索', email: 'e2e-lead@example.test' });
    await page.goto(`/leads/view?id=${lead.id}`);
    await page.getByRole('tab', { name: '邮件' }).click();
    await page.getByTestId('email-compose').click();
    const compose = page.getByRole('dialog', { name: '发送邮件' });
    await expect(compose.getByLabel('收件人')).toHaveValue('e2e-lead@example.test');
    // 按结果确认选中了模板（下拉展开动画期间的点击可能落空）/ confirm by outcome that the template is chosen (clicks during the opening animation can miss)
    await expect(async () => {
      if ((await compose.getByLabel('主题').inputValue()) !== '{{name}}，您好') {
        await compose.getByLabel('模板').click({ timeout: 2000 });
        await page.locator('.ant-select-dropdown:visible').getByTitle('E2E 首次联系', { exact: true }).click({ timeout: 2000 });
      }
      await expect(compose.getByLabel('主题')).toHaveValue('{{name}}，您好', { timeout: 1000 });
    }).toPass({ timeout: 15000 });
    await compose.getByRole('button', { name: /发\s*送/ }).click();
    await expect(page.getByText('已加入发送队列')).toBeVisible();
    const panel = page.getByTestId('email-panel');
    await expect(panel.getByRole('row', { name: /e\*\*\*@example\.test/ })).toContainText('排队中');
    await expect(panel).toContainText('E2E 首次联系');

    // 运行真实的投递脚本；必须异步执行，否则模拟 SMTP（在本进程中）无法应答 / run the real delivery script asynchronously so the in-process mock SMTP can answer
    await promisify(exec)('npx tsx scripts/email-sweep.ts', { env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL ?? '', ...E2E_EMAIL_ENV }, timeout: 60_000 });
    expect(smtp.received).toHaveLength(1);
    expect(smtp.received[0]!.to).toEqual(['e2e-lead@example.test']);
    expect(smtp.received[0]!.from).toBe('crm@e2e.test');
    expect(smtp.received[0]!.data).toMatch(/^Subject: =\?UTF-8\?/m);
    await page.reload();
    await page.getByRole('tab', { name: '邮件' }).click();
    await expect(page.getByTestId('email-panel').getByRole('row', { name: /e\*\*\*@example\.test/ })).toContainText('已发送');

    // 经理没有集成页权限：通过接口确认状态 / managers have no integrations page: check the status through the API
    expect(await api(page, 'GET', '/api/email/status')).toMatchObject({ configured: true, from: 'crm@e2e.test', sentToday: 1 });
  } finally {
    if (templateId) await api(page, 'DELETE', `/api/email/templates/${templateId}`);
  }
});
