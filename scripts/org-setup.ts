/**
 * 正式组织开通：按组织规划文件（JSON，不含任何密码）建立组织、管理员与员工账号，并设置汇报关系。
 * 初始密码随机生成，只写入 CREDENTIALS_OUT 指定的新文件（权限 600），不输出到终端或日志；员工首次登录后须自行修改。
 * 员工账号通过 createUser 创建（与界面新增用户相同的校验，并以首位管理员身份写审计日志）。可重复执行：已在本组织的邮箱跳过。
 * Formal organization setup: creates the organization, admin and employee accounts with reporting lines from a plan
 * file (JSON, no passwords). Initial passwords are random and written only to a new file at CREDENTIALS_OUT (mode
 * 600), never to the terminal or logs; employees change them on first sign-in. Employees are created through
 * createUser (the same validation as the UI, audited as the first admin). Re-runnable: emails already in the
 * organization are skipped.
 *
 * 用法 / usage: ORG_PLAN=deploy/org/永联集团.json CREDENTIALS_OUT=/path/new-file npx tsx scripts/org-setup.ts
 */
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { audit, snapshot } from '../src/server/audit';
import { contextForUser, hashPassword } from '../src/server/auth';
import { prisma } from '../src/server/db';
import { createUser } from '../src/server/modules/users';

/** 规划文件格式 / plan file format */
const planSchema = z.strictObject({
  organization: z.string().trim().min(1).max(200),
  /** 平台运营组织（其系统管理员使用平台管理后台）/ the platform operations organization (its admins use the platform console) */
  platform: z.boolean().default(false),
  users: z
    .array(
      z.strictObject({
        name: z.string().trim().min(1).max(100),
        email: z.email().transform((v) => v.toLowerCase()),
        role: z.enum(['ADMIN', 'MANAGER', 'SALES', 'READONLY']),
        /** 岗位（只用于文档与凭据清单）/ job title (documentation and the credentials list only) */
        title: z.string().max(50),
        /** 汇报上级的邮箱，必须在列表中排在前面 / the manager's email, listed earlier */
        reportsTo: z.email().transform((v) => v.toLowerCase()).nullable(),
      }),
    )
    .min(1),
});

/** 随机初始密码（16 位，URL 安全字符）/ random initial password (16 URL-safe characters) */
const newPassword = () => randomBytes(12).toString('base64url');

const planPath = process.env.ORG_PLAN;
const outPath = process.env.CREDENTIALS_OUT;
if (!planPath || !outPath) throw new Error('需要 ORG_PLAN 与 CREDENTIALS_OUT / ORG_PLAN and CREDENTIALS_OUT are required');
if (existsSync(outPath)) throw new Error('CREDENTIALS_OUT 已存在，不覆盖 / CREDENTIALS_OUT exists; not overwriting');
const plan = planSchema.parse(JSON.parse(readFileSync(planPath, 'utf8')));
const first = plan.users[0]!;
const rest = plan.users.slice(1);
if (first.role !== 'ADMIN' || first.reportsTo) throw new Error('第一位必须是无上级的管理员 / the first user must be an admin without a manager');

// 邮箱全局唯一：在其他组织已存在时中止 / emails are global: abort when one belongs to another organization
const org = (await prisma.organization.findFirst({ where: { name: plan.organization } })) ?? null;
const existing = await prisma.user.findMany({ where: { email: { in: plan.users.map((u) => u.email) } }, select: { email: true, organizationId: true, id: true } });
const foreign = existing.filter((u) => u.organizationId !== org?.id);
if (foreign.length) throw new Error(`邮箱已被其他组织使用 / emails used by another organization: ${foreign.map((u) => u.email).join(', ')}`);
const ids = new Map(existing.map((u) => [u.email, u.id]));

// 先建凭据文件，每建一个账号立即追加一行：中途失败时已建账号的密码也不会丢失
// create the credentials file first and append right after each account, so a failure midway loses no password
writeFileSync(outPath, `# ${plan.organization} 初始密码（分发后删除）/ initial passwords (delete after handing out)\n姓名\t邮箱\t岗位\t初始密码\n`, { mode: 0o600, flag: 'wx' });
let created = 0;
const record = (u: (typeof plan.users)[number], password: string) => {
  appendFileSync(outPath, `${u.name}\t${u.email}\t${u.title}\t${password}\n`);
  created += 1;
};

// 组织与首位管理员 / the organization and the first admin
let orgId = org?.id;
if (!ids.has(first.email)) {
  const password = newPassword();
  const passwordHash = await hashPassword(password);
  const admin = await prisma.$transaction(async (tx) => {
    orgId ??= (await tx.organization.create({ data: { name: plan.organization, isPlatform: plan.platform } })).id;
    const user = await tx.user.create({ data: { organizationId: orgId, email: first.email, name: first.name, role: 'ADMIN', passwordHash, mustChangePassword: true } });
    await audit(tx, { organizationId: orgId, actorId: user.id, action: 'user.create', entityType: 'user', entityId: user.id, changes: { after: snapshot('user', user) } });
    return user;
  });
  ids.set(first.email, admin.id);
  record(first, password);
}
if (!orgId) throw new Error('组织不存在 / organization missing');
const ctx = await contextForUser(orgId, ids.get(first.email)!);
if (!ctx) throw new Error('管理员不可用 / admin unavailable');

// 员工（按顺序，上级先建）/ employees, in order so managers exist first
for (const u of rest) {
  if (ids.has(u.email)) continue;
  const reportsToId = u.reportsTo ? ids.get(u.reportsTo) : null;
  if (u.reportsTo && !reportsToId) throw new Error(`上级须排在前面 / manager must come first: ${u.email}`);
  const password = newPassword();
  const user = await createUser(ctx, { name: u.name, email: u.email, role: u.role, reportsToId, password });
  ids.set(u.email, user.id);
  record(u, password);
}

console.log(`组织 / organization: ${plan.organization}；新建账号 / accounts created: ${created}；已存在跳过 / skipped: ${plan.users.length - created}`);
await prisma.$disconnect();
