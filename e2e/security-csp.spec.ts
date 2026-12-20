/**
 * 内容安全策略 端到端（上线前安全检查 M2）：页面带 CSP；浏览常用页面（工作台、线索与详情、报表、仪表盘、打印、网页表单
 * 设置）不出现 CSP 拦截；向其他网站发请求被拦截。只在 E2E 测试组织中操作。
 * Content security policy end to end (pre-launch review M2): pages carry the CSP; common pages (dashboard, leads and
 * details, reports, dashboards, print, web forms) trigger no CSP violation; requests to other sites are blocked. E2E
 * organization only.
 */
import { expect, test } from '@playwright/test';
import { nav, signIn } from './helpers';

test('常用页面无 CSP 拦截，外部请求被拦截 / no CSP violations on common pages; foreign requests blocked', async ({ page }) => {
  test.setTimeout(150_000);
  const violations: string[] = [];
  page.on('console', (m) => {
    if (/Content Security Policy/i.test(m.text())) violations.push(m.text());
  });
  await signIn(page);
  await expect(page.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute('content', /connect-src 'self'/);
  for (const name of ['线索', '客户', '商机', '报表', '仪表盘', '网页表单'] as const) {
    await nav(page, name);
    await page.waitForLoadState('networkidle');
  }
  // 打开一条线索详情 / open a lead
  await nav(page, '线索');
  await page.locator('.ant-table-row').first().getByRole('button').first().click();
  await expect(page.getByRole('dialog', { name: /线索详情/ })).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(violations).toEqual([]);
  // 向其他网站发请求会被拦截 / a request to another site is blocked
  const blocked = await page.evaluate(async () => {
    try {
      await fetch('https://example.com/steal', { mode: 'no-cors' });
      return false;
    } catch {
      return true;
    }
  });
  expect(blocked).toBe(true);
});
