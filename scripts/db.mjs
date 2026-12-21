/**
 * 本地 PostgreSQL（embedded-postgres，支持 linux-arm64）管理脚本。
 * Local PostgreSQL manager based on embedded-postgres (linux-arm64 supported).
 *
 * 用法 / Usage:
 *   node scripts/db.mjs start   # 首次运行自动生成 .env 并初始化 / first run generates .env and initialises
 *
 * 数据目录位于仓库外（默认 ~/yonlink-data/mvp），密码随机生成并只写入 .env（已被 .gitignore 忽略）。
 * Data lives outside the repo (default ~/yonlink-data/mvp); passwords are random and only written to .env (git-ignored).
 *
 * 独立实例（生产配置检查 P1）：设置 YONLINK_DB_ENV 指向另一个配置文件即可启动另一个实例（独立的数据目录、端口与
 * 超级用户密码）；该文件必须已存在（不会自动生成），首次初始化时创建 PG_DATABASES 中列出的数据库（逗号分隔）。
 * Separate instances (production review P1): point YONLINK_DB_ENV at another config file to run another instance (its
 * own data directory, port and superuser password); the file must exist (never generated) and PG_DATABASES (comma
 * separated) lists the databases created on first initialisation.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';

const root = resolve(import.meta.dirname, '..');
const custom = process.env.YONLINK_DB_ENV;
const envFile = custom ? resolve(custom) : join(root, '.env');

/**
 * 读取或生成 .env。
 * Read .env, generating it with random secrets when missing.
 * @returns {Record<string, string>}
 */
function loadEnv() {
  if (custom && !existsSync(envFile)) {
    console.error('找不到实例配置 / instance config not found:', envFile);
    process.exit(2);
  }
  if (!existsSync(envFile)) {
    const pw = randomBytes(18).toString('base64url');
    const port = 54330;
    const lines = [
      '# 永联CRM 本地环境（自动生成，勿提交）/ Yonlink-CRM local env (generated, never commit)',
      `YONLINK_DATA_DIR=${join(homedir(), 'yonlink-data', 'mvp')}`,
      `PG_PORT=${port}`,
      'PG_USER=yonlink',
      `PG_PASSWORD=${pw}`,
      `DATABASE_URL=postgresql://yonlink:${pw}@127.0.0.1:${port}/yonlink_mvp_dev`,
      `TEST_DATABASE_URL=postgresql://yonlink:${pw}@127.0.0.1:${port}/yonlink_mvp_test`,
      '',
    ];
    writeFileSync(envFile, lines.join('\n'), { mode: 0o600 });
    console.log('已生成 .env / generated .env');
  }
  return Object.fromEntries(
    readFileSync(envFile, 'utf8')
      .split('\n')
      .filter((l) => l && !l.startsWith('#') && l.includes('='))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );
}

const env = loadEnv();
for (const k of ['YONLINK_DATA_DIR', 'PG_PORT', 'PG_USER', 'PG_PASSWORD']) {
  if (!env[k]) {
    console.error('实例配置缺少 / instance config is missing:', k);
    process.exit(2);
  }
}
const databaseDir = join(env.YONLINK_DATA_DIR, 'postgres');
const pg = new EmbeddedPostgres({
  databaseDir,
  user: env.PG_USER,
  password: env.PG_PASSWORD,
  port: Number(env.PG_PORT),
  persistent: true,
  // 仅监听本机 / listen on localhost only
  postgresFlags: ['-c', 'listen_addresses=127.0.0.1'],
});

const cmd = process.argv[2] ?? 'start';
if (cmd !== 'start') {
  console.error('未知命令 / unknown command:', cmd);
  process.exit(1);
}

const fresh = !existsSync(join(databaseDir, 'PG_VERSION'));
if (fresh) {
  console.log('初始化数据目录 / initialising', databaseDir);
  await pg.initialise();
}
await pg.start();
if (fresh) {
  const names = (env.PG_DATABASES ?? 'yonlink_mvp_dev,yonlink_mvp_test').split(',').map((s) => s.trim()).filter(Boolean);
  for (const name of names) {
    if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name)) throw new Error(`数据库名不合法 / invalid database name: ${name}`);
    await pg.createDatabase(name);
  }
}
console.log(`PostgreSQL 已启动 / started on 127.0.0.1:${env.PG_PORT}`);

const stop = async () => {
  await pg.stop();
  console.log('PostgreSQL 已停止 / stopped');
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
