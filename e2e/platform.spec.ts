/**
 * 平台管理后台 端到端：开通脚本建立专用的平台运营组织与平台管理员 → 首次登录改密 → 菜单中有“平台管理” → 公司列表 →
 * 生成邀请码（只显示一次）→ 用它注册一家临时公司 → 停用（须填原因）再启用这家临时公司 → 设置到期日（已到期不能登录；
 * 临近到期时该公司管理员看到提醒）。不停用其他用例使用的公司。
 * Platform console end to end, using a dedicated platform org and a throwaway company only.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { changeInitialPassword, nav, verificationToken } from './helpers';

test('平台管理员查看公司、发邀请码、停用与启用公司 / the platform admin reviews companies, issues codes, disables and enables', async ({ page }) => {
  test.setTimeout(240_000);
  const stamp = Date.now();
  const email = `e2e-platform-${stamp}@yonlink.test`;
  const dir = mkdtempSync(join(tmpdir(), 'e2e-platform-'));
  let initial: string;
  try {
    const plan = join(dir, 'plan.json');
    const out = join(dir, 'cred.txt');
    writeFileSync(plan, JSON.stringify({ organization: `E2E 平台运营 ${stamp}`, platform: true, users: [{ name: 'E2E 平台管理员', email, role: 'ADMIN', title: '平台管理员', reportsTo: null }] }));
    execFileSync('npx', ['tsx', 'scripts/org-setup.ts'], { env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL, ORG_PLAN: plan, CREDENTIALS_OUT: out } });
    // 测试专用账号的随机初始密码（只在本用例中使用）/ the test-only account's random initial password
    initial = readFileSync(out, 'utf8').trim().split('\n').at(-1)!.split('\t')[3]!;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  await page.goto('/login');
  await page.getByLabel('邮箱').fill(email);
  await page.getByLabel('密码').fill(initial);
  await page.getByRole('button', { name: /^登\s*录$/ }).click();
  await changeInitialPassword(page, initial, 'E2e-Platform-Pass-1');

  await nav(page, '平台管理');
  const root = page.getByTestId('platform');
  await expect(root.getByTestId('platform-orgs')).toContainText('E2E 测试组织');
  await expect(root.getByTestId('platform-orgs')).toContainText('平台运营');

  // 生成邀请码：只显示一次 / issue a code, shown once
  await root.getByRole('tab', { name: '邀请码' }).click();
  await root.getByRole('button', { name: '生成邀请码' }).click();
  const dialog = page.getByRole('dialog', { name: '生成邀请码' });
  await dialog.getByLabel('备注').fill(`E2E 买家 ${stamp}`);
  await dialog.getByRole('button', { name: '生 成' }).or(dialog.getByRole('button', { name: '生成' })).first().click();
  const code = (await dialog.getByTestId('invite-code').innerText()).trim();
  expect(code).toMatch(/^[A-Za-z0-9_-]{20}$/);
  await dialog.getByRole('button', { name: /关\s*闭/ }).first().click();
  await expect(root.getByTestId('platform-invites')).toContainText(`E2E 买家 ${stamp}`);
  await expect(root.getByTestId('platform-invites')).not.toContainText(code);

  // 用邀请码注册一家临时公司 / register a throwaway company with it
  const company = `E2E 临时公司 ${stamp}`;
  const reg = await page.request.post('/api/auth/register', { data: { inviteCode: code, organization: company, name: '临时', email: `e2e-throwaway-${stamp}@yonlink.test`, password: 'E2e-Throwaway-01' } });
  expect(reg.status()).toBe(201);
  // 临时公司负责人先验证邮箱 / the throwaway owner verifies the email first
  expect((await page.request.post('/api/auth/verify-email', { data: { token: await verificationToken(`e2e-throwaway-${stamp}@yonlink.test`) } })).status()).toBe(200);

  // 停用（须填原因）再启用 / disable with a reason, then enable
  await page.reload();
  await expect(root.getByTestId('platform-orgs')).toBeVisible();
  const row = root.getByTestId('platform-orgs').locator('tr').filter({ hasText: company });
  await row.getByRole('button', { name: /停\s*用/ }).click();
  const off = page.getByRole('dialog', { name: `停用“${company}”` });
  await off.getByLabel('停用原因').fill('E2E 测试停用');
  await off.getByRole('button', { name: /停\s*用/ }).click();
  await expect(row).toContainText('已停用');
  await expect(row).toContainText('E2E 测试停用');
  const blocked = await page.request.post('/api/auth/login', { data: { email: `e2e-throwaway-${stamp}@yonlink.test`, password: 'E2e-Throwaway-01' } });
  expect(blocked.status()).toBe(403);
  await row.getByRole('button', { name: /启\s*用/ }).click();
  await page.getByRole('button', { name: /确\s*定|OK/ }).last().click();
  await expect(row).toContainText('正常');
  const back = await page.request.post('/api/auth/login', { data: { email: `e2e-throwaway-${stamp}@yonlink.test`, password: 'E2e-Throwaway-01' } });
  expect(back.status()).toBe(200);

  // 到期日：设为昨天 → 已到期、不能登录 / expiry: yesterday → expired, no sign-in
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  await row.getByRole('button', { name: '到期日' }).click();
  const exp = page.getByRole('dialog', { name: `“${company}”的到期日` });
  await exp.locator('.ant-picker input').fill(yesterday);
  await exp.locator('.ant-picker input').press('Enter');
  await exp.getByRole('button', { name: /保\s*存/ }).click();
  await expect(row).toContainText('已到期');
  const expired = await page.request.post('/api/auth/login', { data: { email: `e2e-throwaway-${stamp}@yonlink.test`, password: 'E2e-Throwaway-01' } });
  expect(expired.status()).toBe(403);
  expect((await expired.json()).error.details).toEqual({ organization: ['expired'] });
  // 改为 5 天后：剩余天数标签；该公司管理员登录后看到提醒 / five days ahead: the days-left tag; the company admin sees the reminder
  const soon = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
  await row.getByRole('button', { name: '到期日' }).click();
  await exp.locator('.ant-picker input').fill(soon);
  await exp.locator('.ant-picker input').press('Enter');
  await exp.getByRole('button', { name: /保\s*存/ }).click();
  await expect(row).toContainText(/剩 \d+ 天/);
  const ctx = await page.context().browser()!.newContext({ baseURL: test.info().project.use.baseURL });
  const owner = await ctx.newPage();
  await owner.goto('/login');
  await owner.getByLabel('邮箱').fill(`e2e-throwaway-${stamp}@yonlink.test`);
  await owner.getByLabel('密码').fill('E2e-Throwaway-01');
  await owner.getByRole('button', { name: /^登\s*录$/ }).click();
  await expect(owner.getByTestId('expiry-notice')).toContainText('到期');
  await ctx.close();
});
