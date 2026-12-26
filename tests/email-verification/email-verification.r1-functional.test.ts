/**
 * 注册邮箱验证 第一轮：功能测试（注册后发验证邮件，链接指向系统地址、令牌只存哈希；验证前不能登录、会话不可用；
 * 令牌无效/已用/过期同一错误；重新发送：旧令牌作废、频率限制、不泄露账号是否存在；发信未配置或达到全系统上限时注册回滚、邀请码不消耗）。
 * Registration email verification round 1: functional tests.
 */
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as login from '@/app/api/auth/login/route';
import * as me from '@/app/api/auth/me/route';
import * as register from '@/app/api/auth/register/route';
import * as resend from '@/app/api/auth/verify-email/resend/route';
import * as verify from '@/app/api/auth/verify-email/route';
import { hashToken } from '@/server/auth';
import { prisma } from '@/server/db';
import { call, resetDb } from '../helpers';
import { BASE_URL, configureMail, latestVerification, unconfigureMail } from '../registration/mail';

const invite = (code: string) => prisma.inviteCode.create({ data: { codeHash: hashToken(code), expiresAt: new Date(Date.now() + 86_400_000) } });
const reg = (code: string, email = 'owner@verify.test') =>
  call(register.POST, { body: { inviteCode: code, organization: '验证公司', name: '王总', email, password: 'Owner-Pass-0001' }, headers: { 'x-forwarded-for': '203.0.113.30' } });
const signIn = () => call(login.POST, { body: { email: 'owner@verify.test', password: 'Owner-Pass-0001' } });
const outboxCount = () => prisma.emailOutbox.count({ where: { eventType: 'auth.email_verification' } });

beforeEach(async () => {
  await resetDb();
  configureMail();
});
afterEach(() => unconfigureMail());

describe('email verification R1', () => {
  it('验证邮件、验证前不能登录、验证后可以登录、令牌一次性 / the email, no sign-in before, sign-in after, single-use token', { timeout: 180_000 }, async () => {
    await invite('VERIFY-CODE-0001');
    expect((await reg('VERIFY-CODE-0001')).status).toBe(201);
    const mail = await latestVerification('owner@verify.test');
    expect(mail.to).toBe('owner@verify.test');
    expect(mail.subject).toContain('验证');
    expect(mail.text).toContain(`${BASE_URL}/verify-email?token=`);
    expect(mail.text).toContain('验证公司');
    expect(mail.recipientHint).not.toContain('owner@verify.test');
    // 令牌只存哈希，不在审计中 / only the hash is stored; never in audits
    const row = await prisma.emailVerification.findFirstOrThrow();
    expect(row.tokenHash).toBe(hashToken(mail.token!));
    expect(JSON.stringify(await prisma.auditLog.findMany())).not.toContain(mail.token!);
    // 验证前：登录 403、手工造的会话也不可用 / before: sign-in 403, even a hand-made session fails
    expect((await signIn()).json.error.details).toEqual({ email: ['unverified'] });
    const user = await prisma.user.findUniqueOrThrow({ where: { email: 'owner@verify.test' } });
    const raw = randomBytes(32).toString('base64url');
    await prisma.session.create({ data: { userId: user.id, tokenHash: hashToken(raw), expiresAt: new Date(Date.now() + 3600_000) } });
    expect((await call(me.GET, { token: raw })).status).toBe(401);
    // 无效令牌 / invalid token
    expect((await call(verify.POST, { body: { token: 'x'.repeat(43) } })).json.error.details).toEqual({ token: ['invalid'] });
    // 验证成功；令牌一次性；可以登录；审计 / success; single use; sign-in works; audited
    const ok = await call(verify.POST, { body: { token: mail.token } });
    expect(ok.status).toBe(200);
    expect(ok.json).toEqual({ email: 'owner@verify.test' });
    expect((await call(verify.POST, { body: { token: mail.token } })).json.error.details).toEqual({ token: ['invalid'] });
    expect((await signIn()).status).toBe(200);
    expect((await call(me.GET, { token: raw })).status).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: 'auth.email_verified', entityId: user.id } })).toBe(1);
  });

  it('过期令牌；重新发送：旧令牌作废、频率限制、不泄露账号 / expiry; resend voids old tokens, is rate-limited and never discloses accounts', { timeout: 180_000 }, async () => {
    await invite('VERIFY-CODE-0002');
    await reg('VERIFY-CODE-0002');
    const first = await latestVerification('owner@verify.test');
    // 过期 / expired
    await prisma.emailVerification.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await call(verify.POST, { body: { token: first.token } })).status).toBe(400);
    // 2 分钟内不重发；把上一封挪到 3 分钟前后再发 / no resend within 2 minutes; move the last one 3 minutes back, then resend
    expect((await call(resend.POST, { body: { email: 'Owner@verify.test' } })).status).toBe(202);
    expect(await outboxCount()).toBe(1);
    await prisma.emailVerification.updateMany({ data: { createdAt: new Date(Date.now() - 3 * 60_000) } });
    expect((await call(resend.POST, { body: { email: 'owner@verify.test' } })).status).toBe(202);
    expect(await outboxCount()).toBe(2);
    const second = await latestVerification('owner@verify.test');
    expect(second.token).not.toBe(first.token);
    // 旧令牌已作废，新令牌可用 / the old token is void; the new one works
    expect(await prisma.emailVerification.count()).toBe(1);
    // 不存在的邮箱、已验证的账号：结果相同、不发信 / unknown email, verified account: same answer, nothing sent
    expect((await call(resend.POST, { body: { email: 'nobody@verify.test' } })).json).toEqual({ ok: true });
    expect((await call(verify.POST, { body: { token: second.token } })).status).toBe(200);
    expect((await call(resend.POST, { body: { email: 'owner@verify.test' } })).json).toEqual({ ok: true });
    expect(await outboxCount()).toBe(2);
    // 24 小时内最多 5 封 / at most five in 24 hours
    const user = await prisma.user.findUniqueOrThrow({ where: { email: 'owner@verify.test' } });
    await prisma.user.update({ where: { id: user.id }, data: { emailVerificationPending: true } });
    await prisma.emailVerification.createMany({ data: [1, 2, 3, 4, 5].map((i) => ({ organizationId: user.organizationId, userId: user.id, tokenHash: hashToken(`old-${i}`), expiresAt: new Date(), createdAt: new Date(Date.now() - i * 10 * 60_000) })) });
    await call(resend.POST, { body: { email: 'owner@verify.test' } });
    expect(await outboxCount()).toBe(2);
  });

  it('发信未配置或达到全系统上限：注册回滚、邀请码不消耗 / email off or the system-wide cap: registration rolls back, the code is kept', { timeout: 180_000 }, async () => {
    const code = await invite('VERIFY-CODE-0003');
    unconfigureMail();
    const off = await reg('VERIFY-CODE-0003');
    expect(off.status).toBe(503);
    expect(off.json.error.details).toEqual({ email: ['not_configured'] });
    configureMail();
    process.env.EMAIL_GLOBAL_DAILY_LIMIT = '1';
    // 已有一封排队中的邮件，占满上限 / one queued email fills the cap
    const org = await prisma.organization.create({ data: { name: '占位' } });
    await prisma.emailOutbox.create({ data: { id: '00000000-0000-4000-8000-0000000000aa', organizationId: org.id, eventType: 'crm.email', idempotencyKey: 'x', recipientHint: 'x***@x', payloadCiphertext: new Uint8Array(32), payloadNonce: new Uint8Array(12), payloadKeyId: 't1', deliverBefore: new Date(Date.now() + 86_400_000) } });
    const full = await reg('VERIFY-CODE-0003');
    expect(full.status).toBe(429);
    expect(full.json.error.details).toEqual({ email: ['global_daily_limit'] });
    expect((await prisma.inviteCode.findUniqueOrThrow({ where: { id: code.id } })).usedAt).toBeNull();
    expect(await prisma.user.count({ where: { email: 'owner@verify.test' } })).toBe(0);
    expect(await prisma.organization.count()).toBe(1);
  });
});
