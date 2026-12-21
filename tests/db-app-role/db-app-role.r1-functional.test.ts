/**
 * 运行时数据库角色守卫测试（上线前安全检查 H1）：在测试库执行 scripts/db-app-role.ts 后，运行时角色不是超级用户、没有
 * BYPASSRLS、不拥有任何表；可以读写业务数据；不能修改或删除审计日志、不能清空表、不能改表结构或关闭触发器、不能建表；
 * 重复执行可更新密码；缺少参数时拒绝执行。结束时删除测试角色（角色在整个数据库实例中共用）。
 * Runtime database role guard (pre-launch review H1): after scripts/db-app-role.ts runs on the test DB, the runtime role
 * is not a superuser, has no BYPASSRLS and owns no tables; it reads and writes business data; it cannot update or
 * delete audit logs, truncate, alter tables, disable triggers or create tables; re-running updates the password; missing
 * parameters are refused. The test role is dropped at the end (roles are shared across the database instance).
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

const ownerUrl = process.env.DATABASE_URL!;
const ROLE = 'yonlink_app_guard';

/** 以表属主执行脚本 / run the script as the owner */
function runScript(env: Record<string, string>) {
  return execFileSync('npx', ['tsx', 'scripts/db-app-role.ts'], { env: { ...process.env, DATABASE_URL: ownerUrl, APP_DB_ROLE: ROLE, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** 运行时角色的连接 / a runtime-role connection */
async function connect(password: string) {
  const u = new URL(ownerUrl);
  u.username = ROLE;
  u.password = password;
  const c = new pg.Client({ connectionString: u.toString() });
  await c.connect();
  return c;
}

/** 执行并返回成功与否 / run a statement, reporting success */
async function attempt(c: pg.Client, sql: string): Promise<string> {
  try {
    await c.query(sql);
    return 'ok';
  } catch (err) {
    return (err as { code?: string }).code ?? 'error';
  }
}

describe('db app role R1', () => {
  // 角色是整个数据库实例共用的：结束时删除测试角色（含其在各库的授权），不留可登录的角色
  // roles are instance-wide: drop the test role (and its grants in every database) at the end, leaving no login role behind
  afterAll(async () => {
    const owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    try {
      const dbs = (await owner.query<{ datname: string }>("SELECT datname FROM pg_database WHERE NOT datistemplate AND has_database_privilege(datname, 'CONNECT')")).rows.map((r) => r.datname);
      if (!(await owner.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [ROLE])).rowCount) return;
      for (const db of dbs) {
        const u = new URL(ownerUrl);
        u.pathname = `/${db}`;
        const c = new pg.Client({ connectionString: u.toString() });
        await c.connect();
        await c.query(`DROP OWNED BY ${ROLE}`);
        await c.end();
      }
      await owner.query(`DROP ROLE ${ROLE}`);
    } finally {
      await owner.end();
    }
  });

  it('属性与权限 / attributes and privileges', { timeout: 120_000 }, async () => {
    const pw = randomBytes(24).toString('base64url');
    expect(runScript({ APP_DB_PASSWORD: pw })).toContain(ROLE);
    const c = await connect(pw);
    try {
      const attrs = (await c.query('SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = current_user')).rows[0];
      expect(attrs).toEqual({ rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false });
      expect((await c.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user")).rows[0].n).toBe(0);
      // 业务数据可读写（在事务中回滚，不留数据）/ business data is readable and writable (rolled back)
      await c.query('BEGIN');
      expect(await attempt(c, 'SELECT count(*) FROM leads')).toBe('ok');
      expect(await attempt(c, "UPDATE organizations SET name = name WHERE false")).toBe('ok');
      expect(await attempt(c, 'DELETE FROM notifications WHERE false')).toBe('ok');
      await c.query('ROLLBACK');
      // 42501 = 权限不足 / insufficient privilege
      expect(await attempt(c, 'UPDATE audit_logs SET action = action WHERE false')).toBe('42501');
      expect(await attempt(c, 'DELETE FROM audit_logs WHERE false')).toBe('42501');
      expect(await attempt(c, 'DELETE FROM _prisma_migrations WHERE false')).toBe('42501');
      expect(await attempt(c, 'TRUNCATE leads')).toBe('42501');
      expect(await attempt(c, 'ALTER TABLE leads ADD COLUMN guard_x int')).toBe('42501');
      expect(await attempt(c, 'ALTER TABLE audit_logs DISABLE TRIGGER ALL')).toBe('42501');
      expect(await attempt(c, 'CREATE TABLE guard_x (id int)')).toBe('42501');
      expect(await attempt(c, 'CREATE ROLE guard_x')).toBe('42501');
    } finally {
      await c.end();
    }
    // 重复执行：旧密码失效、新密码可用 / re-run: the old password stops working, the new one works
    const pw2 = randomBytes(24).toString('base64url');
    runScript({ APP_DB_PASSWORD: pw2 });
    await expect(connect(pw)).rejects.toThrow();
    await (await connect(pw2)).end();
  });

  it('只授权模式：不改密码 / grants-only keeps the password', { timeout: 120_000 }, async () => {
    const pw = randomBytes(24).toString('base64url');
    runScript({ APP_DB_PASSWORD: pw });
    // 收回一张表的权限，模拟恢复到新库后缺少授权 / revoke one table to mimic a fresh database without grants
    const owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    await owner.query(`REVOKE ALL ON TABLE leads FROM ${ROLE}`);
    await owner.end();
    let c = await connect(pw);
    expect(await attempt(c, 'SELECT count(*) FROM leads')).toBe('42501');
    await c.end();
    expect(runScript({ APP_DB_PASSWORD: '', APP_DB_GRANTS_ONLY: '1' })).toContain('密码未改');
    // 原密码仍可登录，授权已补上 / the old password still works and the grant is back
    c = await connect(pw);
    expect(await attempt(c, 'SELECT count(*) FROM leads')).toBe('ok');
    await c.end();
    // 角色不存在时拒绝 / refused for a missing role
    expect(() => runScript({ APP_DB_PASSWORD: '', APP_DB_GRANTS_ONLY: '1', APP_DB_ROLE: 'yonlink_no_such_role' })).toThrow();
  });

  it('参数校验 / parameter checks', { timeout: 60_000 }, () => {
    expect(() => runScript({ APP_DB_PASSWORD: '' })).toThrow();
    expect(() => runScript({ APP_DB_PASSWORD: 'short' })).toThrow();
    expect(() => runScript({ APP_DB_PASSWORD: randomBytes(24).toString('base64url'), APP_DB_ROLE: 'bad-name;drop' })).toThrow();
  });
});
