/**
 * 两步验证 端到端（第一轮界面功能，第三轮回归）：管理员新建测试用户；该用户在个人设置中启用两步验证（读取页面上的密钥计算验证码），
 * 看到 10 个恢复码；退出后用密码登录进入第二步，错误验证码提示，正确验证码登录成功；管理员在用户管理中看到“已启用”，
 * 打开“要求全员启用”时因本人未启用而被拒绝、开关保持关闭；IP 列表不含当前 IP（本地为 127.0.0.1）时不能保存。只在 E2E 测试组织中
 * 操作，账号为本用例新建的测试账号。
 * Two-step verification end to end on the E2E organization, with a test account created by this spec.
 */
import { expect, test, type Page } from '@playwright/test';
import { currentStep, totpAt } from '../src/server/mfa';
import { changeInitialPassword, signIn } from './helpers';

const EMAIL = 'e2e.mfa@yonlink.test';
const INITIAL = 'E2e-Mfa-Init-123';
const PASSWORD = 'E2e-Mfa-Pass-123';

/** 通过界面用邮箱密码登录（只到密码步骤）/ password step of the sign-in form */
async function passwordStep(page: Page) {
  await page.goto('/login');
  await page.getByLabel('邮箱').fill(EMAIL);
  await page.getByLabel('密码').fill(PASSWORD);
  await page.getByRole('button', { name: /^登\s*录$/ }).click();
}

test('用户启用两步验证并用验证码登录；管理员看到状态 / a user enables two-step and signs in with a code', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const admin = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.post('/api/admin/users', { headers: { Authorization: `Bearer ${admin}` }, data: { name: 'E2E 两步验证', email: EMAIL, role: 'SALES', password: INITIAL } });
  expect(res.ok(), await res.text()).toBe(true);

  // 该用户：个人设置中启用 / the user enables it in the profile
  const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const user = await ctx.newPage();
  // 首次登录：改掉管理员设置的初始密码 / first sign-in: replace the admin-set initial password
  await user.goto('/login');
  await user.getByLabel('邮箱').fill(EMAIL);
  await user.getByLabel('密码').fill(INITIAL);
  await user.getByRole('button', { name: /^登\s*录$/ }).click();
  await changeInitialPassword(user, INITIAL, PASSWORD);
  await user.goto('/profile');
  const card = user.getByTestId('mfa-card');
  await card.getByTestId('mfa-start').click();
  await expect(card.getByTestId('mfa-qr')).toBeVisible();
  const secret = (await card.getByTestId('mfa-secret').innerText()).trim();
  expect(secret).toMatch(/^[A-Z2-7]{32}$/);
  await card.getByTestId('mfa-code').fill(totpAt(secret, currentStep()));
  await card.getByTestId('mfa-confirm').click();
  const codes = user.getByTestId('mfa-recovery-codes');
  await expect(codes.locator('span')).toHaveCount(10);
  await user.getByTestId('mfa-done').click();
  await expect(card.getByTestId('mfa-status')).toHaveText('已启用');
  await expect(card).toContainText('剩余可用恢复码：10 个');

  // 退出后登录：第二步 / sign out, then the second step
  await user.getByTestId('user-menu').hover();
  await user.getByText('退出登录').click();
  await expect(user).toHaveURL(/\/login/);
  await passwordStep(user);
  const step = user.getByTestId('mfa-step');
  await expect(step).toBeVisible();
  const right = totpAt(secret, currentStep() + 1);
  await step.getByLabel('验证码').fill(right === '000000' ? '111111' : '000000');
  await step.getByRole('button', { name: /验证并登录/ }).click();
  await expect(user.getByText('验证码不正确或已使用过')).toBeVisible();
  await step.getByLabel('验证码').fill(right);
  await step.getByRole('button', { name: /验证并登录/ }).click();
  await expect(user.getByTestId('user-menu')).toBeVisible();
  await ctx.close();

  // 管理员：用户列表显示已启用；本人未启用时不能要求全员 / admin: the list shows it; requiring everyone needs the admin's own first
  await page.goto('/users');
  await expect(page.getByRole('row', { name: /^E2E 两步验证/ })).toContainText('已启用');
  const toggle = page.getByTestId('require-mfa');
  await toggle.click();
  await expect(page.getByText('请先在“个人设置”中为自己启用两步验证')).toBeVisible();
  await expect(toggle).not.toBeChecked();
  // 本地没有反向代理，Next.js 以连接地址 127.0.0.1 作为客户端 IP；不含当前 IP 的列表不能保存
  // locally there is no reverse proxy, so Next.js reports 127.0.0.1; a list without the current IP is refused
  await expect(page.getByTestId('security-settings')).toContainText('当前 IP：127.0.0.1');
  await page.getByTestId('allowed-ips').fill('203.0.113.0/24');
  await page.getByTestId('allowed-ips-save').click();
  await expect(page.getByText('列表必须包含当前 IP，否则保存后你将无法访问')).toBeVisible();
});
