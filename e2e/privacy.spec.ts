/**
 * 隐私与合规 端到端（第一轮界面功能，第三轮回归）：管理员在“隐私与合规”页启用并保存线索保留期限后关闭（还原）；
 * 新建的已退订线索在详情显示“已退订邮件”，编辑表单中“退订邮件”已勾选；新建的测试线索在详情中匿名化，需输入确认词，
 * 之后显示“已匿名化”、姓名改为匿名编号。只在 E2E 测试组织中操作。
 * Privacy end to end: the admin enables, saves and then disables lead retention; a new opted-out lead shows the tag
 * and a checked box in the edit form; a new test lead is anonymised from its detail after typing the confirmation word.
 */
import { expect, test, type Page } from '@playwright/test';
import { nav, signIn } from './helpers';

/** 用当前会话调用接口 / call the API with the current session */
async function api(page: Page, method: 'GET' | 'POST', path: string, data?: object) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` }, data });
  expect(res.ok()).toBe(true);
  return res.json();
}

test('保留期限设置、退订标记与匿名化 / retention setting, opt-out marker and anonymisation', async ({ page }) => {
  test.setTimeout(150_000);
  await signIn(page);

  // 保留期限：启用、保存、关闭 / retention: enable, save, disable
  await nav(page, '隐私与合规');
  await expect(page).toHaveURL(/\/privacy\/?$/);
  const enable = page.getByRole('switch', { name: '启用保留期限' });
  await enable.click();
  const days = page.getByLabel('保留天数');
  await days.fill('400');
  await page.getByRole('button', { name: /保\s*存/ }).click();
  await expect(page.getByTestId('retention-due')).toContainText('超过 400 天的线索');
  await enable.click();
  await page.getByRole('button', { name: /保\s*存/ }).click();
  await expect(page.getByTestId('retention-due')).toHaveCount(0);

  // 已退订的线索：详情显示标签，编辑表单中已勾选 / an opted-out lead: tag in the detail, box checked in the form
  const tag = Date.now().toString(36);
  const optedOut = await api(page, 'POST', '/api/leads', { name: `E2E 退订线索 ${tag}`, emailOptOut: true });
  await page.goto(`/leads?id=${optedOut.id}`);
  await expect(page.getByTestId('privacy-controls')).toContainText('已退订邮件');
  await page.locator('.ant-drawer:visible').getByRole('button', { name: /^编\s*辑$/ }).click();
  const form = page.getByRole('dialog', { name: '编辑线索' });
  await expect(form.getByRole('checkbox', { name: '退订邮件（不再给对方发邮件）' })).toBeChecked();
  await form.getByRole('button', { name: /取\s*消/ }).click();
  await expect(form).toBeHidden();

  // 匿名化一条新建的测试线索 / anonymise a new test lead
  const lead = await api(page, 'POST', '/api/leads', { name: `E2E 隐私线索 ${tag}`, email: `privacy-${tag}@example.com` });
  await page.goto(`/leads?id=${lead.id}`);
  const controls = page.getByTestId('privacy-controls');
  await controls.getByTestId('anonymize').click();
  const dialog = page.getByRole('dialog', { name: '匿名化这条记录' });
  const ok = dialog.getByRole('button', { name: /匿名化/ });
  await expect(ok).toBeDisabled();
  await dialog.getByLabel('确认文字').fill('匿名化');
  await expect(ok).toBeEnabled();
  await ok.click();
  await expect(controls).toContainText('已匿名化');
  await expect(controls.getByTestId('anonymize')).toHaveCount(0);
  await expect(page.locator('.ant-drawer:visible')).toContainText(`已匿名 #${String(lead.id).slice(0, 8)}`);
  const after = await api(page, 'GET', `/api/leads/${lead.id}`);
  expect(after).toMatchObject({ email: null, emailOptOut: true });
});
