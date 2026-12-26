/**
 * 注册测试的发信辅助：配置测试专用的发信参数（只入队、不实际投递），并从加密发件队列中解出某个账号的最新验证链接。
 * Mail helpers for registration tests: a test-only email setup (enqueue only, never delivered) and the latest
 * verification link of an account, decrypted from the encrypted outbox.
 */
import { randomBytes } from 'node:crypto';
import { decryptPayload, outboxKeyring } from '@/server/email-crypto';
import { prisma } from '@/server/db';

const KEY = randomBytes(32).toString('base64');
export const BASE_URL = 'https://crm.example.test';

/** 打开测试发信配置 / turn the test email setup on */
export function configureMail(): void {
  Object.assign(process.env, { SMTP_HOST: '127.0.0.1', SMTP_PORT: '1', SMTP_TLS: 'none', SMTP_FROM: '永联CRM <crm@example.test>', EMAIL_OUTBOX_KEYS: `t1:${KEY}`, EMAIL_OUTBOX_ACTIVE_KEY_ID: 't1', APP_BASE_URL: BASE_URL });
}

/** 关闭测试发信配置 / turn the test email setup off */
export function unconfigureMail(): void {
  for (const k of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_TLS', 'SMTP_FROM', 'EMAIL_OUTBOX_KEYS', 'EMAIL_OUTBOX_ACTIVE_KEY_ID', 'APP_BASE_URL', 'EMAIL_GLOBAL_DAILY_LIMIT']) delete process.env[k];
}

/** 某账号最新的验证邮件（收件人、主题、正文、链接中的令牌）/ an account's latest verification email (recipient, subject, text, token) */
export async function latestVerification(email: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { email: email.toLowerCase() } });
  const row = await prisma.emailOutbox.findFirstOrThrow({ where: { eventType: 'auth.email_verification', subjectId: user.id }, orderBy: { createdAt: 'desc' } });
  const payload = decryptPayload<{ to: string; subject: string; text: string }>(
    outboxKeyring(),
    { id: row.id, eventType: row.eventType, organizationId: row.organizationId, idempotencyKey: row.idempotencyKey },
    { ciphertext: row.payloadCiphertext!, nonce: row.payloadNonce!, keyId: row.payloadKeyId! },
  );
  const token = /\/verify-email\?token=([A-Za-z0-9_%-]+)/.exec(payload.text)?.[1];
  return { ...payload, token: token ? decodeURIComponent(token) : undefined, recipientHint: row.recipientHint };
}
