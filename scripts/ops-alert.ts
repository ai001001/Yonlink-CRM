/**
 * 运维故障提醒：检查网站、服务、定时任务、备份与磁盘，出现故障或恢复时发邮件给 ALERT_EMAIL_TO。
 * 由 yonlink-alert.timer 每 5 分钟运行。邮件直接经 SMTP 发送、不经发件队列：数据库故障时也要能发出提醒；
 * 提醒只发给运营方自己，不含业务数据与密钥，每天最多 10 封。
 * 环境变量：ALERT_EMAIL_TO（必填）、APP_BASE_URL、SMTP_*、ALERT_STATE_FILE、ALERT_APP_URL、BACKUP_DIR、
 * ALERT_DRY_RUN=1（只打印不发送）。
 * Ops alerting: check the site, services, timers, backups and disk; email ALERT_EMAIL_TO on failure or recovery.
 * Run every 5 minutes by yonlink-alert.timer. Mail goes straight over SMTP, not the outbox, so alerts still go out
 * when the database is down; alerts go only to the operator, carry no business data or secrets, at most 10 a day.
 */
import { execFile } from 'node:child_process';
import { readFile, readdir, statfs, writeFile, rename } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { decide, parseState, type CheckResult } from '../src/server/ops-alert';
import { fromAddress, sendMail, smtpConfig } from '../src/server/email-transport';

const run = promisify(execFile);
const HOME = homedir();
const STATE_FILE = process.env.ALERT_STATE_FILE || join(HOME, 'yonlink-deploy/shared/alert-state.json');
const BACKUP_DIR = process.env.BACKUP_DIR || join(HOME, 'yonlink-deploy/backups');
const SITE = (process.env.APP_BASE_URL || 'https://yonlink-crm.ixai.online').replace(/\/$/, '');
const APP_URL = (process.env.ALERT_APP_URL || 'http://127.0.0.1:3001').replace(/\/$/, '');
/** 必须运行的服务 / services that must be active */
const SERVICES = ['yonlink-crm', 'yonlink-caddy', 'yonlink-postgres-prod'];
/** 定时任务对应的服务，不能处于失败状态 / timer services that must not be failed */
const JOBS = ['yonlink-backup', 'yonlink-email', 'yonlink-sla', 'yonlink-webhook', 'yonlink-workflow'];
/** 最新备份最多多久以前（小时）/ max age of the newest backup (hours) */
const BACKUP_MAX_HOURS = 26;
/** 磁盘剩余低于此比例告警 / alert below this free-space ratio */
const DISK_MIN_FREE = 0.1;

/**
 * 请求一个地址，返回状态码说明。
 * Fetch a URL and describe the status.
 */
async function httpCheck(id: string, label: string, url: string): Promise<CheckResult> {
  try {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15_000) });
    return { id, label, ok: res.status === 200, detail: `${url} 返回 ${res.status}` };
  } catch (err) {
    return { id, label, ok: false, detail: `${url} 无法访问（${(err as Error).name}）` };
  }
}

/**
 * 读取 systemd 用户服务状态。
 * Read a systemd user unit state.
 */
async function unitState(unit: string): Promise<string> {
  try {
    const { stdout } = await run('systemctl', ['--user', 'is-active', unit]);
    return stdout.trim();
  } catch (err) {
    return String((err as { stdout?: string }).stdout ?? '').trim() || 'unknown';
  }
}

/**
 * 运行全部检查。
 * Run every check.
 */
async function checks(): Promise<CheckResult[]> {
  const out: CheckResult[] = [
    await httpCheck('site', '公网访问', `${SITE}/login`),
    await httpCheck('app', '应用进程', `${APP_URL}/login`),
  ];
  for (const s of SERVICES) {
    const st = await unitState(s);
    out.push({ id: `svc:${s}`, label: `服务 ${s}`, ok: st === 'active', detail: `状态 ${st}` });
  }
  for (const j of JOBS) {
    const st = await unitState(`${j}.service`);
    out.push({ id: `job:${j}`, label: `定时任务 ${j}`, ok: st !== 'failed', detail: `上次运行状态 ${st}` });
  }
  try {
    const dirs = (await readdir(BACKUP_DIR)).filter((d) => /^\d{8}-\d{6}Z$/.test(d)).sort();
    const last = dirs.at(-1);
    const at = last ? Date.parse(`${last.slice(0, 4)}-${last.slice(4, 6)}-${last.slice(6, 8)}T${last.slice(9, 11)}:${last.slice(11, 13)}:${last.slice(13, 15)}Z`) : NaN;
    const hours = (Date.now() - at) / 3600_000;
    out.push({ id: 'backup', label: '每日备份', ok: Number.isFinite(hours) && hours <= BACKUP_MAX_HOURS, detail: last ? `最新备份 ${last}（${hours.toFixed(1)} 小时前）` : '没有备份' });
  } catch {
    out.push({ id: 'backup', label: '每日备份', ok: false, detail: '备份目录无法读取' });
  }
  try {
    const fs = await statfs(HOME);
    const free = fs.bavail / fs.blocks;
    out.push({ id: 'disk', label: '磁盘空间', ok: free >= DISK_MIN_FREE, detail: `剩余 ${(free * 100).toFixed(1)}%` });
  } catch {
    out.push({ id: 'disk', label: '磁盘空间', ok: false, detail: '无法读取磁盘信息' });
  }
  return out;
}

async function main() {
  const to = process.env.ALERT_EMAIL_TO?.trim();
  const dry = process.env.ALERT_DRY_RUN === '1';
  if (!to && !dry) throw new Error('ALERT_EMAIL_TO 未设置 / ALERT_EMAIL_TO is not set');
  const cfg = smtpConfig();
  if (!cfg && !dry) throw new Error('SMTP 未配置 / SMTP is not configured');

  const results = await checks();
  const prev = parseState(await readFile(STATE_FILE, 'utf8').catch(() => null));
  const { state, mails, suppressed } = decide(results, prev, new Date(), SITE.replace(/^https?:\/\//, ''));

  for (const m of mails) {
    if (dry || !cfg || !to) {
      console.log(`[dry-run] ${m.subject}\n${m.text}\n`);
      continue;
    }
    await sendMail(cfg, { to, replyTo: null, subject: m.subject, text: m.text, messageId: `<alert-${randomUUID()}@${fromAddress(cfg).split('@')[1]}>` });
  }
  // 原子写入，权限 600 / atomic write, mode 600
  const tmp = `${STATE_FILE}.tmp`;
  await writeFile(tmp, JSON.stringify(state), { mode: 0o600 });
  await rename(tmp, STATE_FILE);
  const bad = results.filter((r) => !r.ok).map((r) => r.id);
  console.log(`检查 ${results.length} 项，异常 ${bad.length}${bad.length ? `（${bad.join(', ')}）` : ''}；发送 ${dry ? 0 : mails.length} 封，超限未发 ${suppressed} / checks ${results.length}, failing ${bad.length}`);
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
