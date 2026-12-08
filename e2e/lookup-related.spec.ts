/**
 * 查找字段的相关列表 端到端（第一轮界面功能，第三轮回归）：商机的查找字段关联一个客户后，客户详情抽屉与整页详情都显示
 * “关联了这条记录的”，列出该商机并链接到商机页。结束时删除字段。只在 E2E 测试组织中操作。
 * Lookup related lists end to end: once a deal lookup links an account, the account drawer and full page list the deal
 * with a link. The field is deleted afterwards.
 */
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

/** 用当前会话调用接口 / call the API with the current session */
async function api(page: Page, method: 'GET' | 'POST' | 'DELETE', path: string, data?: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok()).toBe(true);
  return res.status() === 204 ? null : res.json();
}

test('客户详情显示关联它的商机 / the account detail lists the deals linking it', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const tag = Date.now().toString(36);
  const field = await api(page, 'POST', '/api/custom-fields', { entity: 'DEAL', label: `E2E 介绍客户 ${tag}`, type: 'LOOKUP', lookupEntity: 'ACCOUNT' });
  try {
    const target = await api(page, 'POST', '/api/accounts', { name: `E2E 被介绍客户 ${tag}` });
    const other = await api(page, 'POST', '/api/accounts', { name: `E2E 下单客户 ${tag}` });
    const deal = await api(page, 'POST', '/api/deals', { name: `E2E 介绍商机 ${tag}`, accountId: other.id, custom: { [field.key]: target.id } });

    // 详情抽屉 / the drawer
    await page.goto(`/accounts?id=${target.id}`);
    const section = page.locator('.ant-drawer:visible').getByTestId('lookup-related');
    await expect(section).toContainText('关联了这条记录的');
    await expect(section).toContainText(`商机 · E2E 介绍客户 ${tag}（1 条）`);
    await expect(section.getByRole('link', { name: `E2E 介绍商机 ${tag}` })).toHaveAttribute('href', new RegExp(`/deals\\?id=${deal.id}`));

    // 整页详情 / the full page
    await page.goto(`/accounts/view?id=${target.id}`);
    await expect(page.getByTestId('record-page').getByTestId('lookup-related')).toContainText(`E2E 介绍商机 ${tag}`);
  } finally {
    await api(page, 'DELETE', `/api/custom-fields/${field.id}`);
  }
});
