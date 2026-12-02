/**
 * 邮件投递（服务器定时任务）：发送到期的 Outbox 邮件（含按退避重试的），每次最多 50 封；未配置 SMTP 时不领取任何任务。
 * 由 systemd 用户定时器 yonlink-email.timer 每分钟触发；多个进程同时运行也不会重复领取同一封（租约与围栏）。
 * 输出只含数量，不含收件人与内容。
 * Email delivery (server job): sends due outbox emails (back-off retries included), up to 50 per run; nothing is claimed
 * while SMTP is unconfigured. Triggered every minute by the systemd user timer yonlink-email.timer; concurrent runs
 * never claim the same item (lease and fencing). Output has counts only, never recipients or content.
 *
 * 用法 / usage: DATABASE_URL=… npx tsx scripts/email-sweep.ts
 */
import 'dotenv/config';

if (!process.env.DATABASE_URL) {
  console.error('需要 DATABASE_URL / DATABASE_URL is required');
  process.exit(2);
}

// 数据库模块加载时即需要连接串，因此在检查之后动态加载 / the database module needs the URL when loaded
const { prisma } = await import('../src/server/db');
const { sweepEmails } = await import('../src/server/modules/emails');

const started = Date.now();
try {
  const r = await sweepEmails({ batch: 50 });
  if (!r.configured) console.log('邮件未配置，跳过 / email not configured, skipped');
  else console.log(`邮件投递完成 / email sweep done: 领取 ${r.claimed}，成功 ${r.sent}，待重试 ${r.retry}，暂停 ${r.deferred}，失败 ${r.failed}；用时 ${Date.now() - started}ms`);
  process.exitCode = 0;
} catch (err) {
  console.error(`邮件投递失败 / email sweep failed: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
