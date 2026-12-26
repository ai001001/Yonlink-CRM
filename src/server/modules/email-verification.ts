/**
 * 注册邮箱验证：用邀请码注册公司后，向注册邮箱发送验证链接；点击链接前该账号不能登录。
 * - 令牌只存 SHA-256 哈希，24 小时有效，一次性；重新发送时旧的未用令牌作废。
 * - 验证邮件走加密发件队列，计入全系统每日发信上限。
 * - 重新发送：同一账号 2 分钟内最多 1 封、24 小时内最多 5 封；按 IP 限制请求次数；无论邮箱是否存在都返回相同结果。
 * Registration email verification: after registering a company with an invite code, a verification link is sent to
 * the registrant's email; the account cannot sign in until it is used. Tokens are SHA-256 hashes, valid for 24 hours
 * and single use; resending voids older unused tokens. Emails go through the encrypted outbox and count towards the
 * system-wide daily cap. Resending: at most one per 2 minutes and five per 24 hours per account, limited per IP, with
 * the same answer whether or not the email exists.
 */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '@/generated/prisma/client';
import { audit, type RequestMeta } from '../audit';
import { hashToken } from '../auth';
import { prisma } from '../db';
import { ApiError } from '../errors';
import { enqueueSystemEmail } from './emails';

const TOKEN_TTL_MS = 24 * 3600_000;
const RESEND_INTERVAL_MS = 2 * 60_000;
const RESEND_PER_DAY = 5;
const EVENT = 'auth.email_verification';

/** 验证 / verify */
export const verifySchema = z.strictObject({ token: z.string().trim().min(20).max(200) });
/** 重新发送 / resend */
export const resendSchema = z.strictObject({ email: z.email().max(254).transform((v) => v.toLowerCase()) });

const MAX_REQUESTS = 20;
const WINDOW_MS = 15 * 60 * 1000;
const requests = new Map<string, { count: number; resetAt: number }>();

/** 清空限流状态（仅供测试）/ reset the limiter (tests only) */
export function resetVerificationLimiter(): void {
  requests.clear();
}

/** 按 IP 计数，超过上限返回 429 / count per IP; 429 above the limit */
function limit(meta?: RequestMeta): void {
  const key = meta?.ip ?? 'unknown';
  const now = Date.now();
  const entry = requests.get(key);
  if (entry && entry.resetAt > now && entry.count >= MAX_REQUESTS) throw new ApiError(429, 'RATE_LIMITED', 'Too many requests');
  requests.set(key, { count: entry && entry.resetAt > now ? entry.count + 1 : 1, resetAt: entry && entry.resetAt > now ? entry.resetAt : now + WINDOW_MS });
}

/**
 * 系统地址（验证链接用）：优先 APP_BASE_URL，否则取请求的主机名（经反向代理时为访问的域名）。
 * The app's base URL for links: APP_BASE_URL first, else the request host (the visited domain behind the proxy).
 */
export function appBaseUrl(req: Request): string {
  const configured = process.env.APP_BASE_URL?.trim().replace(/\/+$/, '');
  if (configured) return configured;
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? new URL(req.url).host;
  const proto = req.headers.get('x-forwarded-proto') ?? new URL(req.url).protocol.replace(':', '');
  return `${proto}://${host}`;
}

/**
 * 生成验证令牌并把验证邮件放入发件队列（在调用方事务内；旧的未用令牌作废）。
 * Issue a verification token and enqueue the email (inside the caller's transaction; older unused tokens are voided).
 */
export async function issueVerification(tx: Prisma.TransactionClient, input: { organizationId: string; userId: string; email: string; name: string; organization: string; baseUrl: string }): Promise<void> {
  const token = randomBytes(32).toString('base64url');
  await tx.emailVerification.deleteMany({ where: { userId: input.userId, usedAt: null } });
  await tx.emailVerification.create({ data: { organizationId: input.organizationId, userId: input.userId, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + TOKEN_TTL_MS) } });
  const link = `${input.baseUrl}/verify-email?token=${encodeURIComponent(token)}`;
  await enqueueSystemEmail(tx, {
    organizationId: input.organizationId,
    eventType: EVENT,
    to: input.email,
    subjectType: 'user',
    subjectId: input.userId,
    subject: '永联CRM：请验证你的邮箱 / Verify your email',
    text: [
      `${input.name}，你好：`,
      '',
      `你正在开通“${input.organization}”。请在 24 小时内点击下面的链接验证邮箱，验证后即可登录：`,
      link,
      '',
      '如果不是你本人操作，请忽略这封邮件。',
      '',
      `Hello ${input.name},`,
      '',
      `You are opening "${input.organization}". Open the link above within 24 hours to verify your email, then sign in.`,
      'If this was not you, please ignore this email.',
    ].join('\n'),
  });
}

/**
 * 验证邮箱：令牌有效、未用、未过期时标记已验证（可以登录），令牌作废，写审计。
 * Verify the email: with a valid, unused, unexpired token the account is marked verified (may sign in); the token is used up; audited.
 * @throws ApiError 400 令牌无效 invalid（不区分不存在、已用、过期）/ invalid token (no distinction)
 */
export async function verifyEmail(input: z.infer<typeof verifySchema>, meta?: RequestMeta) {
  limit(meta);
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string; user_id: string; organization_id: string; expires_at: Date; used_at: Date | null }[]>`
      SELECT id, user_id, organization_id, expires_at, used_at FROM email_verifications WHERE token_hash = ${hashToken(input.token)} FOR UPDATE`;
    const row = rows[0];
    if (!row || row.used_at || row.expires_at.getTime() <= Date.now()) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid verification link', { token: ['invalid'] });
    await tx.emailVerification.update({ where: { id: row.id }, data: { usedAt: new Date() } });
    const user = await tx.user.update({ where: { id: row.user_id }, data: { emailVerificationPending: false }, select: { id: true, email: true } });
    await audit(tx, { organizationId: row.organization_id, actorId: user.id, action: 'auth.email_verified', entityType: 'auth', entityId: user.id, meta });
    return { email: user.email };
  });
}

/**
 * 重新发送验证邮件。邮箱不存在、已验证或发送过于频繁时都返回相同结果（不泄露账号是否存在）；全系统发信上限已满时同样不发。
 * Resend the verification email. Unknown, already verified or too-frequent requests get the same answer (no account
 * disclosure); nothing is sent when the system-wide cap is full either.
 */
export async function resendVerification(input: z.infer<typeof resendSchema>, baseUrl: string, meta?: RequestMeta): Promise<{ ok: true }> {
  limit(meta);
  const user = await prisma.user.findUnique({ where: { email: input.email }, select: { id: true, name: true, email: true, organizationId: true, emailVerificationPending: true, isActive: true, organization: { select: { name: true } } } });
  if (!user || !user.emailVerificationPending || !user.isActive) return { ok: true };
  try {
    await prisma.$transaction(async (tx) => {
      // 同一账号的重新发送串行判断频率 / per-account resends are checked serially
      await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtextextended(${`verify:${user.id}`}, 0))`;
      const now = Date.now();
      const recent = await tx.emailVerification.findMany({ where: { userId: user.id, createdAt: { gte: new Date(now - 24 * 3600_000) } }, select: { createdAt: true }, orderBy: { createdAt: 'desc' } });
      if (recent.length >= RESEND_PER_DAY || (recent[0] && now - recent[0].createdAt.getTime() < RESEND_INTERVAL_MS)) return;
      await issueVerification(tx, { organizationId: user.organizationId, userId: user.id, email: user.email, name: user.name, organization: user.organization.name, baseUrl });
      await audit(tx, { organizationId: user.organizationId, actorId: user.id, action: 'auth.verification_resent', entityType: 'auth', entityId: user.id, meta });
    });
  } catch (err) {
    // 发信上限已满或未配置：不告诉请求方（结果相同），只记录 / cap full or not configured: same answer, logged only
    if (err instanceof ApiError && (err.status === 429 || err.status === 503)) console.error(`验证邮件未发送 / verification not sent: ${err.message}`);
    else throw err;
  }
  return { ok: true };
}
