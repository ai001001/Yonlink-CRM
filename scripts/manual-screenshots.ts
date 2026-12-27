/**
 * 使用手册截图：以演示账号登录本地实例（独立的演示库，不连接线上），按清单逐页截图到 docs/manual/images/。
 * 截图只用于手册，所有数据均为【演示】数据。某一步点击失败时记录警告并仍截取当前页面，最后汇总失败项。
 * Manual screenshots: signs in with demo accounts on a local instance (a separate demo database, never production)
 * and captures each listed page into docs/manual/images/. All data shown is demo data. When a click step fails the
 * page is still captured and the failure is reported at the end.
 *
 * 先运行 manual-screenshots-prep.ts 准备平台账号等数据；“林管理到期”分组需在准备后单独拍，拍完用 --reset 恢复。
 * Run manual-screenshots-prep.ts first; take the 林管理到期 group on its own, then reset with --reset.
 *
 * 用法 / usage: MANUAL_BASE_URL=http://127.0.0.1:3097 [MANUAL_ONLY=分组] npx tsx scripts/manual-screenshots.ts
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Page } from '@playwright/test';

const base = process.env.MANUAL_BASE_URL ?? 'http://127.0.0.1:3097';
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base)) throw new Error('只允许本地实例 / local instances only');
const out = resolve(import.meta.dirname, '..', 'docs', 'manual', 'images');
mkdirSync(out, { recursive: true });

/** 一张截图 / one screenshot */
interface Shot {
  file: string;
  path: string;
  /** 截图前的操作 / steps before capturing */
  act?: (page: Page) => Promise<void>;
  /** 只截对话框或抽屉 / capture the open dialog or drawer only */
  dialog?: boolean;
}

/** 打开列表第一条记录的详情 / open the first record of a list */
const firstRow = async (page: Page) => {
  await page.locator('.ant-table-tbody tr.ant-table-row').first().locator('td button.ant-btn-link, td a').first().click();
  await page.waitForTimeout(1500);
};
/** 点击按钮（按名称）/ click a button by name */
const button = (name: string | RegExp) => async (page: Page) => {
  await page.getByRole('button', { name }).first().click();
  await page.waitForTimeout(1000);
};

/** 本地截图专用密码（见 manual-screenshots-prep.ts）/ the local screenshot password (see manual-screenshots-prep.ts) */
const SHOT_PASSWORD = 'Manual-Shot-0001';

/**
 * 分组：键为演示账号姓名（一键登录）、'login'（不登录）或 'pw:邮箱'（用截图专用密码登录）。
 * Groups: a demo account name (one-click sign-in), 'login' (signed out) or 'pw:<email>' (the screenshot password).
 */
const shots: Record<string, Shot[]> = {
  login: [
    { file: '00-login.png', path: '/login' },
    { file: '01-register.png', path: '/register' },
    { file: '01-verify-failed.png', path: '/verify-email?token=not-a-real-token-for-the-manual-000' },
  ],
  'pw:newbie@demo.yonlink.test': [{ file: '02-forced-change.png', path: '/' }],
  'pw:platform@demo.yonlink.test': [
    { file: 'ops-platform-orgs.png', path: '/platform' },
    { file: 'ops-platform-expiry.png', path: '/platform', act: async (p) => { await p.getByTestId('platform-orgs').locator('tr').filter({ hasText: '演示涡轮' }).getByRole('button', { name: '到期日' }).click(); await p.waitForTimeout(800); } },
    { file: 'ops-platform-invites.png', path: '/platform', act: async (p) => { await p.getByRole('tab', { name: '邀请码' }).click(); await p.waitForTimeout(800); } },
    { file: 'ops-platform-new-invite.png', path: '/platform', act: async (p) => { await p.getByRole('tab', { name: '邀请码' }).click(); await p.getByRole('button', { name: '生成邀请码' }).click(); await p.waitForTimeout(800); } },
  ],
  林管理到期: [{ file: '09-expiry-notice.png', path: '/' }],
  王芳: [
    { file: '01-dashboard.png', path: '/' },
    { file: '01-user-menu.png', path: '/', act: async (p) => { await p.getByTestId('user-menu').hover(); await p.waitForTimeout(800); } },
    { file: '01-profile.png', path: '/profile' },
    { file: '01-notifications.png', path: '/notifications' },
    { file: '01-search.png', path: '/search?q=%E6%BC%94%E7%A4%BA' },
    { file: '02-leads.png', path: '/leads' },
    { file: '02-lead-new.png', path: '/leads', act: button(/新\s*建|新增/), dialog: true },
    { file: '02-lead-detail.png', path: '/leads', act: firstRow },
    { file: '02-accounts.png', path: '/accounts' },
    { file: '02-account-detail.png', path: '/accounts', act: firstRow },
    { file: '02-contacts.png', path: '/contacts' },
    { file: '02-deals.png', path: '/deals' },
    { file: '02-deal-detail.png', path: '/deals', act: firstRow },
    { file: '02-deal-products.png', path: '/deals', act: async (p) => { await firstRow(p); await p.getByRole('tab', { name: '产品明细' }).click(); await p.waitForTimeout(1000); } },
    { file: '02-deal-new.png', path: '/deals', act: button(/新\s*建|新增/), dialog: true },
    { file: '02-activities.png', path: '/activities' },
    { file: '02-activity-new.png', path: '/activities', act: button(/新\s*建|新增/), dialog: true },
    { file: '03-quotes.png', path: '/quotes' },
    { file: '03-quote-detail.png', path: '/quotes', act: firstRow },
    { file: '03-quote-new.png', path: '/deals', act: async (p) => { await firstRow(p); await p.getByRole('tab', { name: '报价单' }).click(); await p.waitForTimeout(1000); } },
    { file: '03-sales-orders.png', path: '/sales-orders' },
    { file: '03-invoices.png', path: '/invoices' },
    { file: '03-invoice-detail.png', path: '/invoices', act: firstRow },
  ],
  陈静: [
    { file: '04-tickets.png', path: '/tickets' },
    { file: '04-ticket-new.png', path: '/tickets', act: button(/新\s*建|新增/), dialog: true },
    { file: '04-ticket-detail.png', path: '/tickets', act: firstRow },
    { file: '04-kb.png', path: '/kb' },
  ],
  郑经理: [
    { file: '05-dashboard.png', path: '/' },
    { file: '05-approvals.png', path: '/approvals' },
    { file: '05-reports.png', path: '/reports' },
    { file: '05-receivables.png', path: '/reports/receivables' },
    { file: '05-forecasts.png', path: '/forecasts' },
    { file: '05-custom-reports.png', path: '/custom-reports' },
    { file: '05-dashboards.png', path: '/dashboards' },
  ],
  周会计: [
    { file: '07-viewer-dashboard.png', path: '/' },
    { file: '07-viewer-invoices.png', path: '/invoices' },
    { file: '07-viewer-receivables.png', path: '/reports/receivables' },
  ],
  林管理: [
    { file: '06-users.png', path: '/users' },
    { file: '06-user-new.png', path: '/users', act: button(/新\s*建|新增/), dialog: true },
    { file: '06-roles.png', path: '/roles' },
    { file: '06-field-permissions.png', path: '/field-permissions' },
    { file: '06-sharing-rules.png', path: '/sharing-rules' },
    { file: '06-territories.png', path: '/territories' },
    { file: '06-workflows.png', path: '/workflows' },
    { file: '06-approval-processes.png', path: '/approval-processes' },
    { file: '06-custom-fields.png', path: '/custom-fields' },
    { file: '06-imports.png', path: '/imports' },
    { file: '06-email-templates.png', path: '/email-templates' },
    { file: '06-audit-logs.png', path: '/audit-logs' },
    { file: '06-recycle-bin.png', path: '/recycle-bin' },
    { file: '06-integrations.png', path: '/integrations' },
  ],
};

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium' });
const failures: string[] = [];
// MANUAL_ONLY 只拍指定分组（逗号分隔）/ MANUAL_ONLY limits the groups (comma-separated)
const only = process.env.MANUAL_ONLY?.split(',');
for (const [who, list] of Object.entries(shots)) {
  if (only && !only.includes(who)) continue;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN', deviceScaleFactor: 1 });
  const page = await context.newPage();
  if (who.startsWith('pw:')) {
    await page.goto(base + '/login');
    await page.getByLabel('邮箱').fill(who.slice(3));
    await page.getByLabel('密码').fill(SHOT_PASSWORD);
    await page.getByRole('button', { name: /^登\s*录$/ }).click();
    await page.waitForTimeout(2500);
  } else if (who !== 'login') {
    await page.goto(base + '/login');
    await page.getByTestId('demo-accounts').getByRole('button', { name: `登录 ${who.replace(/到期$/, '')}` }).click();
    await page.getByTestId('user-menu').waitFor();
  }
  for (const s of list) {
    await page.goto(base + s.path);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1200);
    try {
      if (s.act) await s.act(page);
    } catch (e) {
      failures.push(`${s.file}: ${(e as Error).message.split('\n')[0]}`);
    }
    const target = s.dialog ? page.locator('.ant-modal-content:visible, .ant-drawer-content:visible').last() : null;
    if (target && (await target.count())) await target.screenshot({ path: join(out, s.file) });
    else await page.screenshot({ path: join(out, s.file) });
    console.log('截图 / captured:', s.file);
  }
  await context.close();
}
await browser.close();
if (failures.length) console.log('未完成的操作 / failed steps:\n' + failures.join('\n'));
