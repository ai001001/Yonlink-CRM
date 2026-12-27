/**
 * 认证：Argon2id 密码 + 不透明服务端会话令牌（数据库只存 SHA-256 哈希）。
 * Authentication: Argon2id passwords + opaque server-side session tokens (only SHA-256 hashes are stored).
 *
 * 令牌通过 `Authorization: Bearer` 传递，便于 GitHub Pages 跨域前端调用且不受 CSRF 影响。
 * Tokens travel in `Authorization: Bearer`, which works for the cross-origin GitHub Pages
 * frontend and is not exposed to CSRF.
 */
import { createHash, randomBytes } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import type { UserRole } from '@/generated/prisma/enums';
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from './db';
import { orgBlock } from './org-status';
import { audit, requestMeta, type RequestMeta } from './audit';
import { ApiError } from './errors';
import { loadFieldRules, type FieldRules } from './field-security';
import { clientIp, ipAllowed } from './ip-access';
import { decryptSecret, recoveryHash, verifyTotp } from './mfa';
import { loadRecordAccess, type RecordAccess } from './record-access';
import { effectivePermissions, type Permission } from './permissions';

/** 会话有效期 12 小时 / Session lifetime: 12 hours */
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

/** 服务端身份上下文 / Server-side identity context */
export interface AuthContext {
  userId: string;
  organizationId: string;
  /** 当前角色（每个请求从数据库读取）/ current role (read from the DB on every request) */
  role: UserRole;
  /** 有效权限（含自定义角色，每个请求从数据库读取）/ effective permissions (custom role included, read on every request) */
  permissions?: readonly Permission[];
  /** 字段级权限规则（每个请求从数据库读取；系统管理员与内部任务没有）/ field-level rules (read per request; none for admins and internal jobs) */
  fieldRules?: FieldRules;
  /** 记录访问范围：汇报关系与共享规则（每个请求从数据库读取；系统管理员与内部任务没有）/ record access: reporting lines and sharing (read per request; none for admins and internal jobs) */
  access?: RecordAccess;
  /** 组织要求两步验证而本人尚未启用：只能访问个人设置中的两步验证与退出 / the organization requires two-step verification and the user has not set it up: only the setup and sign-out are allowed */
  mfaSetupRequired?: boolean;
  /** 须修改管理员设置的初始或重置密码：只能访问改密码、个人信息与退出 / an admin-set password must be changed first: only the change, profile and sign-out are allowed */
  passwordChangeRequired?: boolean;
  /** 平台管理员（平台运营组织的系统管理员）/ platform admin (an admin of the platform operations organization) */
  platformAdmin?: boolean;
  /** 公司到期时间（界面提醒用）/ the company's expiry (for the UI reminder) */
  orgExpiresAt?: Date | null;
  /** 请求来源（用于审计）/ request origin (for auditing) */
  meta?: RequestMeta;
  /** 当前会话 ID（修改密码、退出其他设备时保留当前会话）/ current session id (kept when changing the password or signing out elsewhere) */
  sessionId?: string;
  /** 通过 API 密钥访问时的密钥 ID（此时没有会话）/ the API key id when authenticated by an API key (no session) */
  apiKeyId?: string;
}

/** API 密钥前缀 / API key prefix */
export const API_KEY_PREFIX = 'ylk_';

/**
 * 要求浏览器会话（API 密钥不能管理密钥与 Webhook、不能改密码或退出其他设备，避免泄露的密钥自我延续）。
 * Require a browser session: API keys cannot manage keys or webhooks, change passwords or sign out other devices, so a
 * leaked key cannot entrench itself.
 */
export function requireSession(ctx: AuthContext): void {
  if (ctx.apiKeyId) throw new ApiError(403, 'FORBIDDEN', 'A signed-in session is required', { auth: ['session_required'] });
}

/**
 * 计算令牌哈希。
 * Hash a session token.
 * @param token 原始令牌 / raw token
 * @returns 十六进制 SHA-256 / hex SHA-256
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * 使用 Argon2id 计算密码哈希。
 * Hash a password with Argon2id.
 */
export function hashPassword(password: string): Promise<string> {
  // @node-rs/argon2 默认算法即 Argon2id / default algorithm is Argon2id
  return hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
}

// 防止用户枚举：用户不存在时也执行一次校验 / anti-enumeration: verify against a dummy hash too
let dummyHash: Promise<string> | undefined;

// 简单内存限流：同一邮箱 15 分钟内最多 10 次失败 / in-memory limiter: 10 failures per email per 15 min
const failures = new Map<string, { count: number; resetAt: number }>();
const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60 * 1000;

/**
 * 清空登录限流状态（仅供测试）。
 * Reset the login limiter (tests only).
 */
export function resetLoginLimiter(): void {
  failures.clear();
}

/**
 * 校验邮箱密码并创建会话。
 * Verify credentials and create a session.
 * @returns 原始令牌（仅此一次返回）与用户信息 / the raw token (returned once) and the user
 */
export async function login(email: string, password: string, meta?: RequestMeta) {
  const key = email.toLowerCase();
  const now = Date.now();
  const entry = failures.get(key);
  if (entry && entry.resetAt > now && entry.count >= MAX_FAILURES) {
    throw new ApiError(429, 'RATE_LIMITED', 'Too many failed attempts');
  }

  const user = await prisma.user.findUnique({ where: { email: key }, include: { organization: { select: { disabledAt: true, expiresAt: true } } } });
  dummyHash ??= hashPassword(randomBytes(16).toString('hex'));
  const ok = await verify(user?.passwordHash ?? (await dummyHash), password);
  if (!user || !ok || !user.isActive) {
    const next = entry && entry.resetAt > now ? entry.count + 1 : 1;
    failures.set(key, { count: next, resetAt: entry && entry.resetAt > now ? entry.resetAt : now + WINDOW_MS });
    // 账号存在时记录失败（不存在的邮箱无所属组织，不记录；不记录密码）
    // log failures for existing accounts only (unknown emails have no organization); never the password
    if (user) {
      await prisma.$transaction((tx) =>
        audit(tx, {
          organizationId: user.organizationId,
          actorId: user.id,
          action: 'auth.login_failed',
          entityType: 'auth',
          entityId: user.id,
          changes: { reason: ok ? 'inactive' : 'bad_password' },
          meta,
        }),
      );
    }
    throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }
  // IP 限制（演示账号除外）：不在允许范围内时不发会话，计入失败次数并写审计
  // IP restriction (demo accounts exempt): no session outside the allowed ranges; counted as a failure and audited
  await assertIpAllowed(user, meta, () => failures.set(key, { count: (entry && entry.resetAt > now ? entry.count : 0) + 1, resetAt: entry && entry.resetAt > now ? entry.resetAt : now + WINDOW_MS }));
  failures.delete(key);
  // 公司被平台停用：密码正确也不发会话（密码错误时仍按普通失败处理，不泄露停用状态）/ company disabled by the platform: no session even with the right password
  // 公司被停用或已到期 / the company is disabled or expired
  const block = orgBlock(user.organization);
  if (block) throw new ApiError(403, 'FORBIDDEN', 'Organization not available', { organization: [block] });
  // 注册邮箱未验证：密码正确也不发会话 / registration email not verified: no session even with the right password
  if (user.emailVerificationPending) throw new ApiError(403, 'FORBIDDEN', 'Email not verified', { email: ['unverified'] });

  // 已启用两步验证：不发会话，发 5 分钟内有效的第二步挑战 / two-step on: no session yet, a 5-minute second-step challenge instead
  if (user.mfaEnabledAt) {
    const challenge = randomBytes(32).toString('base64url');
    await prisma.$transaction(async (tx) => {
      // 每人只保留最新的挑战 / only the latest challenge per user is kept
      await tx.loginChallenge.deleteMany({ where: { userId: user.id } });
      await tx.loginChallenge.create({ data: { userId: user.id, tokenHash: hashToken(challenge), expiresAt: new Date(now + CHALLENGE_TTL_MS) } });
    });
    return { mfaRequired: true as const, challenge };
  }
  return issueSession(user, meta, {});
}

/**
 * 登录时检查组织的 IP 限制（演示账号不受限）；不允许时写失败审计并返回 403。
 * Check the organization's IP restriction at sign-in (demo accounts exempt); refused attempts are audited and get 403.
 */
async function assertIpAllowed(user: { id: string; organizationId: string; isDemo: boolean }, meta: RequestMeta | undefined, onRefused?: () => void): Promise<void> {
  if (user.isDemo) return;
  const org = await prisma.organization.findUnique({ where: { id: user.organizationId }, select: { allowedIps: true } });
  if (ipAllowed(org?.allowedIps, meta?.ip ?? null)) return;
  onRefused?.();
  await prisma.$transaction((tx) =>
    audit(tx, { organizationId: user.organizationId, actorId: user.id, action: 'auth.login_failed', entityType: 'auth', entityId: user.id, changes: { reason: 'ip_blocked' }, meta }),
  );
  throw new ApiError(403, 'FORBIDDEN', 'Sign-in is not allowed from this network', { ip: ['not_allowed'] });
}

/** 第二步挑战的有效期 / second-step challenge lifetime */
export const CHALLENGE_TTL_MS = 5 * 60 * 1000;
/** 每个挑战允许的错误次数 / wrong codes allowed per challenge */
export const CHALLENGE_MAX_ATTEMPTS = 5;

/**
 * 创建会话并写登录审计。
 * Create a session and audit the sign-in.
 */
async function issueSession(user: { id: string; name: string; email: string; organizationId: string }, meta: RequestMeta | undefined, changes: Record<string, unknown>, tx?: Prisma.TransactionClient) {
  const token = randomBytes(32).toString('base64url');
  const run = async (t: Prisma.TransactionClient) => {
    await t.session.create({ data: { userId: user.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + SESSION_TTL_MS) } });
    await audit(t, { organizationId: user.organizationId, actorId: user.id, action: 'auth.login', entityType: 'auth', entityId: user.id, ...(Object.keys(changes).length ? { changes } : {}), meta });
  };
  if (tx) await run(tx);
  else await prisma.$transaction(run);
  return { token, user: { id: user.id, name: user.name, email: user.email, organizationId: user.organizationId } };
}

/**
 * 登录第二步：凭挑战与验证码（或一次性恢复码）换取会话。验证码不能重复使用；每个挑战最多错 5 次，之后须重新输入密码。
 * Second sign-in step: exchange the challenge and a code (or a single-use recovery code) for a session. Codes cannot be
 * replayed; five wrong codes void the challenge and the password must be entered again.
 * @throws ApiError 401 挑战无效或过期、验证码错误 / invalid or expired challenge, wrong code
 */
export async function completeMfaLogin(challenge: string, code: string, meta?: RequestMeta) {
  const found = await prisma.loginChallenge.findUnique({ where: { tokenHash: hashToken(challenge) }, include: { user: true } });
  if (!found || found.expiresAt.getTime() <= Date.now() || !found.user.isActive || !found.user.mfaEnabledAt || !found.user.mfaSecretEnc) {
    throw new ApiError(401, 'INVALID_CREDENTIALS', 'The sign-in has expired', { challenge: ['expired'] });
  }
  const user = found.user;
  await assertIpAllowed(user, meta);
  const secret = decryptSecret(user.mfaSecretEnc!);
  const result = await prisma.$transaction(async (tx) => {
    // 锁定用户行：同一验证码并发提交时只有一个成功 / lock the user row so a code submitted twice concurrently succeeds once
    const [row] = await tx.$queryRaw<{ last: bigint | null }[]>`SELECT mfa_last_step AS last FROM users WHERE id = ${user.id}::uuid FOR UPDATE`;
    const step = verifyTotp(secret, code.trim(), row?.last === null || row?.last === undefined ? null : Number(row.last));
    let method: 'totp' | 'recovery' | null = null;
    if (step !== null) {
      await tx.user.update({ where: { id: user.id }, data: { mfaLastStep: BigInt(step) } });
      method = 'totp';
    } else {
      const used = await tx.mfaRecoveryCode.updateMany({ where: { userId: user.id, codeHash: recoveryHash(code), usedAt: null }, data: { usedAt: new Date() } });
      if (used.count) method = 'recovery';
    }
    if (!method) return null;
    const { count } = await tx.loginChallenge.deleteMany({ where: { id: found.id } });
    if (!count) return null;
    return issueSession(user, meta, { method }, tx);
  });
  if (result) return result;
  // 错误：计数，达到上限作废挑战；写失败审计 / wrong code: count it, void the challenge at the limit, audit the failure
  const updated = await prisma.loginChallenge.updateMany({ where: { id: found.id }, data: { attempts: { increment: 1 } } });
  if (updated.count) await prisma.loginChallenge.deleteMany({ where: { id: found.id, attempts: { gte: CHALLENGE_MAX_ATTEMPTS } } });
  await prisma.$transaction((tx) =>
    audit(tx, { organizationId: user.organizationId, actorId: user.id, action: 'auth.login_failed', entityType: 'auth', entityId: user.id, changes: { reason: 'bad_code' }, meta }),
  );
  throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid verification code', { code: ['invalid'] });
}

/**
 * 从请求头取出 Bearer 令牌。
 * Extract the Bearer token from the request.
 */
function bearer(req: Request): string | null {
  const header = req.headers.get('authorization') ?? '';
  const match = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(header);
  return match?.[1] ?? null;
}

/**
 * 每个请求向 PostgreSQL 校验会话、用户状态，返回身份上下文。
 * Verify session and user state against PostgreSQL on every request.
 * @throws ApiError 401 未登录或会话失效 / not signed in or session invalid
 */
export async function authenticate(req: Request): Promise<AuthContext> {
  const token = bearer(req);
  if (!token) throw new ApiError(401, 'UNAUTHORIZED', 'Authentication required');
  if (token.startsWith(API_KEY_PREFIX)) return authenticateApiKey(req, token);
  const session = await prisma.session.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: { select: { id: true, organizationId: true, isActive: true, isDemo: true, mfaEnabledAt: true, mustChangePassword: true, emailVerificationPending: true, organization: { select: { requireMfa: true, allowedIps: true, isPlatform: true, disabledAt: true, expiresAt: true } }, role: true, customRoleId: true, customRole: { select: { permissions: true } } } } },
  });
  if (!session || session.expiresAt.getTime() <= Date.now() || !session.user.isActive) {
    throw new ApiError(401, 'UNAUTHORIZED', 'Session expired');
  }
  // 公司被平台停用：已登录的会话立即失效 / a company disabled by the platform: existing sessions stop at once
  const block = orgBlock(session.user.organization);
  if (block) throw new ApiError(401, 'UNAUTHORIZED', 'Organization not available', { organization: [block] });
  if (session.user.emailVerificationPending) throw new ApiError(401, 'UNAUTHORIZED', 'Email not verified', { email: ['unverified'] });
  // IP 限制对已登录的会话同样生效（演示账号除外）/ the IP restriction applies to existing sessions too (demo accounts exempt)
  if (!session.user.isDemo && !ipAllowed(session.user.organization.allowedIps, clientIp(req))) throw new ApiError(403, 'FORBIDDEN', 'Access is not allowed from this network', { ip: ['not_allowed'] });
  return { userId: session.user.id, organizationId: session.user.organizationId, role: session.user.role, permissions: effectivePermissions(session.user.role, session.user.customRole?.permissions), fieldRules: await loadFieldRules(session.user.organizationId, session.user.role, session.user.customRoleId), access: await loadRecordAccess(session.user.organizationId, session.user.id, session.user.role), meta: requestMeta(req), sessionId: session.id, mfaSetupRequired: session.user.organization.requireMfa && !session.user.mfaEnabledAt && !session.user.isDemo, passwordChangeRequired: session.user.mustChangePassword && !session.user.isDemo, platformAdmin: session.user.organization.isPlatform && session.user.role === 'ADMIN', orgExpiresAt: session.user.organization.expiresAt };
}

/**
 * 为本组织的另一位启用用户构造权限上下文（不含会话），用于判断其能否看到某条记录（@提及、关注通知）。
 * 停用或不属于本组织的用户返回 null。
 * Build the access context of another active user of the organization (no session), to check whether they can see a
 * record (mentions, follow notifications). Inactive users or users of other organizations yield null.
 */
export async function contextForUser(organizationId: string, userId: string): Promise<AuthContext | null> {
  const user = await prisma.user.findFirst({ where: { id: userId, organizationId, isActive: true }, select: { id: true, role: true, customRoleId: true, customRole: { select: { permissions: true } } } });
  if (!user) return null;
  return { userId: user.id, organizationId, role: user.role, permissions: effectivePermissions(user.role, user.customRole?.permissions), fieldRules: await loadFieldRules(organizationId, user.role, user.customRoleId), access: await loadRecordAccess(organizationId, user.id, user.role) };
}

/**
 * API 密钥认证：未吊销、未过期、绑定用户仍启用；以该用户的身份与当前角色访问。最近使用时间每分钟最多更新一次。
 * API key authentication: not revoked or expired and the bound user is active; acts as that user with the current role.
 * The last-used time is updated at most once a minute.
 */
async function authenticateApiKey(req: Request, token: string): Promise<AuthContext> {
  const key = await prisma.apiKey.findUnique({
    where: { keyHash: hashToken(token) },
    include: { user: { select: { id: true, organizationId: true, isActive: true, isDemo: true, organization: { select: { allowedIps: true, disabledAt: true, expiresAt: true } }, role: true, customRoleId: true, customRole: { select: { permissions: true } } } } },
  });
  const now = Date.now();
  if (!key || key.revokedAt || (key.expiresAt && key.expiresAt.getTime() <= now) || !key.user.isActive || orgBlock(key.user.organization)) {
    throw new ApiError(401, 'UNAUTHORIZED', 'Invalid API key');
  }
  if (!key.user.isDemo && !ipAllowed(key.user.organization.allowedIps, clientIp(req))) throw new ApiError(403, 'FORBIDDEN', 'Access is not allowed from this network', { ip: ['not_allowed'] });
  if (!key.lastUsedAt || now - key.lastUsedAt.getTime() > 60_000) {
    await prisma.apiKey.updateMany({ where: { id: key.id }, data: { lastUsedAt: new Date(now) } });
  }
  return { userId: key.user.id, organizationId: key.user.organizationId, role: key.user.role, permissions: effectivePermissions(key.user.role, key.user.customRole?.permissions), fieldRules: await loadFieldRules(key.user.organizationId, key.user.role, key.user.customRoleId), access: await loadRecordAccess(key.user.organizationId, key.user.id, key.user.role), meta: requestMeta(req), apiKeyId: key.id };
}

/**
 * 注销当前会话。
 * Revoke the current session.
 */
export async function logout(req: Request): Promise<void> {
  const token = bearer(req);
  if (!token) return;
  await prisma.$transaction(async (tx) => {
    const session = await tx.session.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { user: { select: { id: true, organizationId: true } } },
    });
    if (!session) return;
    await tx.session.delete({ where: { id: session.id } });
    await audit(tx, {
      organizationId: session.user.organizationId,
      actorId: session.user.id,
      action: 'auth.logout',
      entityType: 'auth',
      entityId: session.user.id,
      meta: requestMeta(req),
    });
  });
}
