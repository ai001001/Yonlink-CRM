/**
 * 定时报表 端到端（第一轮界面功能，第三轮回归）：郑经理打开演示共享报表的“定时发送”，看到演示定时任务；新建每天 9:00 的
 * 任务并“立即发送”；在“收到的定时报表”中打开刚生成的结果。结束时删除新建的任务。只在演示组织（测试库）中操作。
 * Scheduled reports end to end: the manager opens "Schedule" on the shared demo report, sees the demo schedule,
 * creates a daily 09:00 schedule and sends it now, then opens the new result from the received list. The new schedule
 * is deleted at the end. Demo organization in the test database only.
 */
import { expect, test, type Page } from '@playwright/test';
import { pickOption } from './helpers';

async function demoSignIn(page: Page, name: string) {
  await page.goto('/login');
  await page.getByTestId('demo-accounts').getByRole('button', { name: `登录 ${name}` }).click();
  await expect(page.getByTestId('user-menu')).toContainText(name);
}

async function api(page: Page, method: 'GET' | 'DELETE', path: string) {
  const token = await page.evaluate(() => localStorage.getItem('yonlink-crm.token'));
  const res = await page.request.fetch(path, { method, headers: { Authorization: `Bearer ${token}` } });
  expect(res.ok(), `${method} ${path}`).toBe(true);
  return res.status() === 204 ? null : res.json();
}

test('定时发送报表并查看结果 / schedule a report and view the result', async ({ page }) => {
  test.setTimeout(150_000);
  await demoSignIn(page, '郑经理');
  const report = ((await api(page, 'GET', '/api/custom-reports')).items as { id: string; name: string }[]).find((r) => r.name === '【演示】各阶段商机金额（美元）')!;
  const before = ((await api(page, 'GET', `/api/report-schedules?reportId=${report.id}`)).items as { id: string }[]).map((s) => s.id);
  try {
    await page.goto(`/custom-reports?id=${report.id}`);
    await page.getByTestId('report-schedule-open').click();
    const dialog = page.getByRole('dialog', { name: '定时发送' });
    await expect(dialog.getByTestId('report-schedules')).toContainText('每周一 08:00');
    await dialog.getByTestId('report-schedule-new').click();
    const form = page.getByRole('dialog', { name: '新建定时任务' });
    await pickOption(page, form, '频率', '每天');
    await form.getByLabel('整点').fill('9');
    await form.getByRole('button', { name: /保\s*存/ }).click();
    await expect(form).toBeHidden();
    const row = dialog.getByRole('row', { name: /每天 09:00/ });
    await expect(row).toBeVisible();
    await row.getByTestId('report-schedule-run').click();
    await expect(page.getByText(/已发送 1 份/)).toBeVisible();

    // 收到的结果 / the received result
    await page.goto('/report-snapshot');
    await page.getByRole('link', { name: '【演示】各阶段商机金额（美元）' }).first().click();
    const snap = page.getByTestId('report-snapshot');
    await expect(snap).toContainText('生成时间');
    await expect(snap.getByTestId('report-result')).toBeVisible();
  } finally {
    const after = ((await api(page, 'GET', `/api/report-schedules?reportId=${report.id}`)).items as { id: string }[]).filter((s) => !before.includes(s.id));
    for (const s of after) await api(page, 'DELETE', `/api/report-schedules/${s.id}`);
  }
});
