/**
 * 首次登录强制改密码 第二轮：集成测试（与组织要求两步验证同时生效时先改密码、再设置两步验证；API 密钥不受影响；
 * 组织开通脚本建立的账号须改密码；补标记脚本只标记从未自行改过密码的账号，可重复执行）。
 * Forced password change round 2: integration tests.
 */
import { execFileSync } from 'node:child_process';
import { beforeEach, describe, expect, it } from 'vitest';
import * as users from '@/app/api/admin/users/route';
import * as apiKeys from '@/app/api/api-keys/route';
import * as login from '@/app/api/auth/login/route';
import * as me from '@/app/api/auth/me/route';
import * as leads from '@/app/api/leads/route';
import * as password from '@/app/api/profile/password/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('forced password change R2', () => {
  it('与两步验证要求同时生效：先改密码，再设置两步验证；API 密钥不受影响 / with required two-step: password first, then two-step; API keys unaffected', async () => {
    // 准备：先建账号与 API 密钥，再让组织要求两步验证（启用流程另有测试，这里直接设置）
    // setup: the account and API key first, then the organization requires two-step (enabling is tested elsewhere)
    expect((await call(users.POST, { token: a.token, body: { name: '新员工', email: 'both@yonlink.test', role: 'SALES', password: 'Initial-Pass-01' } })).status).toBe(201);
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const key = (await call(apiKeys.POST, { token: a.token, body: { name: '集成', userId: rep.user.id } })).json.key as string;
    await prisma.organization.update({ where: { id: a.org.id }, data: { requireMfa: true } });
    const token = (await call(login.POST, { body: { email: 'both@yonlink.test', password: 'Initial-Pass-01' } })).json.token as string;
    expect((await call(me.GET, { token })).json).toMatchObject({ passwordChangeRequired: true, mfaSetupRequired: true });
    expect((await call(leads.GET, { token })).json.error.details).toEqual({ password: ['change_required'] });
    // 改密码可以进行；改完后转为两步验证要求 / the change is allowed; afterwards the two-step requirement applies
    expect((await call(password.POST, { token, body: { currentPassword: 'Initial-Pass-01', newPassword: 'My-Own-Pass-03' } })).status).toBe(200);
    expect((await call(me.GET, { token })).json).toMatchObject({ passwordChangeRequired: false, mfaSetupRequired: true });
    expect((await call(leads.GET, { token })).json.error.details).toEqual({ mfa: ['setup_required'] });

    // API 密钥：绑定的用户须改密码时仍可用（集成不经过登录）/ API keys work while the bound user must change the password (integrations do not sign in)
    await prisma.user.update({ where: { id: rep.user.id }, data: { mustChangePassword: true } });
    expect((await call(leads.GET, { token: key })).status).toBe(200);
  });

  it('组织开通脚本与补标记脚本 / the organization setup and flagging scripts', async () => {
    // 补标记：从未自行改过密码的账号被标记；改过的、演示的、停用的跳过；再次执行不重复 / flagging: never-changed accounts are flagged; changed, demo and inactive skipped; re-runs are no-ops
    const fresh = await addUser(a.org.id, 'SALES', 'fresh');
    const changed = await addUser(a.org.id, 'SALES', 'changed');
    const demo = await addUser(a.org.id, 'SALES', 'demo');
    const gone = await addUser(a.org.id, 'SALES', 'gone');
    await prisma.user.update({ where: { id: demo.user.id }, data: { isDemo: true } });
    await prisma.user.update({ where: { id: gone.user.id }, data: { isActive: false } });
    await prisma.auditLog.create({ data: { organizationId: a.org.id, actorId: changed.user.id, action: 'user.change_password', entityType: 'user', entityId: changed.user.id } });
    const env = { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL, ORG_NAME: a.org.name, ACTOR_EMAIL: a.user.email };
    const run = () => execFileSync('npx', ['tsx', 'scripts/org-require-password-change.ts'], { env, encoding: 'utf8' });
    expect(run()).toContain('flagged: 2');
    const flags = Object.fromEntries((await prisma.user.findMany({ where: { organizationId: a.org.id }, select: { id: true, mustChangePassword: true } })).map((u) => [u.id, u.mustChangePassword]));
    expect(flags).toEqual({ [a.user.id]: true, [fresh.user.id]: true, [changed.user.id]: false, [demo.user.id]: false, [gone.user.id]: false });
    expect(await prisma.auditLog.count({ where: { organizationId: a.org.id, action: 'user.update', actorId: a.user.id } })).toBe(2);
    expect(run()).toContain('flagged: 0');
    // 被标记后旧会话也须先改密码 / existing sessions must change the password once flagged
    expect((await call(leads.GET, { token: fresh.token })).status).toBe(403);
  });
});
