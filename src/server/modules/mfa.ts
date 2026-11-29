/**
 * 两步验证与登录安全（对标 Zoho 的 Two-Factor Authentication 与组织安全策略）：
 * - 个人：在“个人设置”中扫描二维码（或手工输入密钥）绑定验证器 App，输入验证码确认后启用，同时生成 10 个一次性恢复码（只显示一次，
 *   只存哈希）；可重新生成恢复码；关闭需当前密码与验证码（或恢复码）。演示账号不能启用（演示环境一键登录）。
 * - 登录：启用后密码正确只发第二步挑战（5 分钟、最多错 5 次），凭验证码或恢复码换取会话；验证码不能重复使用。
 * - 管理员：可为丢失设备的用户重置两步验证（同时注销其会话，不能重置自己）；可要求全组织启用，未启用的用户登录后只能先完成设置
 *   （需管理员本人先启用）。所有变化写审计，审计中不含密钥、验证码与恢复码。
 * - 密钥用 AES-256-GCM 加密存储，加密密钥只来自环境变量。API 密钥不受两步验证影响（独立凭据）。
 * Two-step verification and sign-in security (cf. Zoho TFA and organization security policies). Users bind an
 * authenticator app from their profile (QR code or manual key), confirm with a code, and receive ten single-use
 * recovery codes (shown once, hashed). Codes can be regenerated; turning it off needs the current password and a code.
 * Demo accounts cannot enable it. Sign-in then issues a second-step challenge (5 minutes, five attempts) exchanged for a
 * session with a code or a recovery code; codes cannot be replayed. Admins can reset a user's setup (revoking their
 * sessions, never their own) and require it organization-wide (after enabling their own); users without it must set it
 * up first. Everything is audited without secrets or codes. Secrets are AES-256-GCM encrypted with a key from the
 * environment. API keys are separate credentials and are not affected.
 */
import { verify } from '@node-rs/argon2';
import { z } from 'zod';
import type { Prisma } from '@/generated/prisma/client';
import { audit, by } from '../audit';
import { requireSession, type AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import { decryptSecret, encryptSecret, mfaConfigured, newRecoveryCodes, newSecret, otpauthUrl, recoveryHash, verifyTotp } from '../mfa';
import { ipAllowed, MAX_ALLOWED_IPS, normalizeEntry } from '../ip-access';
import { requirePermission } from '../permissions';

/** 验证码输入 / a code */
const code = z.string().trim().min(6).max(20);
/** 确认启用 / confirm enabling */
export const mfaEnableSchema = z.strictObject({ code });
/** 关闭 / turn off */
export const mfaDisableSchema = z.strictObject({ password: z.string().min(1).max(200), code });
/** 重新生成恢复码 / regenerate recovery codes */
export const mfaRegenerateSchema = z.strictObject({ code });
/** 组织安全设置 / organization security settings */
export const securityUpdateSchema = z
  .strictObject({ requireMfa: z.boolean(), allowedIps: z.array(z.string().max(60)).max(MAX_ALLOWED_IPS) })
  .partial()
  .refine((v) => v.requireMfa !== undefined || v.allowedIps !== undefined, { message: 'empty', path: ['requireMfa'] });

const conflict = (key: string, reason: string) => new ApiError(409, 'CONFLICT', 'Two-step verification state conflict', { [key]: [reason] });
const badCode = () => new ApiError(400, 'VALIDATION_ERROR', 'Invalid verification code', { code: ['invalid'] });

/** 读取当前用户 / load the current user */
const me = (ctx: AuthContext) =>
  prisma.user.findUniqueOrThrow({ where: { id: ctx.userId }, select: { id: true, email: true, isDemo: true, passwordHash: true, mfaSecretEnc: true, mfaEnabledAt: true, mfaLastStep: true, organization: { select: { requireMfa: true } } } });

/**
 * 校验当前用户的验证码或恢复码（在事务中：锁定用户行，验证码更新最近时间步，恢复码标记已用）。
 * Check the user's code or recovery code inside a transaction (locks the row; codes advance the last step, recovery
 * codes are marked used).
 */
async function consumeCode(tx: Prisma.TransactionClient, userId: string, secretEnc: string, input: string): Promise<boolean> {
  const [row] = await tx.$queryRaw<{ last: bigint | null }[]>`SELECT mfa_last_step AS last FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
  const step = verifyTotp(decryptSecret(secretEnc), input, row?.last == null ? null : Number(row.last));
  if (step !== null) {
    await tx.user.update({ where: { id: userId }, data: { mfaLastStep: BigInt(step) } });
    return true;
  }
  const used = await tx.mfaRecoveryCode.updateMany({ where: { userId, codeHash: recoveryHash(input), usedAt: null }, data: { usedAt: new Date() } });
  return used.count > 0;
}

/** 写入新的恢复码（替换旧的）/ store new recovery codes (replacing the old ones) */
async function replaceRecoveryCodes(tx: Prisma.TransactionClient, userId: string): Promise<string[]> {
  const codes = newRecoveryCodes();
  await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
  await tx.mfaRecoveryCode.createMany({ data: codes.map((c) => ({ userId, codeHash: recoveryHash(c) })) });
  return codes;
}

/**
 * 当前用户的两步验证状态。
 * The current user's two-step verification status.
 */
export async function mfaStatus(ctx: AuthContext) {
  const u = await me(ctx);
  const remaining = u.mfaEnabledAt ? await prisma.mfaRecoveryCode.count({ where: { userId: u.id, usedAt: null } }) : 0;
  return { enabled: !!u.mfaEnabledAt, enabledAt: u.mfaEnabledAt, recoveryRemaining: remaining, required: u.organization.requireMfa && !u.isDemo, configured: mfaConfigured(), demo: u.isDemo };
}

/**
 * 开始设置：生成新的待确认密钥，返回密钥与 otpauth 地址（用于二维码）。只能用浏览器会话；已启用时 409。
 * Start setup: create a pending secret and return it with the otpauth URI (for the QR code). Session only; 409 when
 * already enabled.
 */
export async function startMfaSetup(ctx: AuthContext) {
  requireSession(ctx);
  const u = await me(ctx);
  if (u.isDemo) throw new ApiError(403, 'FORBIDDEN', 'Demo accounts cannot enable two-step verification', { mfa: ['demo_account'] });
  if (u.mfaEnabledAt) throw conflict('mfa', 'already_enabled');
  const secret = newSecret();
  await prisma.user.update({ where: { id: u.id }, data: { mfaSecretEnc: encryptSecret(secret), mfaLastStep: null } });
  return { secret, otpauthUrl: otpauthUrl(secret, u.email) };
}

/**
 * 确认启用：校验待确认密钥的验证码，启用并生成恢复码（只返回这一次）。
 * Confirm: check a code against the pending secret, enable and return the recovery codes (only this once).
 */
export async function enableMfa(ctx: AuthContext, input: z.infer<typeof mfaEnableSchema>) {
  requireSession(ctx);
  const u = await me(ctx);
  if (u.mfaEnabledAt) throw conflict('mfa', 'already_enabled');
  if (!u.mfaSecretEnc) throw conflict('mfa', 'no_setup');
  const step = verifyTotp(decryptSecret(u.mfaSecretEnc), input.code, null);
  if (step === null) throw badCode();
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.user.updateMany({ where: { id: u.id, mfaEnabledAt: null, mfaSecretEnc: u.mfaSecretEnc }, data: { mfaEnabledAt: new Date(), mfaLastStep: BigInt(step) } });
    if (!count) throw conflict('mfa', 'state_changed');
    const recoveryCodes = await replaceRecoveryCodes(tx, u.id);
    await audit(tx, { ...by(ctx), action: 'auth.mfa_enable', entityType: 'auth', entityId: u.id });
    return { recoveryCodes };
  });
}

/**
 * 关闭：需当前密码与验证码（或恢复码）；组织要求两步验证时不能关闭。
 * Turn off: needs the current password and a code (or recovery code); refused while the organization requires it.
 */
export async function disableMfa(ctx: AuthContext, input: z.infer<typeof mfaDisableSchema>) {
  requireSession(ctx);
  const u = await me(ctx);
  if (!u.mfaEnabledAt || !u.mfaSecretEnc) throw conflict('mfa', 'not_enabled');
  if (u.organization.requireMfa) throw conflict('mfa', 'required');
  if (!(await verify(u.passwordHash, input.password))) throw new ApiError(400, 'VALIDATION_ERROR', 'Wrong password', { password: ['wrong'] });
  await prisma.$transaction(async (tx) => {
    if (!(await consumeCode(tx, u.id, u.mfaSecretEnc!, input.code))) throw badCode();
    await tx.user.update({ where: { id: u.id }, data: { mfaSecretEnc: null, mfaEnabledAt: null, mfaLastStep: null } });
    await tx.mfaRecoveryCode.deleteMany({ where: { userId: u.id } });
    await audit(tx, { ...by(ctx), action: 'auth.mfa_disable', entityType: 'auth', entityId: u.id });
  });
}

/**
 * 重新生成恢复码（需验证码或恢复码；旧的全部作废）。
 * Regenerate recovery codes (needs a code or a recovery code; all old ones are voided).
 */
export async function regenerateRecoveryCodes(ctx: AuthContext, input: z.infer<typeof mfaRegenerateSchema>) {
  requireSession(ctx);
  const u = await me(ctx);
  if (!u.mfaEnabledAt || !u.mfaSecretEnc) throw conflict('mfa', 'not_enabled');
  return prisma.$transaction(async (tx) => {
    if (!(await consumeCode(tx, u.id, u.mfaSecretEnc!, input.code))) throw badCode();
    const recoveryCodes = await replaceRecoveryCodes(tx, u.id);
    await audit(tx, { ...by(ctx), action: 'auth.mfa_recovery_regenerate', entityType: 'auth', entityId: u.id });
    return { recoveryCodes };
  });
}

/**
 * 管理员重置某用户的两步验证（丢失设备时）：清除密钥与恢复码，注销其全部会话与登录挑战；不能重置自己。
 * Admin reset of a user's two-step verification (lost device): clears the secret and recovery codes and revokes their
 * sessions and challenges; never one's own.
 */
export async function resetUserMfa(ctx: AuthContext, userId: string): Promise<void> {
  requirePermission(ctx, 'user.manage');
  requireSession(ctx);
  if (userId === ctx.userId) throw conflict('user', 'self');
  const target = await prisma.user.findFirst({ where: { id: userId, organizationId: ctx.organizationId }, select: { id: true, name: true, mfaEnabledAt: true } });
  if (!target) throw notFound();
  if (!target.mfaEnabledAt) throw conflict('mfa', 'not_enabled');
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { mfaSecretEnc: null, mfaEnabledAt: null, mfaLastStep: null } });
    await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
    await tx.loginChallenge.deleteMany({ where: { userId } });
    const sessions = await tx.session.deleteMany({ where: { userId } });
    await audit(tx, { ...by(ctx), action: 'user.mfa_reset', entityType: 'user', entityId: userId, changes: { name: target.name, sessionsRevoked: sessions.count } });
  });
}

/**
 * 组织安全设置（需 user.manage）：是否要求全员两步验证、允许的 IP 范围，以及启用情况与当前请求的 IP。
 * Organization security settings (user.manage): required two-step verification, allowed IP ranges, adoption and the
 * current request's IP.
 */
export async function getSecurity(ctx: AuthContext, currentIp: string | null) {
  requirePermission(ctx, 'user.manage');
  const [org, total, enabled] = await prisma.$transaction([
    prisma.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { requireMfa: true, allowedIps: true } }),
    prisma.user.count({ where: { organizationId: ctx.organizationId, isActive: true, isDemo: false } }),
    prisma.user.count({ where: { organizationId: ctx.organizationId, isActive: true, isDemo: false, mfaEnabledAt: { not: null } } }),
  ]);
  return { requireMfa: org.requireMfa, allowedIps: org.allowedIps ?? [], currentIp, activeUsers: total, mfaEnabled: enabled, configured: mfaConfigured() };
}

/**
 * 修改组织安全设置。开启“要求两步验证”前管理员本人须已启用；设置 IP 范围时须包含当前请求的 IP（避免把自己锁在外面）。
 * Update the security settings. Requiring two-step verification needs the admin's own first; IP ranges must include
 * the current request's IP (so the admin is not locked out).
 */
export async function updateSecurity(ctx: AuthContext, input: z.infer<typeof securityUpdateSchema>, currentIp: string | null) {
  requirePermission(ctx, 'user.manage');
  requireSession(ctx);
  if (input.requireMfa) {
    if (!mfaConfigured()) throw new ApiError(503, 'NOT_CONFIGURED', 'Two-step verification is not configured', { mfa: ['not_configured'] });
    const u = await me(ctx);
    if (!u.mfaEnabledAt) throw conflict('requireMfa', 'enable_own_first');
  }
  let allowedIps: string[] | undefined;
  if (input.allowedIps) {
    const errors: Record<string, string[]> = {};
    const list: string[] = [];
    input.allowedIps.forEach((raw, i) => {
      if (!raw.trim()) return;
      const n = normalizeEntry(raw);
      if (!n) errors[`allowedIps.${i}`] = ['invalid'];
      else if (!list.includes(n)) list.push(n);
    });
    if (Object.keys(errors).length) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid IP entries', errors);
    if (list.length && !ipAllowed(list, currentIp)) throw conflict('allowedIps', currentIp ? 'current_ip_not_included' : 'current_ip_unknown');
    allowedIps = list;
  }
  await prisma.$transaction(async (tx) => {
    const before = await tx.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { requireMfa: true, allowedIps: true } });
    const data = { ...(input.requireMfa !== undefined ? { requireMfa: input.requireMfa } : {}), ...(allowedIps ? { allowedIps } : {}) };
    await tx.organization.update({ where: { id: ctx.organizationId }, data });
    const fields: Record<string, [unknown, unknown]> = {};
    if (input.requireMfa !== undefined && before.requireMfa !== input.requireMfa) fields.requireMfa = [before.requireMfa, input.requireMfa];
    if (allowedIps && JSON.stringify(before.allowedIps ?? []) !== JSON.stringify(allowedIps)) fields.allowedIps = [before.allowedIps ?? [], allowedIps];
    if (Object.keys(fields).length) await audit(tx, { ...by(ctx), action: 'security.update', entityType: 'security', entityId: ctx.organizationId, changes: { fields } });
  });
  return getSecurity(ctx, currentIp);
}
