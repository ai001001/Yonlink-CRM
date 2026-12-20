/**
 * Playwright E2E 配置：生产构建 + 独立测试库。
 * Playwright E2E config: production build against the dedicated test database.
 */
import 'dotenv/config';
import { defineConfig } from '@playwright/test';

const PORT = 3100;
/** E2E 的邮件配置（模拟 SMTP 与测试专用密钥）/ E2E email settings (mock SMTP and a test-only key) */
export const E2E_EMAIL_ENV = {
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '3125',
  SMTP_TLS: 'none',
  SMTP_FROM: 'Yonlink E2E <crm@e2e.test>',
  EMAIL_OUTBOX_KEYS: `e2e:${Buffer.alloc(32, 9).toString('base64')}`,
  EMAIL_OUTBOX_ACTIVE_KEY_ID: 'e2e',
};
// 全局准备（写入演示附件）与测试服务器必须使用同一附件目录 / global setup (demo files) and the server share one directory
process.env.ATTACHMENTS_DIR ??= '.data/e2e-attachments';

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  globalSetup: './e2e/global-setup.ts',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    locale: 'zh-CN',
    trace: 'retain-on-failure',
    // 失败时保留截图，便于排查偶发问题 / keep a screenshot on failure for diagnosing flaky runs
    screenshot: 'only-on-failure',
    // 本机 ARM64 Ubuntu 使用系统 Chromium；CI 使用 Playwright 自带浏览器
    // system Chromium on the ARM64 Ubuntu server; bundled browser in CI
    launchOptions: { executablePath: process.env.CI ? undefined : (process.env.CHROMIUM_PATH ?? '/usr/bin/chromium') },
  },
  webServer: {
    command: `npx next start -p ${PORT} -H 127.0.0.1`,
    url: `http://127.0.0.1:${PORT}/login`,
    reuseExistingServer: false,
    timeout: 60_000,
    // 两步验证使用测试专用的固定密钥（不是任何环境的真实密钥）/ two-step verification uses a fixed test-only key (not a real key of any environment)
    // AI 指向本机 3199 端口：只有 e2e/ai-summary.spec.ts 在该端口启动模拟模型服务（组织默认关闭 AI，其他用例不受影响）
    // AI points at local port 3199: only e2e/ai-summary.spec.ts starts a stand-in model service there (AI is off by default)
    // E2E_APP_DATABASE_URL：以运行时角色（非超级用户，见 scripts/db-app-role.ts）连接测试库运行应用，验证生产权限；
    // 迁移与种子数据仍用 TEST_DATABASE_URL（表属主）/ E2E_APP_DATABASE_URL runs the app as the runtime role on the test DB
    // to verify production privileges; migrations and seeding still use TEST_DATABASE_URL (the owner)
    env: {
      DATABASE_URL: process.env.E2E_APP_DATABASE_URL ?? process.env.TEST_DATABASE_URL ?? '',
      NODE_ENV: 'production',
      DEMO_LOGIN_ENABLED: '1',
      ATTACHMENTS_DIR: process.env.ATTACHMENTS_DIR,
      MFA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
      AI_BASE_URL: 'http://127.0.0.1:3199/v1',
      AI_MODEL: 'e2e-test-model',
      // 邮件指向本机 3125 端口：只有 e2e/email.spec.ts 在该端口启动模拟 SMTP；密钥为测试专用的固定值（不是任何环境的真实密钥）
      // email points at local port 3125: only e2e/email.spec.ts starts a mock SMTP there; the key is a fixed test-only value
      ...E2E_EMAIL_ENV,
    },
  },
});
