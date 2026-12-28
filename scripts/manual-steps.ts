/**
 * 手册分步截图：在本地演示库上按真实操作逐步执行，每一步只截关键区域（对话框、按钮附近、详情区块），并用红框标出要点的位置。
 * 以 2 倍清晰度截取，缩到页面宽度后文字仍清楚。只允许本地实例；会在本地演示库中新建记录（均为【演示】数据）。
 * Step-by-step manual screenshots: performs real actions on the local demo database and, for each step, captures only
 * the key area (dialog, the area around a button, a detail section) with the target outlined in red, at 2x so text
 * stays readable when scaled down. Local instances only; creates 【演示】 records in the local demo database.
 *
 * 用法 / usage: MANUAL_BASE_URL=http://127.0.0.1:3097 [STEPS=ch1,ch2] npx tsx scripts/manual-steps.ts
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Locator, type Page } from '@playwright/test';

const base = process.env.MANUAL_BASE_URL ?? 'http://127.0.0.1:3097';
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base)) throw new Error('只允许本地实例 / local instances only');
const out = resolve(import.meta.dirname, '..', 'docs', 'manual', 'images', 'steps');
mkdirSync(out, { recursive: true });
const RUN = Date.now().toString(36).slice(-4);

/** 截图选项 / capture options */
interface CapOpts {
  /** 红框标出的元素 / elements outlined in red */
  mark?: Locator | Locator[];
  /** 区域四周留白（像素）/ padding around the region */
  pad?: number;
  /** 只截区域顶部的高度（像素）/ only the top part of the region */
  height?: number;
}

/** 页面上显示的本地地址（文字与输入框）换成线上地址，与线上实际显示一致 / show the production address instead of the local one, in text and inputs, as production shows it */
async function showProductionUrls(page: Page): Promise<void> {
  await page.evaluate((local) => {
    const prod = 'https://yonlink-crm.ixai.online';
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.nodeValue?.includes(local)) n.nodeValue = n.nodeValue.replaceAll(local, prod);
    for (const el of document.querySelectorAll('input, textarea')) {
      const input = el as HTMLInputElement;
      if (input.value.includes(local)) input.value = input.value.replaceAll(local, prod);
    }
  }, base);
}

/** 截取区域并标注 / capture a region with marks */
async function cap(page: Page, file: string, region: Locator, opts: CapOpts = {}): Promise<void> {
  const marks = opts.mark ? (Array.isArray(opts.mark) ? opts.mark : [opts.mark]) : [];
  for (const m of marks) await m.first().evaluate((el) => { (el as HTMLElement).style.outline = '3px solid #e11d48'; (el as HTMLElement).style.outlineOffset = '2px'; (el as HTMLElement).style.borderRadius = '4px'; });
  await page.waitForTimeout(200);
  await region.first().scrollIntoViewIfNeeded().catch(() => undefined);
  await page.waitForTimeout(200);
  await showProductionUrls(page);
  const box = await region.first().boundingBox();
  if (!box) throw new Error(`区域不可见 / region not visible: ${file}`);
  const pad = opts.pad ?? 12;
  const vp = page.viewportSize()!;
  const x = Math.max(0, box.x - pad);
  const y = Math.max(0, box.y - pad);
  const width = Math.min(vp.width - x, box.width + pad * 2);
  const height = Math.min(opts.height ?? box.height + pad * 2, vp.height - y);
  await page.screenshot({ path: join(out, file), clip: { x, y, width, height } });
  for (const m of marks) await m.first().evaluate((el) => { (el as HTMLElement).style.outline = ''; });
  console.log('截图 / step:', file);
}

/**
 * 以元素为中心截一块固定大小的区域（按钮、菜单项等小目标），并标出该元素；靠近页面边缘时自动平移。
 * Capture a fixed-size area around an element (buttons, menu entries) and outline it; shifted near the page edges.
 */
async function capNear(page: Page, file: string, el: Locator, size: { w: number; h: number } = { w: 760, h: 300 }): Promise<void> {
  await el.first().scrollIntoViewIfNeeded().catch(() => undefined);
  await page.waitForTimeout(200);
  await showProductionUrls(page);
  const box = await el.first().boundingBox();
  if (!box) throw new Error(`元素不可见 / element not visible: ${file}`);
  const vp = page.viewportSize()!;
  const x = Math.min(Math.max(0, box.x + box.width / 2 - size.w / 2), vp.width - size.w);
  const y = Math.min(Math.max(0, box.y + box.height / 2 - size.h / 2), vp.height - size.h);
  await el.first().evaluate((n) => { (n as HTMLElement).style.outline = '3px solid #e11d48'; (n as HTMLElement).style.outlineOffset = '2px'; });
  await page.waitForTimeout(200);
  await page.screenshot({ path: join(out, file), clip: { x, y, width: size.w, height: size.h } });
  await el.first().evaluate((n) => { (n as HTMLElement).style.outline = ''; });
  console.log('截图 / step:', file);
}

/** 在表单项中选择下拉选项 / pick an option in a form select */
async function pick(page: Page, scope: Locator, label: string, option: string): Promise<void> {
  await scope.getByLabel(label, { exact: true }).click({ force: true });
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: option }).first().click();
  await page.waitForTimeout(300);
}

/** 新的浏览器上下文 / a new browser context */
let current: Page | null = null;
async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 1200 }, locale: 'zh-CN', deviceScaleFactor: 2 });
  current = await ctx.newPage();
  return current;
}

/** 演示账号一键登录 / one-click demo sign-in */
async function demo(browser: Browser, name: string): Promise<Page> {
  const page = await newPage(browser);
  await page.goto(base + '/login');
  await page.getByTestId('demo-accounts').getByRole('button', { name: `登录 ${name}` }).click();
  await page.getByTestId('user-menu').waitFor();
  return page;
}

/** 打开左侧菜单项 / open a side-menu entry */
async function nav(page: Page, name: string): Promise<void> {
  const link = page.getByTestId('sider').locator('ul.ant-menu-root').getByRole('link', { name, exact: true });
  if (!(await link.isVisible())) await page.getByTestId('sider-toolbar').getByRole('button', { name: '全部展开' }).click();
  await link.click();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(800);
}

/** 关闭右侧详情 / close the detail drawer */
async function closeDrawer(page: Page): Promise<void> {
  await page.locator('.ant-drawer-close:visible').first().click();
  await page.waitForTimeout(600);
}

/**
 * 一步操作：先截按钮附近并标出按钮，点击；如果弹出确认框或填写窗口，截下来（文件名加 -confirm）并点其中的主按钮。
 * One step: capture around the button with it outlined, click it; if a confirmation or form window appears, capture it
 * (file name with -confirm) and press its primary button.
 */
async function step(page: Page, file: string | null, target: Locator, opts: { fill?: (modal: Locator) => Promise<void> } = {}): Promise<void> {
  if (file) await capNear(page, file, target);
  await target.first().click();
  await page.waitForTimeout(900);
  const pop = page.locator('.ant-popconfirm:visible, .ant-popover:visible').filter({ has: page.locator('.ant-btn-primary') }).first();
  const modal = page.locator('.ant-modal-wrap:visible .ant-modal').last();
  if (await pop.isVisible().catch(() => false)) {
    if (file) await cap(page, file.replace('.png', '-confirm.png'), pop, { mark: pop.locator('.ant-btn-primary') });
    await pop.locator('.ant-btn-primary').first().click();
  } else if (await modal.isVisible().catch(() => false)) {
    if (opts.fill) await opts.fill(modal);
    if (file) await cap(page, file.replace('.png', '-confirm.png'), modal, { mark: modal.locator('.ant-modal-footer .ant-btn-primary, .ant-modal-confirm-btns .ant-btn-primary') });
    await modal.locator('.ant-modal-footer .ant-btn-primary, .ant-modal-confirm-btns .ant-btn-primary').last().click();
  }
  await page.waitForTimeout(1500);
}

/** 保存窗口；重复运行时同名记录已存在、窗口未关闭，则点取消 / save a window; on re-runs a duplicate keeps it open, so cancel */
async function saveOrCancel(d: Locator): Promise<void> {
  await btn(d, /保\s*存/).click();
  const closed = await d.waitFor({ state: 'hidden', timeout: 5000 }).then(() => true).catch(() => false);
  if (!closed) await btn(d, /取\s*消/).click();
}

const sider = (p: Page) => p.getByTestId('sider');
const main = (p: Page) => p.getByRole('main');
const dialog = (p: Page, name: string | RegExp) => p.getByRole('dialog', { name });
const btn = (scope: Page | Locator, name: string | RegExp) => scope.getByRole('button', { name }).first();

/** 各章的分步截图 / step screenshots per chapter */
const FLOWS: Record<string, (b: Browser) => Promise<void>> = {
  // 第 1 章：注册、验证、登录 / chapter 1: register, verify, sign in
  async ch1(b) {
    const p = await newPage(b);
    await p.goto(base + '/login');
    const card = p.locator('.ant-card').first();
    await cap(p, 'ch1-01-register-link.png', card, { mark: p.getByTestId('register-link'), height: 520 });
    await p.getByTestId('register-link').click();
    const reg = p.getByTestId('register');
    await reg.waitFor();
    await cap(p, 'ch1-02-register-empty.png', reg);
    await reg.getByLabel('邀请码').fill('Ab3dE5fG7hJ9kL1mN2pQ');
    await reg.getByLabel('公司名称').fill('【演示】某某科技有限公司');
    await reg.getByLabel('你的姓名').fill('张总');
    await reg.getByLabel('邮箱').fill('zhang@example.com');
    await reg.getByLabel('密码', { exact: true }).fill('Example-Pass-01');
    await reg.getByLabel('确认新密码').fill('Example-Pass-01');
    await cap(p, 'ch1-03-register-filled.png', reg, { mark: btn(reg, '注册并开通') });
    await p.goto(base + '/verify-email?token=example-expired-token-0000000000000');
    const v = p.getByTestId('verify-email');
    await v.getByText('验证链接无效').waitFor();
    await cap(p, 'ch1-04-verify-failed.png', v, { mark: v.getByTestId('resend-verification') });
    await p.goto(base + '/login');
    await p.getByLabel('邮箱').fill('zhang@example.com');
    await p.getByLabel('密码').fill('Example-Pass-01');
    await cap(p, 'ch1-05-login.png', p.locator('.ant-card').first(), { mark: btn(p, /^登\s*录$/), height: 470 });
    await p.context().close();
    // 管理员视角：设置菜单、头像菜单 / the admin's view: setup menu and avatar menu
    const a = await demo(b, '林管理');
    await a.getByTestId('sider-toolbar').getByRole('button', { name: '全部展开' }).click();
    const setup = sider(a).getByText('设置', { exact: true }).first();
    await setup.scrollIntoViewIfNeeded();
    await cap(a, 'ch1-06-setup-menu.png', sider(a), { mark: sider(a).getByRole('link', { name: '用户管理', exact: true }) });
    await a.context().close();
  },

  // 第 2 章：新增用户、首次登录改密码 / chapter 2: add a user, first sign-in password change
  async ch2(b) {
    const a = await demo(b, '林管理');
    await nav(a, '用户管理');
    await capNear(a, 'ch2-01-users-add.png', btn(main(a), '新增用户'));
    await btn(main(a), '新增用户').click();
    const d = dialog(a, '新增用户');
    await d.waitFor();
    await a.waitForTimeout(500);
    await cap(a, 'ch2-02-user-dialog.png', d);
    const email = `newhire-${RUN}@demo.yonlink.test`;
    await d.getByLabel('姓名').fill('【演示】赵新人');
    await d.getByLabel('登录邮箱').fill(email);
    await pick(a, d, '角色', '销售代表');
    await pick(a, d, '汇报上级', '郑经理');
    await d.getByLabel('初始密码').fill('Initial-Pass-01');
    await cap(a, 'ch2-03-user-filled.png', d, { mark: btn(d, /保\s*存/) });
    await btn(d, /保\s*存/).click();
    await d.waitFor({ state: 'hidden' });
    await a.waitForTimeout(800);
    const row = main(a).locator('tr').filter({ hasText: '【演示】赵新人' });
    await cap(a, 'ch2-04-user-row.png', row, { mark: row.getByText('待改密码'), pad: 8 });
    await a.context().close();
    // 新员工首次登录 / the new employee's first sign-in
    const n = await newPage(b);
    await n.goto(base + '/login');
    await n.getByLabel('邮箱').fill(email);
    await n.getByLabel('密码').fill('Initial-Pass-01');
    await btn(n, /^登\s*录$/).click();
    const forced = n.getByTestId('password-change-required');
    await forced.waitFor();
    await forced.getByLabel('当前密码').fill('Initial-Pass-01');
    await forced.getByLabel('新密码', { exact: true }).fill('My-Own-Pass-01');
    await forced.getByLabel('确认新密码').fill('My-Own-Pass-01');
    await cap(n, 'ch2-05-forced-filled.png', forced, { mark: btn(forced, '修改密码') });
    await btn(forced, '修改密码').click();
    await n.getByTestId('user-menu').waitFor();
    await n.waitForTimeout(1200);
    await cap(n, 'ch2-06-after-login.png', n.locator('header').first(), { mark: n.getByTestId('user-menu') });
    await n.context().close();
  },

  // 第 3 章：基础操作 / chapter 3: basics
  async ch3(b) {
    const p = await demo(b, '王芳');
    await cap(p, 'ch3-01-menu.png', sider(p), { mark: sider(p).getByRole('link', { name: '线索', exact: true }), height: 560 });
    await cap(p, 'ch3-02-header.png', p.locator('header').first(), { mark: p.getByPlaceholder('搜索线索、客户、商机') });
    await nav(p, '线索');
    const card = main(p).locator('.ant-card').first();
    await cap(p, 'ch3-03-list-tools.png', card, { mark: btn(main(p), '高级筛选'), height: 330 });
    const first = main(p).locator('.ant-table-tbody tr.ant-table-row').first();
    await first.locator('input[type=checkbox]').check({ force: true });
    await main(p).locator('.ant-table-tbody tr.ant-table-row').nth(1).locator('input[type=checkbox]').check({ force: true });
    await p.waitForTimeout(500);
    await capNear(p, 'ch3-04-bulk-bar.png', main(p).getByText(/已选择 \d+ 条/), { w: 1200, h: 200 });
    await btn(main(p), '取消选择').click();
    await first.locator('td button.ant-btn-link').first().click();
    const drawer = dialog(p, /线索详情/);
    await drawer.waitFor();
    await p.waitForTimeout(800);
    await cap(p, 'ch3-05-detail-actions.png', drawer, { mark: btn(drawer, /关\s*注/), height: 360 });
    await closeDrawer(p);
    await p.getByTestId('notification-bell').click();
    await p.waitForTimeout(800);
    const pop = p.getByTestId('notification-popover');
    if (await pop.isVisible()) await cap(p, 'ch3-06-bell.png', pop);
    await p.goto(base + '/profile');
    await p.getByTestId('profile').waitFor();
    await p.waitForTimeout(800);
    await cap(p, 'ch3-07-profile.png', main(p).locator('.ant-card').first(), { mark: btn(main(p), '修改名称') });
    await p.context().close();
  },

  // 第 4 章：线索 → 转化 → 商机 → 产品明细 → 阶段 → 跟进 / chapter 4: lead to deal
  async ch4(b) {
    const p = await demo(b, '王芳');
    await nav(p, '线索');
    await capNear(p, 'ch4-01-lead-new.png', btn(main(p), '新增线索'));
    await btn(main(p), '新增线索').click();
    const d = dialog(p, '新增线索');
    await d.waitFor();
    const lead = '【演示】刘建国';
    await d.getByLabel('姓名').fill(lead);
    await d.getByLabel('公司').fill('【演示】华东重卡配件有限公司');
    await d.getByLabel('职位').fill('采购经理');
    await d.getByLabel('手机').fill('13700001234');
    await pick(p, d, '线索来源', '展会');
    await cap(p, 'ch4-02-lead-form.png', d, { mark: btn(d, /保\s*存/) });
    await btn(d, /保\s*存/).click();
    await d.waitFor({ state: 'hidden' });
    await p.waitForTimeout(800);
    const row = main(p).locator('tr.ant-table-row').filter({ hasText: lead }).first();
    await cap(p, 'ch4-03-lead-row.png', row, { mark: row.getByRole('button', { name: '转化' }), pad: 8 });
    await row.getByRole('button', { name: '转化' }).click();
    const c = dialog(p, '转化线索');
    await c.waitFor();
    await c.getByText('同时创建商机').click();
    await p.waitForTimeout(500);
    await cap(p, 'ch4-04-convert.png', c, { mark: btn(c, '确认转化') });
    await btn(c, '确认转化').click();
    await p.waitForTimeout(1500);
    // 商机：新增 / deals: new
    await nav(p, '商机');
    await capNear(p, 'ch4-05-deal-new.png', btn(main(p), '新增商机'));
    await btn(main(p), '新增商机').click();
    const nd = dialog(p, '新增商机');
    await nd.waitFor();
    const deal = '【演示】华东重卡年度配件采购';
    await nd.getByLabel('商机名称').fill(deal);
    await nd.getByLabel('关联客户').click();
    await p.keyboard.type('华东重卡');
    await p.waitForTimeout(1200);
    await p.locator('.ant-select-dropdown:visible .ant-select-item-option').first().click();
    await nd.getByLabel('预计成交日期').fill(new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10));
    await nd.getByLabel('预计成交日期').press('Enter');
    await cap(p, 'ch4-06-deal-form.png', nd, { mark: btn(nd, /保\s*存/) });
    await btn(nd, /保\s*存/).click();
    await nd.waitFor({ state: 'hidden' });
    await p.waitForTimeout(1000);
    // 产品明细 / line items
    await main(p).getByPlaceholder(/搜索/).first().fill(deal);
    await main(p).getByPlaceholder(/搜索/).first().press('Enter');
    await p.waitForTimeout(1200);
    await main(p).locator('tr.ant-table-row').filter({ hasText: deal }).locator('td button.ant-btn-link').first().click();
    const dr = dialog(p, /商机详情/);
    await dr.waitFor();
    await dr.getByRole('tab', { name: '产品明细' }).click();
    await p.waitForTimeout(800);
    const items = dr.getByTestId('deal-items');
    const add = items.locator('form');
    // 第一个下拉是价格表，第二个是产品 / the first select is the price book, the second the product
    await add.locator('.ant-select').nth(1).click();
    await p.waitForTimeout(1200);
    await p.locator('.ant-select-dropdown:visible .ant-select-item-option').first().click();
    await p.waitForTimeout(800);
    await cap(p, 'ch4-07-add-product.png', items, { mark: btn(items, '添加产品'), height: 300 });
    await btn(items, '添加产品').click();
    await p.waitForTimeout(1500);
    await cap(p, 'ch4-08-items-added.png', items, { height: 420 });
    // 修改阶段 / change the stage
    await dr.getByRole('tab', { name: '基本资料' }).click();
    await btn(dr, /编\s*辑/).click();
    const ed = dialog(p, '编辑商机');
    await ed.waitFor();
    await pick(p, ed, '销售阶段', '需求分析');
    await cap(p, 'ch4-09-stage.png', ed, { mark: ed.getByLabel('销售阶段').locator('xpath=ancestor::div[contains(@class,"ant-form-item")][1]') });
    await btn(ed, /保\s*存/).click();
    await ed.waitFor({ state: 'hidden' });
    await closeDrawer(p);
    // 跟进 / follow-up
    await nav(p, '跟进');
    await capNear(p, 'ch4-10-activity-new.png', btn(main(p), '新增跟进'));
    await btn(main(p), '新增跟进').click();
    const ad = dialog(p, '新增跟进');
    await ad.waitFor();
    await ad.getByLabel('主题').fill('【演示】电话确认样品需求');
    await cap(p, 'ch4-11-activity-form.png', ad, { mark: btn(ad, /保\s*存/) });
    await btn(ad, /保\s*存/).click();
    await ad.waitFor({ state: 'hidden' }).catch(() => undefined);
    await p.context().close();
  },

  // 第 5 章：报价 → 订单 → 发货 → 发票 → 收款 / chapter 5: quote to cash
  async ch5(b) {
    const p = await demo(b, '郑经理');
    await nav(p, '商机');
    await main(p).getByPlaceholder(/搜索/).first().fill('【演示】华东重卡年度配件采购');
    await main(p).getByPlaceholder(/搜索/).first().press('Enter');
    await p.waitForTimeout(1200);
    await main(p).locator('tr.ant-table-row').first().locator('td button.ant-btn-link').first().click();
    const dr = dialog(p, /商机详情/);
    await dr.waitFor();
    await dr.getByRole('tab', { name: '报价单' }).click();
    await p.waitForTimeout(800);
    await step(p, 'ch5-01-quote-new.png', btn(dr, '生成报价单'));
    const q = dialog(p, /报价单详情/);
    await q.waitFor();
    await p.waitForTimeout(800);
    await cap(p, 'ch5-02-quote-detail.png', q, { mark: btn(q, '标记为已发送'), height: 700 });
    await step(p, null, btn(q, '标记为已发送'));
    await step(p, 'ch5-03-quote-accept.png', btn(q, '客户已接受'));
    await step(p, 'ch5-04-order-new.png', btn(q, '生成销售订单'));
    // 生成后在报价单中出现订单号，点开 / the order number appears in the quote; open it
    const soLink = q.getByText(/^SO-\d{4}-\d+$/).first();
    await capNear(p, 'ch5-04b-order-link.png', soLink, { w: 900, h: 240 });
    await soLink.click();
    const o = dialog(p, /销售订单/).last();
    await o.waitFor();
    await p.waitForTimeout(800);
    await step(p, 'ch5-05-order-ship.png', btn(o, '标记已发货'));
    await step(p, 'ch5-06-invoice-new.png', btn(o, '生成发票'));
    const invLink = o.getByText(/^INV-\d{4}-\d+$/).first();
    if (await invLink.isVisible().catch(() => false)) {
      await capNear(p, 'ch5-06b-invoice-link.png', invLink, { w: 900, h: 240 });
      await invLink.click();
    }
    const inv = dialog(p, /发票/).last();
    await inv.waitFor();
    await p.waitForTimeout(800);
    await step(p, 'ch5-07-payment.png', btn(inv, '登记收款'), {
      fill: async (m) => {
        await m.locator('input').first().fill('1000');
      },
    });
    await p.waitForTimeout(1000);
    await cap(p, 'ch5-08-paid.png', inv, { height: 520 });
    await p.context().close();
  },

  // 第 6 章：工单 / chapter 6: tickets
  async ch6(b) {
    // 用经理账号（能看到全部客户），截图只含局部区域 / the manager sees every account; captures show local areas only
    const p = await demo(b, '郑经理');
    await nav(p, '服务工单');
    await capNear(p, 'ch6-01-ticket-new.png', btn(main(p), '新建工单'));
    await btn(main(p), '新建工单').click();
    const d = dialog(p, '新建工单');
    await d.waitFor();
    await d.getByLabel('主题').fill('【演示】增压器异响，需上门检查');
    await d.getByLabel('客户').click();
    await p.waitForTimeout(1200);
    await p.locator('.ant-select-dropdown:visible .ant-select-item-option').first().click();
    await p.waitForTimeout(600);
    await pick(p, d, '优先级', '高');
    await cap(p, 'ch6-02-ticket-form.png', d, { mark: btn(d, /保\s*存/) });
    await btn(d, /保\s*存/).click();
    await d.waitFor({ state: 'hidden' });
    await p.waitForTimeout(1000);
    await main(p).locator('tr.ant-table-row').filter({ hasText: '增压器异响，需上门检查' }).first().locator('td button.ant-btn-link, td a').first().click();
    const t = dialog(p, /工单详情/);
    await t.waitFor();
    await p.waitForTimeout(800);
    await step(p, 'ch6-03-ticket-start.png', btn(t, '开始处理'));
    const comment = t.locator('textarea').first();
    if (await comment.isVisible().catch(() => false)) {
      await comment.fill('【演示】已电话联系客户，约定明天上门。');
      await capNear(p, 'ch6-04-ticket-comment.png', comment, { w: 1000, h: 360 });
    }
    await step(p, 'ch6-05-ticket-wait.png', btn(t, '等待客户'));
    await step(p, 'ch6-06-ticket-resolve.png', btn(t, /解\s*决/), {
      fill: async (m) => {
        await m.locator('textarea').first().fill('【演示】更换密封圈后异响消除。');
      },
    });
    await cap(p, 'ch6-07-ticket-resolved.png', t, { height: 520 });
    await p.context().close();
  },

  // 第 7 章：审批与目标 / chapter 7: approvals and targets
  async ch7(b) {
    const p = await demo(b, '郑经理');
    await nav(p, '审批');
    const row = main(p).locator('tr.ant-table-row').first();
    await cap(p, 'ch7-01-approval-row.png', row, { mark: row.getByRole('button', { name: /批\s*准/ }), pad: 8 });
    await step(p, 'ch7-02-approve.png', row.getByRole('button', { name: /批\s*准/ }), {
      fill: async (m) => {
        await m.locator('textarea').first().fill('【演示】同意，按 8% 折扣执行。').catch(() => undefined);
      },
    });
    await nav(p, '销售预测');
    const target = main(p).locator('tr').filter({ hasText: '王芳' }).first().locator('input').first();
    await target.fill('500000');
    await target.press('Enter');
    await p.waitForTimeout(800);
    await capNear(p, 'ch7-03-set-target.png', target, { w: 1100, h: 320 });
    await p.context().close();
  },

  // 第 8 章：自定义角色、字段权限 / chapter 8: custom role, field permissions
  async ch8(b) {
    const p = await demo(b, '林管理');
    await nav(p, '角色与权限');
    const newRole = btn(main(p), /新建|新增/);
    await capNear(p, 'ch8-01-role-new.png', newRole);
    await newRole.click();
    const d = p.locator('.ant-modal-wrap:visible .ant-modal').last();
    await d.waitFor();
    await d.getByLabel(/名称/).first().fill('【演示】财务专员');
    await p.waitForTimeout(400);
    await cap(p, 'ch8-02-role-form.png', d, { mark: d.locator('.ant-modal-footer .ant-btn-primary') });
    await d.locator('.ant-modal-footer .ant-btn-primary').click();
    await p.waitForTimeout(1200);
    await nav(p, '字段权限');
    await main(p).locator('.ant-segmented').getByText('商机', { exact: true }).click();
    await p.waitForTimeout(800);
    await main(p).getByTestId('field-perm-amount').getByText('只读', { exact: true }).click();
    await cap(p, 'ch8-03-field-perm.png', main(p).locator('.ant-card').first(), { mark: [main(p).getByTestId('field-perm-amount'), main(p).getByTestId('field-perm-save')] });
    await p.context().close();
  },

  // 第 9 章：批量指派、停用账号 / chapter 9: bulk assign, deactivate
  async ch9(b) {
    const m = await demo(b, '郑经理');
    await nav(m, '线索');
    await main(m).locator('.ant-table-tbody tr.ant-table-row').first().locator('input[type=checkbox]').check({ force: true });
    await m.waitForTimeout(500);
    const assign = main(m).getByLabel('批量指派负责人').locator('xpath=ancestor::div[contains(@class,"ant-select")][1]');
    await capNear(m, 'ch9-01-bulk-assign.png', assign, { w: 1100, h: 220 });
    await assign.click();
    await m.waitForTimeout(600);
    await m.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: '陈静' }).first().click();
    await m.waitForTimeout(800);
    const d = m.locator('.ant-modal-wrap:visible .ant-modal').last();
    await d.waitFor();
    await cap(m, 'ch9-02-bulk-assign-confirm.png', d, { mark: d.locator('.ant-modal-confirm-btns .ant-btn-primary, .ant-modal-footer .ant-btn-primary') });
    await d.locator('.ant-modal-confirm-btns .ant-btn-primary, .ant-modal-footer .ant-btn-primary').last().click();
    await m.waitForTimeout(1000);
    await m.context().close();
    const a = await demo(b, '林管理');
    await nav(a, '用户管理');
    const row = main(a).locator('tr').filter({ hasText: '【演示】赵新人' }).first();
    // 重复运行时账号可能已停用：先恢复启用 / on re-runs the account may already be inactive: re-enable it first
    if (await row.getByRole('button', { name: '启用' }).isVisible().catch(() => false)) await step(a, null, row.getByRole('button', { name: '启用' }));
    await cap(a, 'ch9-03-deactivate.png', row, { mark: row.getByRole('button', { name: '停用' }), pad: 8 });
    await step(a, null, row.getByRole('button', { name: '停用' }));
    await cap(a, 'ch9-04-deactivated.png', main(a).locator('tr').filter({ hasText: '【演示】赵新人' }).first(), { pad: 8 });
    await a.context().close();
  },

  // 运维第 1 章：平台管理 / ops chapter 1: platform console
  async ops(b) {
    const p = await newPage(b);
    await p.goto(base + '/login');
    await p.getByLabel('邮箱').fill('platform@demo.yonlink.test');
    await p.getByLabel('密码').fill('Manual-Shot-0001');
    await btn(p, /^登\s*录$/).click();
    await p.getByTestId('user-menu').waitFor();
    await nav(p, '平台管理');
    await capNear(p, 'ops-01-menu.png', sider(p).getByRole('link', { name: '平台管理', exact: true }), { w: 700, h: 260 });
    await p.getByRole('tab', { name: '邀请码' }).click();
    await capNear(p, 'ops-02-invite-new.png', btn(main(p), '生成邀请码'));
    await btn(main(p), '生成邀请码').click();
    const d = dialog(p, '生成邀请码');
    await d.waitFor();
    await d.getByLabel('备注').fill('【演示】某某公司 张先生');
    await cap(p, 'ops-03-invite-form.png', d, { mark: d.locator('.ant-modal-footer .ant-btn-primary') });
    await d.locator('.ant-modal-footer .ant-btn-primary').click();
    await d.getByTestId('invite-code').waitFor();
    await cap(p, 'ops-04-invite-code.png', d, { mark: d.getByTestId('invite-code') });
    await btn(d, /关\s*闭/).click();
    await p.getByRole('tab', { name: '公司' }).click();
    await p.waitForTimeout(600);
    const row = main(p).getByTestId('platform-orgs').locator('tr').filter({ hasText: '演示涡轮' });
    await cap(p, 'ops-05-org-row.png', row, { mark: [row.getByRole('button', { name: '到期日' }), row.getByRole('button', { name: /停\s*用/ })], pad: 8 });
    await row.getByRole('button', { name: '到期日' }).click();
    const e = p.locator('.ant-modal-wrap:visible .ant-modal').last();
    await e.waitFor();
    await e.getByRole('button', { name: '延长 30 天' }).click();
    await cap(p, 'ops-06-expiry.png', e, { mark: [e.getByRole('button', { name: '延长 30 天' }), e.locator('.ant-modal-footer .ant-btn-primary')] });
    await btn(e, /取\s*消/).click();
    await row.getByRole('button', { name: /停\s*用/ }).click();
    const x = p.locator('.ant-modal-wrap:visible .ant-modal').last();
    await x.waitFor();
    await x.getByLabel('停用原因').fill('【演示】未续费');
    await cap(p, 'ops-07-disable.png', x, { mark: x.getByLabel('停用原因') });
    await btn(x, /取\s*消/).click();
    await p.context().close();
  },

  // 第 8 章：工作流、邮件模板、打印模板、导入 / chapter 8: workflow, email template, print template, import
  async ch8b(b) {
    const p = await demo(b, '林管理');
    // 工作流规则 / workflow rule
    await nav(p, '工作流规则');
    await capNear(p, 'ch8-10-workflow-new.png', btn(main(p), '新建工作流规则'));
    await btn(main(p), '新建工作流规则').click();
    const w = dialog(p, '新建工作流规则');
    await w.waitFor();
    await w.getByLabel('规则名称').fill('【演示】线索确认后提醒并建任务');
    await pick(p, w, '触发时机', '指定字段变化时');
    await pick(p, w, '变化的字段', '线索状态');
    await cap(p, 'ch8-11-workflow-trigger.png', w, { mark: [w.getByLabel('规则名称'), w.getByLabel('触发时机').locator('xpath=ancestor::div[contains(@class,"ant-form-item")][1]')], height: 520 });
    await w.getByTestId('workflow-add-condition').click();
    await pick(p, w, '字段 1', '线索状态');
    await pick(p, w, '值 1', '已确认');
    await w.getByLabel('提醒内容 1', { exact: true }).fill('【演示】有线索已确认，请尽快跟进');
    await w.getByTestId('workflow-add-action').click();
    await pick(p, w, '动作类型 2', '创建任务');
    await w.getByLabel('任务主题 2', { exact: true }).fill('【演示】发送产品资料');
    await cap(p, 'ch8-12-workflow-actions.png', w, { mark: [w.getByTestId('workflow-add-condition'), w.getByTestId('workflow-add-action'), btn(w, /保\s*存/)] });
    await saveOrCancel(w);
    await p.waitForTimeout(800);
    const wr = main(p).locator('tr.ant-table-row').filter({ hasText: '线索确认后提醒并建任务' }).first();
    await cap(p, 'ch8-13-workflow-row.png', wr, { mark: wr.getByRole('switch'), pad: 8 });
    // 邮件模板 / email template
    await nav(p, '邮件模板');
    await capNear(p, 'ch8-20-email-template-new.png', main(p).getByTestId('template-new'));
    await main(p).getByTestId('template-new').click();
    const e = dialog(p, '新建模板');
    await e.waitFor();
    await e.getByLabel('模板名称').fill('【演示】展会后首次联系');
    await e.getByLabel('主题').fill('{{name}}，感谢您在展会上的交流');
    await e.getByLabel('正文').fill('{{name}} 您好：\n\n感谢您在展会上关注我们的产品。附上产品资料，期待进一步交流。\n\n{{sender}}');
    await cap(p, 'ch8-21-email-template-form.png', e, { mark: btn(e, /保\s*存/) });
    await saveOrCancel(e);
    // 打印模板 / print template
    await nav(p, '打印模板');
    await capNear(p, 'ch8-30-print-template-new.png', btn(main(p), '新建打印模板'));
    await btn(main(p), '新建打印模板').click();
    const t = dialog(p, '新建打印模板');
    await t.waitFor();
    await t.getByLabel('模板名称').fill('【演示】标准报价单');
    await t.getByLabel('文档标题').fill('报价确认书');
    await t.getByLabel('抬头').fill('【演示】某某科技有限公司　地址：浙江省杭州市　电话：0571-55550000');
    await t.getByLabel('页脚条款').fill('1. 报价含税含运费。2. 有效期 30 天。');
    await t.getByLabel('显示签字栏').click();
    await cap(p, 'ch8-31-print-template-form.png', t, { mark: btn(t, /保\s*存/) });
    await btn(t, /取\s*消/).click();
    // 导入 / import
    await nav(p, '线索');
    await capNear(p, 'ch8-40-import-button.png', btn(main(p), /导\s*入/));
    await btn(main(p), /导\s*入/).click();
    const im = dialog(p, '导入线索');
    await im.waitFor();
    await p.waitForTimeout(600);
    await cap(p, 'ch8-41-import-dialog.png', im, { mark: im.getByRole('button', { name: '下载模板' }) });
    const csv = `姓名,公司,职位,电话,手机,邮箱,线索来源,线索状态,负责人邮箱,备注\n【演示】导入线索甲,【演示】华中物流车队,车队经理,027-55550301,13700000301,lead-a-${RUN}@example.com,展会,新线索,,导入示例\n【演示】导入线索乙,【演示】西南工程机械,采购,028-55550302,13700000302,lead-b-${RUN}@example.com,官网,新线索,,导入示例\n`;
    await im.locator('input[type=file]').setInputFiles({ name: '线索导入.csv', mimeType: 'text/csv', buffer: Buffer.from('\ufeff' + csv, 'utf8') });
    await im.getByTestId('import-mapping').waitFor();
    await p.waitForTimeout(800);
    await cap(p, 'ch8-42-import-mapping.png', im, { mark: btn(im, /预\s*检/) });
    await btn(im, /预\s*检/).click();
    await im.getByTestId('import-report').waitFor();
    await p.waitForTimeout(800);
    const confirmBtn = im.getByRole('button', { name: /确认导入/ });
    await cap(p, 'ch8-43-import-report.png', im, { mark: [im.getByTestId('import-report'), confirmBtn] });
    await confirmBtn.click();
    await p.waitForTimeout(1500);
    // 导入后窗口自动关闭，新线索出现在列表顶部 / the window closes and the new leads lead the list
    await im.waitFor({ state: 'hidden' }).catch(() => undefined);
    await p.waitForTimeout(800);
    await capNear(p, 'ch8-44-import-done.png', main(p).locator('tr.ant-table-row').filter({ hasText: '导入线索甲' }).first(), { w: 1300, h: 420 });
    await nav(p, '导入记录');
    const ir = main(p).locator('tr.ant-table-row').filter({ hasText: '线索导入.csv' }).first();
    await cap(p, 'ch8-45-import-undo.png', ir, { mark: ir.getByRole('button', { name: '撤销导入' }), pad: 8 });
    await step(p, 'ch8-46-import-undo-click.png', ir.getByRole('button', { name: '撤销导入' }));
    await p.context().close();
  },

  // 第 6 章：客户门户与满意度（员工与客户两个视角）/ chapter 6: customer portal and satisfaction (staff and customer views)
  async ch6b(b) {
    const PW = 'Portal-Demo-01';
    const staff = await demo(b, '郑经理');
    const api = async (method: 'GET' | 'POST', path: string, data?: object) => {
      const token = await staff.evaluate(() => localStorage.getItem('yonlink-crm.token'));
      const res = await staff.request.fetch(base + path, { method, headers: { Authorization: `Bearer ${token}` }, data });
      return res.json();
    };
    // 1. 启用门户 / enable the portal
    await nav(staff, '客户门户');
    const card = main(staff).locator('.ant-card').first();
    await cap(staff, 'ch6p-01-portal-settings.png', card, { mark: [staff.getByRole('switch', { name: '启用客户门户' }), staff.getByTestId('portal-url')], height: 560 });
    // 2. 为联系人开通门户（新建一个【演示】联系人，邮箱每次不同）/ grant a contact (a new 【演示】 contact with a fresh email)
    const account = (await api('GET', '/api/accounts?pageSize=1')).items[0];
    const contact = await api('POST', `/api/accounts/${account.id}/contacts`, { name: '【演示】周采购', email: `portal-${RUN}@example.com` });
    await staff.goto(`${base}/contacts?id=${contact.id}`);
    const section = staff.getByTestId('contact-portal');
    await section.waitFor();
    await staff.waitForTimeout(800);
    await capNear(staff, 'ch6p-02-portal-invite.png', section.getByTestId('portal-invite'), { w: 1000, h: 280 });
    await section.getByTestId('portal-invite').click();
    const inv = dialog(staff, '门户邀请链接');
    await inv.waitFor();
    const link = await staff.getByTestId('portal-invite-link').inputValue();
    await cap(staff, 'ch6p-03-portal-link.png', inv, { mark: staff.getByTestId('portal-invite-link') });
    await inv.locator('.ant-modal-footer').getByRole('button', { name: /关\s*闭/ }).click();
    // 3. 客户：设置密码 / customer: set the password
    const c = await newPage(b);
    await c.goto(link);
    await c.getByLabel('新密码').fill(PW);
    await c.getByLabel('确认密码').fill(PW);
    await cap(c, 'ch6p-04-accept.png', c.locator('.ant-card').first(), { mark: btn(c, '设置密码并登录') });
    await btn(c, '设置密码并登录').click();
    await c.getByTestId('portal-user').waitFor();
    await c.waitForTimeout(800);
    // 4. 客户：提交工单 / customer: submit a ticket
    await capNear(c, 'ch6p-05-portal-home.png', c.getByTestId('portal-new-ticket'), { w: 1300, h: 420 });
    await c.getByTestId('portal-new-ticket').click();
    const nt = dialog(c, '提交新工单');
    await nt.waitFor();
    await nt.getByLabel('主题').fill('【演示】增压器进油口漏油');
    await nt.getByLabel('问题描述').fill('安装两周后进油口出现漏油，请安排检查。');
    await cap(c, 'ch6p-06-portal-new-ticket.png', nt, { mark: btn(nt, /提\s*交/) });
    await btn(nt, /提\s*交/).click();
    await c.waitForTimeout(1200);
    const tl = c.getByTestId('portal-ticket-link').filter({ hasText: '增压器进油口漏油' }).first();
    await capNear(c, 'ch6p-07-portal-ticket-list.png', tl, { w: 1300, h: 300 });
    await tl.click();
    await c.getByTestId('portal-ticket-status').waitFor();
    await c.getByLabel('回复').fill('补充：漏油位置在进油口法兰处。');
    await capNear(c, 'ch6p-08-portal-reply.png', c.getByLabel('回复'), { w: 1100, h: 360 });
    await btn(c, /回\s*复/).click();
    await c.waitForTimeout(1000);
    // 5. 员工：处理并解决 / staff: handle and resolve
    const tickets = (await api('GET', `/api/tickets?q=${encodeURIComponent('增压器进油口漏油')}`)).items;
    const tk = tickets[0];
    await staff.goto(`${base}/tickets?id=${tk.id}`);
    const t = dialog(staff, /工单详情/);
    await t.waitFor();
    await staff.waitForTimeout(800);
    await cap(staff, 'ch6p-09-staff-sees-portal.png', staff.getByTestId('portal-comments').or(t.getByText('补充：漏油位置在进油口法兰处').locator('xpath=ancestor::div[contains(@class,"ant-list") or contains(@class,"ant-timeline")][1]')).first(), { pad: 16 }).catch(() => undefined);
    await step(staff, null, btn(t, '开始处理'));
    await step(staff, null, btn(t, /解\s*决/), { fill: async (m) => { await m.locator('textarea').first().fill('【演示】更换法兰密封垫后不再漏油。'); } });
    // 6. 客户：满意度评价 / customer: rate
    await c.goto(`${base}/portal/ticket?id=${tk.id}`);
    const box = c.getByTestId('portal-rating');
    await box.waitFor();
    await box.locator('.ant-rate-star').nth(3).click();
    await box.getByLabel('留言').fill('处理及时，师傅很专业。');
    await cap(c, 'ch6p-10-rating.png', box, { mark: c.getByTestId('portal-rating-submit') });
    await c.getByTestId('portal-rating-submit').click();
    await c.getByText('感谢您的评价').waitFor();
    await cap(c, 'ch6p-11-rating-done.png', box);
    await c.context().close();
    // 7. 员工：查看评价与统计 / staff: the rating and the statistics
    await staff.goto(`${base}/tickets?id=${tk.id}`);
    const t2 = dialog(staff, /工单详情/);
    await t2.waitFor();
    await staff.waitForTimeout(800);
    await cap(staff, 'ch6p-12-staff-rating.png', t2.getByTestId('ticket-rating'), { pad: 16 });
    await staff.locator('.ant-drawer-close:visible').first().click();
    await staff.waitForTimeout(600);
    await capNear(staff, 'ch6p-13-csat-open.png', staff.getByTestId('csat-open'));
    await staff.getByTestId('csat-open').click();
    const st = dialog(staff, '满意度统计');
    await st.waitFor();
    await staff.waitForTimeout(1200);
    await cap(staff, 'ch6p-14-csat-stats.png', st);
    await staff.context().close();
  },

  // 第 8 章：回收站与审计日志 / chapter 8: recycle bin and audit log
  async ch8c(b) {
    const p = await demo(b, '林管理');
    const token = await p.evaluate(() => localStorage.getItem('yonlink-crm.token'));
    const name = '【演示】误删的线索';
    await p.request.post(base + '/api/leads', { headers: { Authorization: `Bearer ${token}` }, data: { name, company: '【演示】华南重卡维修中心' } });
    // 删除 / delete
    await nav(p, '线索');
    await main(p).getByPlaceholder(/搜索/).first().fill(name);
    await main(p).getByPlaceholder(/搜索/).first().press('Enter');
    await p.waitForTimeout(1200);
    const row = main(p).locator('tr.ant-table-row').filter({ hasText: name }).first();
    await cap(p, 'ch8-50-delete.png', row, { mark: row.getByRole('button', { name: /删\s*除/ }), pad: 8 });
    await step(p, 'ch8-51-delete-click.png', row.getByRole('button', { name: /删\s*除/ }));
    // 回收站：恢复 / recycle bin: restore
    await nav(p, '回收站');
    await main(p).getByPlaceholder('搜索名称').fill(name);
    await main(p).getByPlaceholder('搜索名称').press('Enter');
    await p.waitForTimeout(1200);
    const rr = main(p).locator('tr.ant-table-row').filter({ hasText: name }).first();
    await cap(p, 'ch8-52-recycle-row.png', rr, { mark: [rr.getByRole('button', { name: /恢\s*复/ }), rr.getByRole('button', { name: '彻底删除' })], pad: 8 });
    await step(p, 'ch8-53-restore.png', rr.getByRole('button', { name: /恢\s*复/ }));
    await capNear(p, 'ch8-54-empty-bin.png', btn(main(p), '清空回收站'), { w: 900, h: 260 });
    // 恢复后回到线索列表 / back in the lead list after restoring
    await nav(p, '线索');
    await main(p).getByPlaceholder(/搜索/).first().fill(name);
    await main(p).getByPlaceholder(/搜索/).first().press('Enter');
    await p.waitForTimeout(1200);
    await cap(p, 'ch8-55-restored.png', main(p).locator('tr.ant-table-row').filter({ hasText: name }).first(), { pad: 8 });
    // 记录的操作记录 / the record's history
    await main(p).locator('tr.ant-table-row').filter({ hasText: name }).first().locator('td button.ant-btn-link').first().click();
    const dr = dialog(p, /线索详情/);
    await dr.waitFor();
    // 线索详情没有页签，操作记录在下方 / lead details have no tabs; the history is further down
    await dr.getByTestId('audit-trail').scrollIntoViewIfNeeded();
    await p.waitForTimeout(1000);
    await cap(p, 'ch8-56-record-trail.png', dr.getByTestId('audit-trail'), { pad: 16, height: 520 });
    await p.locator('.ant-drawer-close:visible').first().click();
    // 审计日志 / audit log
    await nav(p, '审计日志');
    const card = main(p).locator('.ant-card').first();
    await cap(p, 'ch8-57-audit-filters.png', card, { mark: [main(p).getByRole('combobox').first().locator('xpath=ancestor::div[contains(@class,"ant-select")][1]')], height: 380 });
    await main(p).getByRole('combobox').first().click();
    await p.getByTitle('线索', { exact: true }).click();
    await p.waitForTimeout(1200);
    await capNear(p, 'ch8-58-audit-rows.png', main(p).locator('tr.ant-table-row').first(), { w: 1300, h: 520 });
    await p.context().close();
  },
};

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium' });
const only = process.env.STEPS?.split(',');
const failed: string[] = [];
for (const [name, flow] of Object.entries(FLOWS)) {
  if (only && !only.includes(name)) continue;
  try {
    await flow(browser);
  } catch (err) {
    // 失败时保存当前页面供诊断（不进入手册）/ keep the current page for diagnosis (not used in the manual)
    const at = (err as Error).stack?.split('\n').find((l) => l.includes('manual-steps.ts'))?.trim() ?? '';
    failed.push(`${name}: ${(err as Error).message.split('\n')[0]} ${at}`);
    // current 在 flow 内赋值，需显式标注类型 / current is assigned inside flow, so restate its type
    const page = current as Page | null;
    if (process.env.STEPS_DEBUG_DIR && page) await page.screenshot({ path: join(process.env.STEPS_DEBUG_DIR, `fail-${name}.png`) }).catch(() => undefined);
  }
}
await browser.close();
if (failed.length) {
  console.log('失败 / failed:\n' + failed.join('\n'));
  process.exitCode = 1;
}
