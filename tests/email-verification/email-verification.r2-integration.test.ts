/**
 * 注册邮箱验证 第二轮：集成测试（验证邮件经发件队列真实投递到模拟 SMTP，投递后载荷清除；验证邮件计入全系统每日额度；
 * 同一账号并发重新发送只发一封）。
 * Registration email verification round 2: integration tests.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as register from '@/app/api/auth/register/route';
import * as resend from '@/app/api/auth/verify-email/resend/route';
import { hashToken } from '@/server/auth';
import { prisma } from '@/server/db';
import { sweepEmails } from '@/server/modules/emails';
import { startSmtpMock, type SmtpMock } from '../email/smtp-mock';
import { call, resetDb } from '../helpers';
import { BASE_URL, configureMail, latestVerification, unconfigureMail } from '../registration/mail';

let smtp: SmtpMock;
beforeAll(async () => {
  smtp = await startSmtpMock();
});
afterAll(async () => {
  await smtp.close();
});
beforeEach(async () => {
  await resetDb();
  configureMail();
  process.env.SMTP_PORT = String(smtp.port);
  smtp.received.length = 0;
});
afterEach(() => unconfigureMail());

const invite = (code: string) => prisma.inviteCode.create({ data: { codeHash: hashToken(code), expiresAt: new Date(Date.now() + 86_400_000) } });
const reg = (code: string, email: string) => call(register.POST, { body: { inviteCode: code, organization: '投递公司', name: '赵总', email, password: 'Owner-Pass-0001' }, headers: { 'x-forwarded-for': '203.0.113.40' } });

describe('email verification R2', () => {
  it('经发件队列投递到 SMTP，投递后载荷清除 / delivered through the outbox to SMTP; the payload is purged afterwards', { timeout: 180_000 }, async () => {
    await invite('DELIVER-CODE-001');
    expect((await reg('DELIVER-CODE-001', 'deliver@verify.test')).status).toBe(201);
    const { token } = await latestVerification('deliver@verify.test');
    const r = await sweepEmails({ worker: 'test' });
    expect(r.sent).toBe(1);
    expect(smtp.received).toHaveLength(1);
    const msg = smtp.received[0]!;
    expect(msg.to).toContain('deliver@verify.test');
    // 正文为 quoted-printable：去掉软换行、还原 =XX 后再比对 / the body is quoted-printable: drop soft breaks and decode =XX first
    const body = Buffer.from(msg.data.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8');
    expect(body).toContain(`${BASE_URL}/verify-email?token=${token}`);
    const row = await prisma.emailOutbox.findFirstOrThrow({ where: { eventType: 'auth.email_verification' } });
    expect(row).toMatchObject({ status: 'SENT', payloadCiphertext: null, payloadPurgedAt: expect.any(Date) });
  });

  it('验证邮件计入全系统每日额度；并发重新发送只发一封 / verification emails count towards the daily cap; concurrent resends send one', { timeout: 180_000 }, async () => {
    process.env.EMAIL_GLOBAL_DAILY_LIMIT = '2';
    await invite('CAP-CODE-0000001');
    await invite('CAP-CODE-0000002');
    await invite('CAP-CODE-0000003');
    expect((await reg('CAP-CODE-0000001', 'cap1@verify.test')).status).toBe(201);
    expect((await reg('CAP-CODE-0000002', 'cap2@verify.test')).status).toBe(201);
    // 额度已满：第三个注册被拒、邀请码保留 / the cap is full: the third registration is refused and its code kept
    expect((await reg('CAP-CODE-0000003', 'cap3@verify.test')).json.error.details).toEqual({ email: ['global_daily_limit'] });
    // 并发重发（上一封已超过 2 分钟）：只多发一封 / concurrent resends after 2 minutes: exactly one more
    process.env.EMAIL_GLOBAL_DAILY_LIMIT = '10';
    await prisma.emailVerification.updateMany({ data: { createdAt: new Date(Date.now() - 3 * 60_000) } });
    const before = await prisma.emailOutbox.count();
    await Promise.all([1, 2, 3].map(() => call(resend.POST, { body: { email: 'cap1@verify.test' } })));
    expect(await prisma.emailOutbox.count()).toBe(before + 1);
  });
});
