/**
 * 两步验证 第二轮：集成测试（管理员重置：权限、自己、未启用、跨组织、注销会话与挑战、审计；组织要求两步验证：须本人先启用、
 * 未启用的用户只能访问设置与个人信息、完成设置后恢复、要求期间不能关闭、演示账号与 API 密钥不受影响、关闭要求写审计、统计；
 * 同一验证码并发提交只产生一个会话；加密密钥未配置时不可用；IP 限制：设置校验、须包含当前 IP、登录与已登录会话与 API 密钥
 * 都受限、演示账号不受限、写审计）。
 * Two-step verification round 2: integration tests.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as reset from '@/app/api/admin/users/[id]/mfa-reset/route';
import * as security from '@/app/api/admin/security/route';
import * as users from '@/app/api/admin/users/route';
import * as apiKeys from '@/app/api/api-keys/route';
import * as login from '@/app/api/auth/login/route';
import * as me from '@/app/api/auth/me/route';
import * as mfaLogin from '@/app/api/auth/mfa/route';
import * as leads from '@/app/api/leads/route';
import * as profile from '@/app/api/profile/route';
import * as status from '@/app/api/profile/mfa/route';
import * as disable from '@/app/api/profile/mfa/disable/route';
import * as enable from '@/app/api/profile/mfa/enable/route';
import * as setup from '@/app/api/profile/mfa/setup/route';
import { prisma } from '@/server/db';
import { currentStep, totpAt } from '@/server/mfa';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const later = () => vi.setSystemTime(Date.now() + 30_000);
const codeOf = (secret: string) => totpAt(secret, currentStep());

/** 启用两步验证 / enable two-step verification */
async function enableFor(token: string) {
  const s = (await call(setup.POST, { token })).json as { secret: string };
  expect((await call(enable.POST, { token, body: { code: codeOf(s.secret) } })).status).toBe(200);
  later();
  return s.secret;
}

beforeEach(async () => {
  await resetDb();
  vi.useFakeTimers({ toFake: ['Date'] });
  a = await createTenant('A');
});
afterEach(() => {
  vi.useRealTimers();
});

describe('mfa R2 admin reset', () => {
  it('管理员重置用户的两步验证 / admins reset a user’s two-step verification', async () => {
    const rep = await addUser(a.org.id, 'SALES', '代表');
    const mgr = await addUser(a.org.id, 'MANAGER', '经理');
    await enableFor(a.token);
    expect((await call(reset.POST, { token: a.token, params: { id: rep.user.id } })).json.error.details).toEqual({ mfa: ['not_enabled'] });
    await enableFor(rep.token);
    expect((await call(reset.POST, { token: a.token, params: { id: a.user.id } })).json.error.details).toEqual({ user: ['self'] });
    expect((await call(reset.POST, { token: mgr.token, params: { id: rep.user.id } })).status).toBe(403);
    const b = await createTenant('B');
    expect((await call(reset.POST, { token: b.token, params: { id: rep.user.id } })).status).toBe(404);
    // 用户列表显示是否启用 / the user list shows the status
    const list = (await call(users.GET, { token: a.token })).json.items as { id: string; mfaEnabled: boolean }[];
    expect(list.find((u) => u.id === rep.user.id)!.mfaEnabled).toBe(true);
    await call(login.POST, { body: { email: rep.user.email, password: 'x' } });
    expect((await call(reset.POST, { token: a.token, params: { id: rep.user.id } })).status).toBe(204);
    expect((await call(me.GET, { token: rep.token })).status).toBe(401);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: rep.user.id } });
    expect(row).toMatchObject({ mfaSecretEnc: null, mfaEnabledAt: null, mfaLastStep: null });
    expect(await prisma.mfaRecoveryCode.count({ where: { userId: rep.user.id } })).toBe(0);
    expect(await prisma.loginChallenge.count({ where: { userId: rep.user.id } })).toBe(0);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: 'user.mfa_reset' } });
    expect(log).toMatchObject({ entityId: rep.user.id, changes: { name: rep.user.name, sessionsRevoked: 1 } });
  });
});

describe('mfa R2 organization policy', () => {
  it('要求全员启用：未启用的用户只能先完成设置 / requiring it: users without it must set it up first', async () => {
    const rep = await addUser(a.org.id, 'SALES', '代表');
    const demo = await addUser(a.org.id, 'SALES', '演示');
    await prisma.user.update({ where: { id: demo.user.id }, data: { isDemo: true } });
    const key = (await call(apiKeys.POST, { token: a.token, body: { name: '集成', userId: rep.user.id } })).json.key as string;
    // 管理员须先启用 / the admin must enable it first
    expect((await call(security.PUT, { token: a.token, body: { requireMfa: true }, method: 'PUT' })).json.error.details).toEqual({ requireMfa: ['enable_own_first'] });
    expect((await call(security.PUT, { token: rep.token, body: { requireMfa: true }, method: 'PUT' })).status).toBe(403);
    const adminSecret = await enableFor(a.token);
    const on = await call(security.PUT, { token: a.token, body: { requireMfa: true }, method: 'PUT' });
    expect(on.json).toMatchObject({ requireMfa: true, activeUsers: 2, mfaEnabled: 1, configured: true });
    // 未启用的用户：业务接口 403，可访问 /me、个人信息与设置 / without it: business APIs 403; me, profile and setup are allowed
    const blocked = await call(leads.GET, { token: rep.token });
    expect(blocked.status).toBe(403);
    expect(blocked.json.error.details).toEqual({ mfa: ['setup_required'] });
    expect((await call(me.GET, { token: rep.token })).json.mfaSetupRequired).toBe(true);
    expect((await call(profile.GET, { token: rep.token })).status).toBe(200);
    expect((await call(status.GET, { token: rep.token })).json).toMatchObject({ enabled: false, required: true });
    // 演示账号与 API 密钥不受影响 / demo accounts and API keys are unaffected
    expect((await call(leads.GET, { token: demo.token })).status).toBe(200);
    expect((await call(me.GET, { token: demo.token })).json.mfaSetupRequired).toBe(false);
    expect((await call(leads.GET, { token: key })).status).toBe(200);
    // 完成设置后恢复 / access returns after setup
    await enableFor(rep.token);
    expect((await call(leads.GET, { token: rep.token })).status).toBe(200);
    expect((await call(me.GET, { token: rep.token })).json.mfaSetupRequired).toBe(false);
    // 要求期间不能关闭 / cannot turn off while required
    expect((await call(disable.POST, { token: a.token, body: { password: a.password, code: codeOf(adminSecret) } })).json.error.details).toEqual({ mfa: ['required'] });
    // 取消要求，写审计 / lift the requirement, audited
    expect((await call(security.PUT, { token: a.token, body: { requireMfa: false }, method: 'PUT' })).json.requireMfa).toBe(false);
    const logs = await prisma.auditLog.findMany({ where: { organizationId: a.org.id, action: 'security.update' }, orderBy: { createdAt: 'asc' } });
    expect(logs.map((l) => l.changes)).toEqual([{ fields: { requireMfa: [false, true] } }, { fields: { requireMfa: [true, false] } }]);
    // 其他组织不受影响 / other organizations are unaffected
    const b = await createTenant('B');
    expect((await call(leads.GET, { token: b.token })).status).toBe(200);
    expect((await call(security.GET, { token: b.token })).json.requireMfa).toBe(false);
  });
});

describe('mfa R2 concurrency and configuration', () => {
  it('同一验证码并发提交只产生一个会话；未配置加密密钥时不可用 / one session for a code sent twice concurrently; unavailable without the key', async () => {
    const secret = await enableFor(a.token);
    for (let round = 0; round < 3; round++) {
      const c1 = (await call(login.POST, { body: { email: a.user.email, password: a.password } })).json.challenge as string;
      // 第二个挑战会作废第一个，所以并发提交同一挑战 / a new challenge voids the old one, so submit the same challenge twice
      const code = codeOf(secret);
      const before = await prisma.session.count();
      const results = await Promise.all([call(mfaLogin.POST, { body: { challenge: c1, code } }), call(mfaLogin.POST, { body: { challenge: c1, code } })]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
      expect(await prisma.session.count()).toBe(before + 1);
      later();
    }
    const saved = process.env.MFA_ENCRYPTION_KEY;
    try {
      delete process.env.MFA_ENCRYPTION_KEY;
      const rep = await addUser(a.org.id, 'SALES', '代表');
      const r = await call(setup.POST, { token: rep.token });
      expect(r.status).toBe(503);
      expect(r.json.error.details).toEqual({ mfa: ['not_configured'] });
      expect((await call(status.GET, { token: rep.token })).json.configured).toBe(false);
    } finally {
      process.env.MFA_ENCRYPTION_KEY = saved;
    }
  });
});

describe('mfa R2 IP restriction', () => {
  it('允许的 IP：设置、登录、会话、API 密钥、演示账号与审计 / allowed IPs: settings, sign-in, sessions, API keys, demo accounts, audit', async () => {
    const office = { 'x-forwarded-for': '203.0.113.20' };
    const home = { 'x-forwarded-for': '198.51.100.9' };
    // 登录接口校验邮箱格式，标签用英文 / sign-in validates the email, so use an ASCII label
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const demo = await addUser(a.org.id, 'SALES', '演示');
    await prisma.user.update({ where: { id: demo.user.id }, data: { isDemo: true } });
    const key = (await call(apiKeys.POST, { token: a.token, body: { name: '集成', userId: rep.user.id } })).json.key as string;
    const put = (allowedIps: string[], headers = office) => call(security.PUT, { token: a.token, body: { allowedIps }, method: 'PUT', headers });
    // 校验：不合法条目、必须包含当前 IP、当前 IP 未知 / validation: invalid entries, current IP included, unknown current IP
    expect((await put(['203.0.113.0/24', 'bad'])).json.error.details).toEqual({ 'allowedIps.1': ['invalid'] });
    expect((await put(['198.51.100.0/24'])).json.error.details).toEqual({ allowedIps: ['current_ip_not_included'] });
    expect((await call(security.PUT, { token: a.token, body: { allowedIps: ['203.0.113.0/24'] }, method: 'PUT' })).json.error.details).toEqual({ allowedIps: ['current_ip_unknown'] });
    expect((await call(security.PUT, { token: rep.token, body: { allowedIps: [] }, method: 'PUT', headers: office })).status).toBe(403);
    const saved = await put([' 203.0.113.0/24 ', '203.0.113.0/24', '', '2001:db8::/32']);
    expect(saved.json).toMatchObject({ allowedIps: ['203.0.113.0/24', '2001:db8::/32'], currentIp: '203.0.113.20' });
    // 已登录会话：办公网可用，家里不可用，伪造的左侧值无效 / sessions: office yes, home no, forged left values ignored
    expect((await call(leads.GET, { token: rep.token, headers: office })).status).toBe(200);
    const blocked = await call(leads.GET, { token: rep.token, headers: home });
    expect(blocked.status).toBe(403);
    expect(blocked.json.error.details).toEqual({ ip: ['not_allowed'] });
    expect((await call(leads.GET, { token: rep.token, headers: { 'x-forwarded-for': '203.0.113.20, 198.51.100.9' } })).status).toBe(403);
    expect((await call(leads.GET, { token: rep.token })).status).toBe(403);
    // API 密钥同样受限；演示账号不受限 / API keys too; demo accounts are exempt
    expect((await call(leads.GET, { token: key, headers: home })).status).toBe(403);
    expect((await call(leads.GET, { token: key, headers: office })).status).toBe(200);
    expect((await call(leads.GET, { token: demo.token, headers: home })).status).toBe(200);
    // 登录：家里被拒绝并写审计，办公网可以 / sign-in: refused from home and audited, allowed from the office
    await prisma.user.update({ where: { id: rep.user.id }, data: { passwordHash: (await prisma.user.findUniqueOrThrow({ where: { id: a.user.id } })).passwordHash } });
    const refused = await call(login.POST, { body: { email: rep.user.email, password: a.password }, headers: home });
    expect(refused.status).toBe(403);
    expect(refused.json.error.details).toEqual({ ip: ['not_allowed'] });
    expect(await prisma.auditLog.count({ where: { action: 'auth.login_failed', entityId: rep.user.id, changes: { path: ['reason'], equals: 'ip_blocked' } } })).toBe(1);
    expect((await call(login.POST, { body: { email: rep.user.email, password: a.password }, headers: office })).json.token).toEqual(expect.any(String));
    // 管理员自己也受限：不能从被限制的网络修改；从办公网清空即不限制 / admins are restricted too; clearing from the office lifts it
    expect((await put([], home)).status).toBe(403);
    expect((await put([])).json.allowedIps).toEqual([]);
    expect((await call(leads.GET, { token: rep.token, headers: home })).status).toBe(200);
    const logs = await prisma.auditLog.findMany({ where: { organizationId: a.org.id, action: 'security.update' }, orderBy: { createdAt: 'asc' } });
    expect(logs.map((l) => l.changes)).toEqual([{ fields: { allowedIps: [[], ['203.0.113.0/24', '2001:db8::/32']] } }, { fields: { allowedIps: [['203.0.113.0/24', '2001:db8::/32'], []] } }]);
  });
});
