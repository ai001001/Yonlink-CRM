/**
 * 两步验证 第一轮：功能测试（算法：RFC 6238 测试向量、Base32、密钥加密与防篡改、恢复码规范化；设置：状态、开始设置、
 * 错误验证码、确认启用与恢复码、重复设置、API 密钥与演示账号不能设置；登录：密码后只发挑战不发会话、错误验证码、正确验证码
 * 换取会话、验证码不能重放、恢复码一次有效、错 5 次作废挑战、过期挑战；关闭与重新生成恢复码；IP 限制的基础判断：可信客户端 IP、
 * 条目校验与匹配）。
 * Two-step verification round 1: functional tests.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as apiKeys from '@/app/api/api-keys/route';
import * as login from '@/app/api/auth/login/route';
import * as me from '@/app/api/auth/me/route';
import * as mfaLogin from '@/app/api/auth/mfa/route';
import * as leads from '@/app/api/leads/route';
import * as status from '@/app/api/profile/mfa/route';
import * as disable from '@/app/api/profile/mfa/disable/route';
import * as enable from '@/app/api/profile/mfa/enable/route';
import * as regen from '@/app/api/profile/mfa/recovery-codes/route';
import * as setup from '@/app/api/profile/mfa/setup/route';
import { prisma } from '@/server/db';
import { clientIp, ipAllowed, normalizeEntry } from '@/server/ip-access';
import { base32Decode, base32Encode, currentStep, decryptSecret, encryptSecret, recoveryHash, totpAt, verifyTotp } from '@/server/mfa';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;

/** 把系统时间前移若干个时间步（只模拟 Date）/ move the clock forward by some steps (Date only) */
let offset = 0;
const later = (steps = 1) => {
  offset += steps * 30_000;
  vi.setSystemTime(Date.now() + steps * 30_000);
};
/** 当前验证码 / the current code */
const codeOf = (secret: string) => totpAt(secret, currentStep());

/** 为管理员启用两步验证，返回密钥与恢复码 / enable for the admin; returns the secret and recovery codes */
async function enableFor(token: string) {
  const s = (await call(setup.POST, { token })).json as { secret: string };
  const r = await call(enable.POST, { token, body: { code: codeOf(s.secret) } });
  expect(r.status).toBe(200);
  later();
  return { secret: s.secret, codes: r.json.recoveryCodes as string[] };
}
const signIn = (email: string, password: string) => call(login.POST, { body: { email, password } });
const second = (challenge: string, code: string) => call(mfaLogin.POST, { body: { challenge, code } });

beforeEach(async () => {
  await resetDb();
  vi.useFakeTimers({ toFake: ['Date'] });
  offset = 0;
  a = await createTenant('A');
});
afterEach(() => {
  vi.useRealTimers();
});

describe('mfa R1 primitives', () => {
  it('RFC 6238 测试向量、Base32、加密、恢复码 / RFC 6238 vectors, Base32, encryption, recovery codes', () => {
    // RFC 6238 附录 B（SHA1，取后 6 位）/ RFC 6238 appendix B (SHA1, last 6 digits)
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(totpAt(secret, Math.floor(59 / 30))).toBe('287082');
    expect(totpAt(secret, Math.floor(1111111109 / 30))).toBe('081804');
    expect(totpAt(secret, Math.floor(1234567890 / 30))).toBe('005924');
    expect(totpAt(secret, Math.floor(2000000000 / 30))).toBe('279037');
    expect(base32Decode('gezd gnbv gy3t qojq gezd gnbv gy3t qojq').toString()).toBe('12345678901234567890');
    // 校验：前后 1 步可用，2 步外不可用；不晚于上次使用的时间步不可用 / one step of drift; no reuse of earlier steps
    const now = 1234567890 * 1000;
    const step = Math.floor(1234567890 / 30);
    expect(verifyTotp(secret, totpAt(secret, step - 1), null, now)).toBe(step - 1);
    expect(verifyTotp(secret, totpAt(secret, step + 1), null, now)).toBe(step + 1);
    expect(verifyTotp(secret, totpAt(secret, step + 2), null, now)).toBeNull();
    expect(verifyTotp(secret, totpAt(secret, step), step, now)).toBeNull();
    expect(verifyTotp(secret, '12345', null, now)).toBeNull();
    // 加密：每次密文不同，可还原，篡改后解密失败 / encryption: fresh ciphertext, round trip, tampering fails
    const e1 = encryptSecret(secret);
    const e2 = encryptSecret(secret);
    expect(e1).not.toBe(e2);
    expect(e1).not.toContain(secret);
    expect(decryptSecret(e1)).toBe(secret);
    const [iv, tag, ct] = e1.split('.');
    const flipped = Buffer.from(ct!, 'base64');
    flipped[0] = flipped[0]! ^ 1;
    expect(() => decryptSecret([iv, tag, flipped.toString('base64')].join('.'))).toThrow();
    expect(recoveryHash('ABCDE-12345')).toBe(recoveryHash(' abcde12345 '));
  });
});

describe('mfa R1 setup', () => {
  it('开始设置、确认启用、恢复码、重复设置、API 密钥与演示账号 / setup, enable, recovery codes, repeat, API keys, demo accounts', async () => {
    expect((await call(status.GET, { token: a.token })).json).toMatchObject({ enabled: false, recoveryRemaining: 0, required: false, configured: true, demo: false });
    const s = await call(setup.POST, { token: a.token });
    expect(s.json.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(s.json.otpauthUrl).toMatch(/^otpauth:\/\/totp\/Yonlink-CRM%3A.*\?secret=[A-Z2-7]{32}&issuer=Yonlink-CRM&algorithm=SHA1&digits=6&period=30$/);
    // 密钥加密存储，未启用 / the secret is stored encrypted, not yet enabled
    const row = await prisma.user.findUniqueOrThrow({ where: { id: a.user.id } });
    expect(row.mfaSecretEnc).not.toContain(s.json.secret);
    expect(row.mfaEnabledAt).toBeNull();
    expect((await call(enable.POST, { token: a.token, body: { code: '000000' === codeOf(s.json.secret) ? '111111' : '000000' } })).json.error.details).toEqual({ code: ['invalid'] });
    const r = await call(enable.POST, { token: a.token, body: { code: codeOf(s.json.secret) } });
    expect(r.json.recoveryCodes).toHaveLength(10);
    expect(new Set(r.json.recoveryCodes).size).toBe(10);
    for (const c of r.json.recoveryCodes) expect(c).toMatch(/^[a-z2-7]{5}-[a-z2-7]{5}$/);
    const stored = await prisma.mfaRecoveryCode.findMany({ where: { userId: a.user.id } });
    expect(stored.map((x) => x.codeHash).sort()).toEqual(r.json.recoveryCodes.map(recoveryHash).sort());
    expect((await call(status.GET, { token: a.token })).json).toMatchObject({ enabled: true, recoveryRemaining: 10 });
    expect((await call(setup.POST, { token: a.token })).json.error.details).toEqual({ mfa: ['already_enabled'] });
    expect((await call(enable.POST, { token: a.token, body: { code: codeOf(s.json.secret) } })).json.error.details).toEqual({ mfa: ['already_enabled'] });
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: 'auth.mfa_enable' } });
    expect(JSON.stringify(log)).not.toContain(s.json.secret);
    // API 密钥不能设置；演示账号不能设置 / API keys cannot set up; demo accounts cannot either
    const rep = await addUser(a.org.id, 'SALES', '代表');
    const key = (await call(apiKeys.POST, { token: a.token, body: { name: '集成', userId: rep.user.id } })).json.key as string;
    expect((await call(setup.POST, { token: key })).status).toBe(403);
    await prisma.user.update({ where: { id: rep.user.id }, data: { isDemo: true } });
    expect((await call(setup.POST, { token: rep.token })).json.error.details).toEqual({ mfa: ['demo_account'] });
  });
});

describe('mfa R1 sign-in', () => {
  it('挑战、验证码、重放、恢复码、错误上限与过期 / challenge, code, replay, recovery, attempt cap, expiry', async () => {
    const { secret, codes } = await enableFor(a.token);
    const sessionsBefore = await prisma.session.count();
    const first = await signIn(a.user.email, a.password);
    expect(first.status).toBe(200);
    expect(first.json).toEqual({ mfaRequired: true, challenge: expect.any(String) });
    expect(await prisma.session.count()).toBe(sessionsBefore);
    expect((await signIn(a.user.email, 'wrong-password')).status).toBe(401);
    // 错误验证码 / wrong code
    const wrong = await second(first.json.challenge, '000000' === codeOf(secret) ? '111111' : '000000');
    expect(wrong.status).toBe(401);
    expect(wrong.json.error.details).toEqual({ code: ['invalid'] });
    // 正确验证码换取会话 / the right code yields a session
    const code = codeOf(secret);
    const ok = await second(first.json.challenge, code);
    expect(ok.status).toBe(200);
    expect((await call(me.GET, { token: ok.json.token })).json.id).toBe(a.user.id);
    expect(await prisma.loginChallenge.count()).toBe(0);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'auth.login', entityId: a.user.id }, orderBy: { createdAt: 'desc' } });
    expect(audit.changes).toEqual({ method: 'totp' });
    // 同一验证码不能重放 / the same code cannot be replayed
    const again = await signIn(a.user.email, a.password);
    expect((await second(again.json.challenge, code)).status).toBe(401);
    // 恢复码一次有效 / recovery codes work once
    const viaRecovery = await second(again.json.challenge, codes[0]!.toUpperCase());
    expect(viaRecovery.status).toBe(200);
    const third = await signIn(a.user.email, a.password);
    expect((await second(third.json.challenge, codes[0]!)).status).toBe(401);
    expect((await call(status.GET, { token: a.token })).json.recoveryRemaining).toBe(9);
    // 错 5 次作废挑战（之后正确验证码也不行）/ five wrong codes void the challenge
    for (let i = 0; i < 4; i++) expect((await second(third.json.challenge, '99999-99999')).status).toBe(401);
    expect(await prisma.loginChallenge.count()).toBe(0);
    later();
    expect((await second(third.json.challenge, codeOf(secret))).json.error.details).toEqual({ challenge: ['expired'] });
    // 过期挑战；重新登录作废旧挑战 / expired challenges; a new sign-in voids the old challenge
    const fourth = await signIn(a.user.email, a.password);
    const fifth = await signIn(a.user.email, a.password);
    expect((await second(fourth.json.challenge, codeOf(secret))).json.error.details).toEqual({ challenge: ['expired'] });
    later(11);
    expect((await second(fifth.json.challenge, codeOf(secret))).json.error.details).toEqual({ challenge: ['expired'] });
    const failed = await prisma.auditLog.count({ where: { action: 'auth.login_failed', entityId: a.user.id, changes: { path: ['reason'], equals: 'bad_code' } } });
    expect(failed).toBe(7);
    expect(offset).toBeGreaterThan(0);
  });
});

describe('mfa R1 disable and regenerate', () => {
  it('关闭需要密码与验证码；重新生成恢复码作废旧码 / disabling needs password and code; regeneration voids old codes', async () => {
    const { secret, codes } = await enableFor(a.token);
    // 重新生成 / regenerate
    expect((await call(regen.POST, { token: a.token, body: { code: '000000' === codeOf(secret) ? '111111' : '000000' } })).status).toBe(400);
    const fresh = (await call(regen.POST, { token: a.token, body: { code: codeOf(secret) } })).json.recoveryCodes as string[];
    later();
    expect(fresh).toHaveLength(10);
    const ch = (await signIn(a.user.email, a.password)).json.challenge;
    expect((await second(ch, codes[1]!)).status).toBe(401);
    expect((await second(ch, fresh[0]!)).status).toBe(200);
    // 关闭 / disable
    expect((await call(disable.POST, { token: a.token, body: { password: 'nope', code: codeOf(secret) } })).json.error.details).toEqual({ password: ['wrong'] });
    expect((await call(disable.POST, { token: a.token, body: { password: a.password, code: '000000' === codeOf(secret) ? '111111' : '000000' } })).json.error.details).toEqual({ code: ['invalid'] });
    expect((await call(disable.POST, { token: a.token, body: { password: a.password, code: codeOf(secret) } })).status).toBe(204);
    expect((await call(status.GET, { token: a.token })).json).toMatchObject({ enabled: false, recoveryRemaining: 0 });
    expect(await prisma.mfaRecoveryCode.count({ where: { userId: a.user.id } })).toBe(0);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: a.user.id } })).mfaSecretEnc).toBeNull();
    // 关闭后登录直接发会话 / after disabling, sign-in issues a session directly
    expect((await signIn(a.user.email, a.password)).json.token).toEqual(expect.any(String));
    expect((await call(disable.POST, { token: a.token, body: { password: a.password, code: '123456' } })).json.error.details).toEqual({ mfa: ['not_enabled'] });
    expect((await call(leads.GET, { token: a.token })).status).toBe(200);
    const actions = (await prisma.auditLog.findMany({ where: { organizationId: a.org.id, action: { startsWith: 'auth.mfa' } }, orderBy: { createdAt: 'asc' } })).map((l) => l.action);
    expect(actions).toEqual(['auth.mfa_enable', 'auth.mfa_recovery_regenerate', 'auth.mfa_disable']);
  });
});

describe('mfa R1 IP restriction primitives', () => {
  it('可信客户端 IP、条目校验与匹配 / trusted client IP, entry validation and matching', () => {
    const req = (h: Record<string, string>) => new Request('http://localhost/x', { headers: h });
    // 取可信代理追加的最右侧一项，客户端伪造的左侧值不用 / the rightmost entry from the trusted proxy; forged left values are ignored
    expect(clientIp(req({ 'x-forwarded-for': '1.1.1.1, 203.0.113.9' }))).toBe('203.0.113.9');
    expect(clientIp(req({ 'x-forwarded-for': '203.0.113.9' }))).toBe('203.0.113.9');
    expect(clientIp(req({ 'x-forwarded-for': '::ffff:198.51.100.4' }))).toBe('198.51.100.4');
    expect(clientIp(req({ 'x-real-ip': '2001:db8::1' }))).toBe('2001:db8::1');
    expect(clientIp(req({ 'x-forwarded-for': 'not-an-ip' }))).toBeNull();
    expect(clientIp(req({}))).toBeNull();
    // 条目 / entries
    expect(normalizeEntry(' 203.0.113.0/24 ')).toBe('203.0.113.0/24');
    expect(normalizeEntry('2001:db8::/32')).toBe('2001:db8::/32');
    expect(normalizeEntry('198.51.100.7')).toBe('198.51.100.7');
    for (const bad of ['203.0.113.0/33', '2001:db8::/129', '300.1.1.1', '1.2.3.4/x', '1.2.3.4/8/9', 'example.com', '']) expect(normalizeEntry(bad), bad).toBeNull();
    // 匹配：空列表不限制，未知 IP 不允许 / matching: an empty list is open, unknown IPs are refused
    const list = ['203.0.113.0/24', '198.51.100.7', '2001:db8::/32'];
    expect(ipAllowed([], null)).toBe(true);
    expect(ipAllowed(list, '203.0.113.200')).toBe(true);
    expect(ipAllowed(list, '203.0.114.1')).toBe(false);
    expect(ipAllowed(list, '198.51.100.7')).toBe(true);
    expect(ipAllowed(list, '198.51.100.8')).toBe(false);
    expect(ipAllowed(list, '2001:db8:1::5')).toBe(true);
    expect(ipAllowed(list, '2001:db9::5')).toBe(false);
    expect(ipAllowed(list, null)).toBe(false);
  });
});
