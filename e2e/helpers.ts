/**
 * E2E 辅助 / E2E helpers.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD } from './global-setup';

/** 通过界面登录 / Sign in through the UI */
export async function signIn(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('邮箱').fill(E2E_EMAIL);
  await page.getByLabel('密码').fill(E2E_PASSWORD);
  await page.getByRole('button', { name: /^登\s*录$/ }).click();
  await expect(page.getByTestId('user-menu')).toBeVisible();
}

/**
 * 点击左侧导航。分组可以折叠：目标不可见时先点“全部展开”。菜单含嵌套子菜单，只在最外层菜单中查找。
 * Click a side-navigation entry. Groups are collapsible, so expand all first when the entry is hidden; submenus
 * nest menus, so look inside the root menu only.
 */
export async function nav(page: Page, name: '工作台' | '线索' | '市场活动' | '网页表单' | '客户' | '联系人' | '商机' | '跟进' | '服务工单' | '知识库' | '报价单' | '销售订单' | '采购单' | '发票' | '供应商' | '报表' | '自定义报表' | '仪表盘' | '销售预测' | '产品' | '价格表' | '汇率' | '查重合并' | '导入记录' | '回收站' | '隐私与合规' | '审计日志' | '平台管理' | '用户管理' | '角色与权限' | '字段权限' | '共享规则' | '工作流规则' | '审批' | '我关注的' | '集成' | '验证规则' | '布局规则' | '记录锁定' | '审批流程' | '工作时间' | '自定义字段' | '自定义按钮' | '模块管理' | '下拉选项' | '字段依赖' | '销售管道' | '区域管理' | '宏' | '邮件模板' | '打印模板' | '流程蓝图' | '销售节奏' | '客户门户'): Promise<void> {
  const link = sideMenu(page).getByRole('link', { name, exact: true });
  if (!(await link.isVisible())) await page.getByTestId('sider-toolbar').getByRole('button', { name: '全部展开' }).click();
  await link.click();
}

/** 左侧导航的最外层菜单 / the root menu of the side navigation */
export function sideMenu(page: Page): Locator {
  return page.getByTestId('sider').locator('ul.ant-menu-root');
}

/**
 * 选择下拉选项并确认已选中（下拉展开动画期间的点击可能被忽略，失败时自动重试）。
 * 不按 Esc：Esc 会同时关闭所在的弹窗；改为当目标选项不在已展开的下拉中时点击字段展开。
 * Pick a select option and confirm it took effect (clicks during the open animation can be ignored; retried).
 * No Escape key: it would also close the surrounding modal; the field is clicked when the option is not showing.
 * @param scope 表单所在的对话框 / dialog containing the field
 * @param label 字段标签 / field label
 * @param option 选项文字 / option text
 */
export async function selectOption(page: Page, scope: Locator, label: string, option: string): Promise<void> {
  const dropdown = page.locator('.ant-select-dropdown:visible');
  const item = dropdown.getByTitle(option, { exact: true });
  await expect(async () => {
    if (!(await item.isVisible())) await scope.getByLabel(label).click();
    await item.click({ timeout: 2000 });
    await expect(scope.getByTitle(option, { exact: true })).toBeVisible({ timeout: 1000 });
    await expect(dropdown).toHaveCount(0, { timeout: 1000 });
  }).toPass({ timeout: 15000 });
}

/**
 * 等页面上所有下拉框都关闭（含关闭动画）。下拉框关闭动画期间的点击或读取会落在旧的下拉框上。
 * Wait until every dropdown is closed (animation included); clicks or reads during the close animation hit the old one.
 */
export async function dropdownsClosed(page: Page): Promise<void> {
  await expect(page.locator('.ant-select-dropdown:visible')).toHaveCount(0, { timeout: 10_000 });
}

/**
 * 按完整标签选择单选下拉项，按结果确认（只看这个下拉框是否显示该选项），前后都等下拉框关闭。
 * Pick a single-select option by exact label, confirmed by outcome (only this select's text counts); waits for
 * dropdowns to be closed before and after.
 * @param scope 字段所在的范围（对话框或表单）/ scope containing the field
 */
export async function pickOption(page: Page, scope: Locator, label: string, option: string): Promise<void> {
  const select = scope.getByLabel(label, { exact: true });
  const box = select.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " ant-select ")][1]');
  await dropdownsClosed(page);
  await expect(async () => {
    if (!(await box.textContent())?.includes(option)) {
      await select.click({ timeout: 2000 });
      await page.locator('.ant-select-dropdown:visible').last().getByTitle(option, { exact: true }).click({ timeout: 2000 });
    }
    await expect(box).toContainText(option, { timeout: 1000 });
  }).toPass({ timeout: 15000 });
  await dropdownsClosed(page);
}

/**
 * 在可搜索的单选下拉框中输入选项文字后选择（选项多于可视区域、虚拟列表未渲染时使用），按结果确认。
 * Pick from a searchable single select by typing the option first (for long, virtualised lists), confirmed by outcome.
 * @param scope 字段所在的范围（对话框或表单）/ scope containing the field
 */
export async function searchPick(page: Page, scope: Locator, label: string, option: string): Promise<void> {
  const select = scope.getByLabel(label, { exact: true });
  const box = select.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " ant-select ")][1]');
  await dropdownsClosed(page);
  await expect(async () => {
    if (!(await box.textContent())?.includes(option)) {
      await select.click({ timeout: 2000 });
      await select.fill(option, { timeout: 2000 });
      await page.locator('.ant-select-dropdown:visible').last().getByTitle(option, { exact: true }).click({ timeout: 2000 });
    }
    await expect(box).toContainText(option, { timeout: 1000 });
  }).toPass({ timeout: 15000 });
  await dropdownsClosed(page);
}

/**
 * 打开下拉框读取选项文字后关闭。打开前等其他下拉框关闭，读完按 Esc 并等关闭完成。
 * Open a select, read its option texts and close it; waits for other dropdowns to close first and for this one to
 * close afterwards.
 */
export async function readOptions(page: Page, select: Locator): Promise<string[]> {
  await dropdownsClosed(page);
  await select.click();
  const dropdown = page.locator('.ant-select-dropdown:visible').last();
  await expect(dropdown.locator('.ant-select-item-option').first()).toBeVisible();
  const items = await dropdown.locator('.ant-select-item-option').allTextContents();
  await page.keyboard.press('Escape');
  await dropdownsClosed(page);
  return items.map((x) => x.trim());
}

/**
 * 在列表搜索框中搜索。先等待所有弹窗完全关闭：antd 关闭弹窗时会把焦点还给打开它的按钮，
 * 若在关闭动画期间按 Enter，回车会落在该按钮上而重新打开弹窗（负载高时更容易出现）。
 * Search in a list search box. Waits for every modal to finish closing first: antd returns focus to the
 * button that opened a modal, so an Enter pressed during the close animation re-opens the modal.
 */
export async function searchList(page: Page, placeholder: string, text: string): Promise<void> {
  await expect(page.locator('.ant-modal-wrap:visible')).toHaveCount(0);
  // 抽屉同理：关闭动画结束后焦点回到列表中的记录名按钮，回车会重新打开详情 / drawers too: focus returns to the record-name button
  await expect(page.locator('.ant-drawer-content-wrapper:visible')).toHaveCount(0);
  const box = page.getByPlaceholder(placeholder);
  await box.fill(text);
  await box.press('Enter');
}

/**
 * 关闭抽屉，按结果确认：先把鼠标移开并等顶部提示条全部消失（提示条可能盖住关闭按钮，鼠标悬停会暂停它自动
 * 消失）；点击关闭后确认抽屉已隐藏，未隐藏则重试（抽屉打开动画期间的点击可能被忽略）。所有 E2E 关闭抽屉都应使用本函数。
 * Close a drawer and confirm the outcome: move the mouse away and wait for the top toasts to disappear (they can cover
 * the close button, and hovering pauses their auto-dismiss); after clicking close, confirm the drawer is hidden and
 * retry otherwise (a click during the opening animation can be ignored). Every E2E test should use this helper.
 * @param drawer 抽屉 / the drawer
 */
export async function closeDrawer(page: Page, drawer: Locator): Promise<void> {
  // 先把鼠标移到左上角空白处，避免悬停在提示条上 / move the mouse to the empty top-left corner first
  await page.mouse.move(1, 1);
  await expect(page.locator('.ant-message-notice')).toHaveCount(0, { timeout: 15000 });
  await expect(async () => {
    if (await drawer.isVisible()) await drawer.getByRole('button', { name: '关闭' }).first().click({ timeout: 2000 });
    await expect(drawer).toBeHidden({ timeout: 2000 });
  }).toPass({ timeout: 15000 });
}

/**
 * 在可搜索的记录选择框（关联客户、线索、商机等）中搜索并选择一条记录，按结果重试：记录已显示在选择框中则结束；
 * 否则（重新）打开、输入搜索词并点击选项。下拉展开动画期间的点击可能被忽略，按结果判断比按下拉状态判断可靠。
 * Search and pick a record in a searchable record select (account, lead, deal …), retrying by outcome: done once
 * the record shows in the select; otherwise (re)open, type the search and click the option. Clicks during the
 * dropdown's opening animation can be ignored; judging by the outcome is more reliable than by dropdown state.
 * @param scope 表单所在的对话框 / dialog containing the field
 * @param label 字段标签 / field label
 * @param search 搜索词 / search text
 * @param title 选项文字（完整匹配）/ option text (exact)
 */
export async function pickRecord(page: Page, scope: Locator, label: string, search: string, title: string): Promise<void> {
  const picked = scope.getByTitle(title, { exact: true });
  const option = page.locator('.ant-select-dropdown:visible').getByTitle(title, { exact: true });
  await expect(async () => {
    if (await picked.isVisible()) return;
    if (!(await option.isVisible())) {
      await scope.getByLabel(label).click({ timeout: 2000 });
      await scope.getByLabel(label).fill(search, { timeout: 2000 });
    }
    await option.click({ timeout: 2000 });
    await expect(picked).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 20000 });
}

/**
 * 完成首次登录的强制改密：管理员新建的账号登录后只显示改密页，填写当前（初始）密码与新密码后进入系统。
 * Complete the forced password change on first sign-in: accounts created by an admin see only the change page; fill
 * in the current (initial) and the new password to enter the app.
 */
export async function changeInitialPassword(page: Page, current: string, next: string): Promise<void> {
  const forced = page.getByTestId('password-change-required');
  await expect(forced).toBeVisible();
  await forced.getByLabel('当前密码').fill(current);
  await forced.getByLabel('新密码', { exact: true }).fill(next);
  await forced.getByLabel('确认新密码').fill(next);
  await forced.getByRole('button', { name: '修改密码' }).click();
  await expect(page.getByTestId('user-menu')).toBeVisible();
}

/**
 * 取出注册验证链接中的令牌：直接读测试库的发件队列，用测试专用的固定密钥解密（不经过真实发信）。
 * The token of a registration verification link: read the test database outbox and decrypt it with the fixed
 * test-only key (no real email is sent).
 */
export async function verificationToken(email: string): Promise<string> {
  const { Client } = await import('pg');
  const { decryptPayload, outboxKeyring } = await import('../src/server/email-crypto');
  const { E2E_EMAIL_ENV } = await import('../playwright.config');
  const client = new Client({ connectionString: process.env.TEST_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query(
      `SELECT o.id, o.event_type, o.organization_id, o.idempotency_key, o.payload_ciphertext, o.payload_nonce, o.payload_key_id
       FROM email_outbox o JOIN users u ON u.id = o.subject_id WHERE o.event_type = 'auth.email_verification' AND u.email = $1 ORDER BY o.created_at DESC LIMIT 1`,
      [email.toLowerCase()],
    );
    const r = rows[0];
    const payload = decryptPayload<{ text: string }>(
      outboxKeyring(E2E_EMAIL_ENV),
      { id: r.id, eventType: r.event_type, organizationId: r.organization_id, idempotencyKey: r.idempotency_key },
      { ciphertext: r.payload_ciphertext, nonce: r.payload_nonce, keyId: r.payload_key_id },
    );
    return decodeURIComponent(/\/verify-email\?token=([A-Za-z0-9_%-]+)/.exec(payload.text)![1]!);
  } finally {
    await client.end();
  }
}
