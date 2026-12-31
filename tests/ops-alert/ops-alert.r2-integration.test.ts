/**
 * 故障提醒 第二轮：集成测试——以只打印模式运行真实脚本，检查网站探测、备份新旧、状态文件（权限 600）与连续两次失败才提醒。
 * Ops alert round 2: run the real script in dry-run mode against a local HTTP server and temp backup/state dirs.
 */
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const run = promisify(execFile);
let server: Server;
let status = 200;
let base = '';

beforeAll(async () => {
  server = createServer((_req, res) => {
    res.statusCode = status;
    res.end('ok');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

/** 运行一次脚本 / run the script once */
async function once(dir: string, backupDir: string) {
  const { stdout } = await run('npx', ['tsx', 'scripts/ops-alert.ts'], {
    env: { ...process.env, ALERT_DRY_RUN: '1', ALERT_EMAIL_TO: '', APP_BASE_URL: base, ALERT_APP_URL: base, ALERT_STATE_FILE: join(dir, 'state.json'), BACKUP_DIR: backupDir },
    timeout: 60_000,
  });
  return stdout;
}

/** 备份目录名 / a backup dir name for a time */
const name = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z').replace('T', '-');

describe('ops alert R2 script', () => {
  it('网站返回 502 连续两次才打印故障提醒，恢复后打印恢复通知 / alert after 2 failures, then recovery', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'alert-'));
    const backups = join(dir, 'backups');
    mkdirSync(join(backups, name(new Date(Date.now() - 3600_000))), { recursive: true });
    status = 502;
    const first = await once(dir, backups);
    expect(first).not.toContain('【故障】');
    expect(first).toMatch(/异常 \d+（[^）]*site/);
    const second = await once(dir, backups);
    expect(second).toContain('【故障】');
    expect(second).toContain('公网访问');
    expect(second).toContain('返回 502');
    expect(second).not.toContain('每日备份');
    expect(statSync(join(dir, 'state.json')).mode & 0o777).toBe(0o600);
    status = 200;
    const third = await once(dir, backups);
    expect(third).toContain('【已恢复】');
    expect(third).toContain('公网访问');
    expect(JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')).checks.site).toEqual({ fails: 0, alertedAt: null });
  }, 240_000);

  it('最新备份超过 26 小时或没有备份时报告备份异常 / stale or missing backup is reported', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'alert-'));
    const backups = join(dir, 'backups');
    mkdirSync(join(backups, name(new Date(Date.now() - 30 * 3600_000))), { recursive: true });
    status = 200;
    await once(dir, backups);
    const out = await once(dir, backups);
    expect(out).toContain('每日备份');
    expect(out).toMatch(/最新备份 \d{8}-\d{6}Z（3\d\.\d 小时前）/);
    const empty = mkdtempSync(join(tmpdir(), 'alert-'));
    await once(empty, join(empty, 'none'));
    expect(await once(empty, join(empty, 'none'))).toContain('备份目录无法读取');
  }, 240_000);

  it('未设置收件人且非只打印模式时拒绝运行 / refuses without a recipient', async () => {
    await expect(
      run('npx', ['tsx', 'scripts/ops-alert.ts'], { env: { ...process.env, ALERT_DRY_RUN: '', ALERT_EMAIL_TO: '' }, timeout: 60_000 }),
    ).rejects.toMatchObject({ stderr: expect.stringContaining('ALERT_EMAIL_TO') });
  }, 120_000);
});
