/**
 * 工单满意度 端到端（第一轮界面功能，第三轮回归）：经理为联系人开通门户并解决其工单；客户接受邀请后在门户工单页评 4 分并
 * 留言；经理在工单详情看到“客户评价”且没有录入按钮，在“满意度统计”中看到统计。结束时停用该联系人的门户。
 * 只在演示组织（测试库）中操作。
 * Ticket satisfaction end to end: a manager gives a contact portal access and resolves their ticket; the customer
 * accepts the invitation and rates it 4 with a comment; the manager sees the customer rating (no record button) and
 * the statistics. The contact's portal access is disabled at the end. Demo organization in the test database only.
 */
import { expect, test, type Page } from '@playwright/test';

const PW = 'E2E-portal-pass-2';

async function demoSignIn(page: Page, name: string) {
  await page.goto('/login');
  await page.getByTestId('demo-accounts').getByRole('button', { name: `登录 ${name}` }).click();
  await expect(page.getByTestId('user-menu')).toContainText(name);
}

async function api(page: Page, method: 'GET' | 'POST' | 'PATCH', path: string, data?: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok(), `${method} ${path}`).toBe(true);
  return res.json();
}

test('客户在门户评价已解决的工单 / a customer rates a resolved ticket in the portal', async ({ page, browser }) => {
  test.setTimeout(150_000);
  await demoSignIn(page, '郑经理');
  const tag = Date.now().toString(36);
  const account = (await api(page, 'GET', '/api/accounts?pageSize=1')).items[0];
  const contact = await api(page, 'POST', `/api/accounts/${account.id}/contacts`, { name: `E2E 评价客户 ${tag}`, email: `e2e-csat-${tag}@example.com` });
  try {
    const invite = await api(page, 'POST', `/api/contacts/${contact.id}/portal/invite`);
    const ticket = await api(page, 'POST', '/api/tickets', { subject: `E2E 满意度工单 ${tag}`, accountId: account.id, contactId: contact.id });
    await api(page, 'PATCH', `/api/tickets/${ticket.id}`, { status: 'RESOLVED', resolution: '已更换密封件' });

    // 客户：接受邀请并评价 / customer: accept and rate
    const ctx = await browser.newContext();
    const customer = await ctx.newPage();
    await customer.goto(`/portal/accept?token=${encodeURIComponent(invite.token)}`);
    await customer.getByLabel('新密码').fill(PW);
    await customer.getByLabel('确认密码').fill(PW);
    await customer.getByRole('button', { name: '设置密码并登录' }).click();
    await expect(customer.getByTestId('portal-user')).toContainText(`E2E 评价客户 ${tag}`);
    await customer.goto(`/portal/ticket?id=${ticket.id}`);
    const box = customer.getByTestId('portal-rating');
    await expect(box).toContainText('评价本次服务');
    await box.locator('.ant-rate-star').nth(3).click();
    await box.getByLabel('留言').fill(`E2E 留言 ${tag}`);
    await box.getByTestId('portal-rating-submit').click();
    await expect(customer.getByText('感谢您的评价')).toBeVisible();
    await expect(box.getByRole('button', { name: '修改评价' })).toBeVisible();
    await ctx.close();

    // 经理：详情与统计 / manager: detail and statistics
    await page.goto(`/tickets?id=${ticket.id}`);
    const rating = page.locator('.ant-drawer:visible').getByTestId('ticket-rating');
    await expect(rating).toContainText('客户评价');
    await expect(rating).toContainText(`E2E 留言 ${tag}`);
    await expect(rating.getByTestId('ticket-rating-record')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.getByTestId('csat-open').click();
    const stats = page.getByRole('dialog', { name: '满意度统计' }).getByTestId('csat-stats');
    await expect(stats).toContainText('平均分');
    await expect(stats).toContainText(`E2E 满意度工单 ${tag}`);
  } finally {
    await api(page, 'POST', `/api/contacts/${contact.id}/portal/disable`).catch(() => undefined);
  }
});
