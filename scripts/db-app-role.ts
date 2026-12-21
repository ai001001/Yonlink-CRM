/**
 * 建立或更新运行时数据库角色（上线前安全检查 H1）：应用与定时任务改用非超级用户角色连接，表属主角色只用于迁移与恢复。
 * - 角色：LOGIN、NOSUPERUSER、NOBYPASSRLS、NOCREATEDB、NOCREATEROLE、NOINHERIT，不拥有任何表。
 * - 权限：连接数据库、使用 public schema；全部表 SELECT/INSERT/UPDATE/DELETE（不授予 TRUNCATE、REFERENCES、TRIGGER，也不能改表结构）；
 *   全部序列 USAGE/SELECT；函数 EXECUTE。审计日志只授予 SELECT/INSERT（与只追加触发器双重保障）。
 * - 默认权限：表属主之后新建的表、序列与函数自动按上述方式授权，迁移新增的表无需再执行本脚本（审计表除外，已单独处理）。
 * - 可重复执行：角色已存在时更新属性、密码与授权。
 * - 密码只从环境变量 APP_DB_PASSWORD 读取（由负责人在服务器上设置），不写入日志与仓库。
 * - 只授权模式（APP_DB_GRANTS_ONLY=1）：角色必须已存在，不修改角色属性与密码，只在当前数据库授权。
 *   角色是整个数据库实例共用的，授权却按数据库分别保存：从备份恢复到新数据库、或新建数据库后，用此模式补授权，
 *   不会改动线上正在使用的密码。
 * Create or update the runtime database role (pre-launch review H1): the app and timer jobs connect as a non-superuser;
 * the table-owner role is used only for migrations and restores.
 * - Role: LOGIN, NOSUPERUSER, NOBYPASSRLS, NOCREATEDB, NOCREATEROLE, NOINHERIT; owns no tables.
 * - Grants: CONNECT and schema USAGE; SELECT/INSERT/UPDATE/DELETE on every table (no TRUNCATE, REFERENCES, TRIGGER or DDL);
 *   USAGE/SELECT on sequences; EXECUTE on functions. Audit logs get SELECT/INSERT only (alongside the append-only trigger).
 * - Default privileges: tables, sequences and functions the owner creates later are granted the same way, so new
 *   migrations need no re-run (the audit table is handled separately).
 * - Idempotent: an existing role gets its attributes, password and grants updated.
 * - The password is read only from APP_DB_PASSWORD (set by the owner on the server), never logged or committed.
 * - Grants-only mode (APP_DB_GRANTS_ONLY=1): the role must exist; its attributes and password are left alone and only
 *   the current database is granted. Roles are instance-wide but grants are per database, so use this after restoring
 *   into a new database without touching the password in use.
 *
 * 用法 / usage（以表属主连接 / connect as the table owner）:
 *   DATABASE_URL=<属主连接串 / owner URL> APP_DB_PASSWORD=<密码 / password> [APP_DB_ROLE=yonlink_app] npx tsx scripts/db-app-role.ts
 *   只授权 / grants only: DATABASE_URL=<属主连接到目标库 / owner URL of the target DB> APP_DB_GRANTS_ONLY=1 npx tsx scripts/db-app-role.ts
 */
import 'dotenv/config';
import pg from 'pg';

const url = process.env.DATABASE_URL;
const password = process.env.APP_DB_PASSWORD;
const role = process.env.APP_DB_ROLE ?? 'yonlink_app';
const grantsOnly = process.env.APP_DB_GRANTS_ONLY === '1';
if (!url || (!password && !grantsOnly)) {
  console.error('需要 DATABASE_URL（表属主）与 APP_DB_PASSWORD（只授权模式除外）/ DATABASE_URL (owner) and APP_DB_PASSWORD (unless grants-only) are required');
  process.exit(2);
}
if (!/^[a-z_][a-z0-9_]{0,62}$/.test(role)) {
  console.error('角色名不合法 / invalid role name');
  process.exit(2);
}
if (!grantsOnly && password!.length < 16) {
  console.error('密码至少 16 位 / the password needs at least 16 characters');
  process.exit(2);
}

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const owner = (await client.query<{ u: string; db: string }>('SELECT current_user AS u, current_database() AS db')).rows[0]!;
  if (owner.u === role) throw new Error('请以表属主连接，而不是运行时角色 / connect as the table owner, not the runtime role');
  const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const r = ident(role);
  await client.query('BEGIN');
  const exists = (await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount;
  if (grantsOnly) {
    if (!exists) throw new Error('只授权模式要求角色已存在 / grants-only needs an existing role');
  } else {
    const lit = (await client.query<{ q: string }>('SELECT quote_literal($1) AS q', [password])).rows[0]!.q;
    const attrs = 'LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION';
    await client.query(exists ? `ALTER ROLE ${r} WITH ${attrs} PASSWORD ${lit}` : `CREATE ROLE ${r} WITH ${attrs} PASSWORD ${lit}`);
  }
  await client.query(`GRANT CONNECT ON DATABASE ${ident(owner.db)} TO ${r}`);
  await client.query(`GRANT USAGE ON SCHEMA public TO ${r}`);
  await client.query(`REVOKE CREATE ON SCHEMA public FROM ${r}`);
  await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${r}`);
  await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${r}`);
  await client.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${r}`);
  await client.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${r}`);
  // 审计日志只能读与追加 / audit logs: read and append only
  await client.query(`REVOKE UPDATE, DELETE ON TABLE audit_logs FROM ${r}`);
  // 迁移记录只读 / migration history is read-only
  await client.query(`REVOKE INSERT, UPDATE, DELETE ON TABLE _prisma_migrations FROM ${r}`);
  // 之后由表属主新建的对象自动授权 / objects the owner creates later are granted automatically
  await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${r}`);
  await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${r}`);
  await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO ${r}`);
  await client.query('COMMIT');
  const check = (await client.query('SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = $1', [role])).rows[0];
  const owned = (await client.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public' AND tableowner = $1", [role])).rows[0]!.n;
  const what = grantsOnly ? '已在当前数据库授权（密码未改）/ granted in this database (password unchanged)' : `已${exists ? '更新' : '建立'} / ${exists ? 'updated' : 'created'}`;
  console.log(`角色 ${role} ${what}:`, { database: owner.db, ...check, ownedTables: owned });
} catch (err) {
  await client.query('ROLLBACK').catch(() => undefined);
  console.error(`失败 / failed: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
