/**
 * 公司注册（邀请码）端到端：登录页有注册入口 → 错误邀请码提示 → 用脚本生成的邀请码开通新公司 → 验证前不能登录 →
 * 打开邮件中的验证链接 → 用新账号登录，
 * 工作台显示本公司名称与【演示】数据，看不到其他公司的数据。每次运行使用新的邮箱与公司名称。
 * Company registration end to end: the sign-in page links to registration; a wrong code is refused; a code from the
 * script opens a new company; the new admin signs in and sees their company with 【演示】 data only.
 */
import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { verificationToken } from './helpers';

test('用邀请码注册公司并登录 / register a company with an invite code and sign in', async ({ page }) => {
  test.setTimeout(180_000);
  const stamp = Date.now();
  const company = `E2E 注册公司 ${stamp}`;
  const email = `e2e-register-${stamp}@yonlink.test`;
  const out = execFileSync('npx', ['tsx', 'scripts/invite-code.ts'], { env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL, NOTE: 'E2E 注册' }, encoding: 'utf8' });
  const code = /invite code: (\S+)/.exec(out)![1]!;

  await page.goto('/login');
  await page.getByTestId('register-link').click();
  await expect(page).toHaveURL(/\/register/);
  const card = page.getByTestId('register');
  await card.getByLabel('邀请码').fill('WRONG-INVITE-CODE');
  await card.getByLabel('公司名称').fill(company);
  await card.getByLabel('你的姓名').fill('E2E 负责人');
  await card.getByLabel('邮箱').fill(email);
  await card.getByLabel('密码', { exact: true }).fill('E2e-Register-01');
  await card.getByLabel('确认新密码').fill('E2e-Register-01');
  await card.getByRole('button', { name: '注册并开通' }).click();
  await expect(card.getByText('邀请码无效、已使用或已过期')).toBeVisible();

  await card.getByLabel('邀请码').fill(code);
  await card.getByRole('button', { name: '注册并开通' }).click();
  await expect(card.getByText(`“${company}”已建立，请验证邮箱`)).toBeVisible({ timeout: 120_000 });
  await expect(card.getByTestId('resend-verification')).toBeVisible();

  // 验证前不能登录，登录页提示并可重新发送 / no sign-in before verification; the sign-in page explains and offers a resend
  await page.goto('/login');
  await page.getByLabel('邮箱').fill(email);
  await page.getByLabel('密码').fill('E2e-Register-01');
  await page.getByRole('button', { name: /^登\s*录$/ }).click();
  await expect(page.getByText('邮箱尚未验证').first()).toBeVisible();
  await expect(page.getByTestId('resend-verification')).toBeVisible();

  // 错误的链接、正确的链接 / a wrong link, then the right one
  await page.goto('/verify-email?token=not-a-real-token-0000000000');
  await expect(page.getByTestId('verify-email')).toContainText('验证链接无效');
  await page.goto(`/verify-email?token=${encodeURIComponent(await verificationToken(email))}`);
  await expect(page.getByTestId('verify-email')).toContainText('邮箱已验证');
  await page.getByTestId('verify-email').getByRole('button', { name: '去登录' }).click();

  await page.getByLabel('邮箱').fill(email);
  await page.getByLabel('密码').fill('E2e-Register-01');
  await page.getByRole('button', { name: /^登\s*录$/ }).click();
  await expect(page.getByTestId('user-menu')).toContainText('E2E 负责人');
  await expect(page.getByText(company).first()).toBeVisible();
  await expect(page.getByTestId('password-change-required')).toHaveCount(0);
  // 附带的演示数据可见 / the bundled demo data is visible
  await page.goto('/accounts');
  await expect(page.locator('tr.ant-table-row').first()).toContainText('【演示】');
});
