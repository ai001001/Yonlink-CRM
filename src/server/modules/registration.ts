/**
 * 公司注册（邀请码）：持有平台发放的一次性邀请码的人可以注册一家新公司，自己成为该公司的系统管理员。
 * - 邀请码只保存 SHA-256 哈希，有有效期，在同一事务中锁定并标记为已使用，不能重复使用。
 * - 新公司与其他公司完全隔离；开通时写入整套【演示】数据（与演示组织相同），并建 4 个【演示】同事账号作为数据负责人
 *   （随机密码、不可一键登录，管理员可停用）。
 * - 邀请码无效、已用、过期返回同一个错误（不泄露是哪一种）；按 IP 限制失败次数。
 * - 注册人须验证邮箱（验证邮件与注册在同一事务中入队，发信未配置或达到全系统上限时整个注册回滚，邀请码不消耗）。
 * Company registration (invite code): someone holding a single-use invite code issued by the platform may register a
 * new company and becomes its system administrator. Codes are stored as SHA-256 hashes, expire, and are locked and
 * marked used in the same transaction. The new company is fully isolated; the full 【演示】 data set is written on
 * creation, with four 【演示】 colleague accounts owning the records (random passwords, no one-click sign-in; the
 * admin may deactivate them). Invalid, used and expired codes yield the same error; failures are limited per IP. The
 * registrant must verify the email: the verification email is enqueued in the same transaction, so a missing email
 * setup or the system-wide cap rolls the whole registration back and the code is kept.
 */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { seedDemoInto, type DemoUserIds } from '../../../prisma/seed-demo';
import { audit, type RequestMeta } from '../audit';
import { hashPassword, hashToken } from '../auth';
import { prisma } from '../db';
import { ApiError } from '../errors';
import { requiredText } from '../validation';
import { issueVerification } from './email-verification';
import { passwordRule } from './users';

/** 注册输入 / registration input */
export const registerSchema = z.strictObject({
  inviteCode: z.string().trim().min(8).max(64),
  organization: requiredText(200),
  name: requiredText(100),
  email: z.email().max(254).transform((v) => v.toLowerCase()),
  password: passwordRule,
});

/** 【演示】同事账号（数据负责人）/ 【演示】 colleague accounts owning the demo records */
const COLLEAGUES = [
  { key: 'manager', name: '【演示】郑经理', role: 'MANAGER' },
  { key: 'sales1', name: '【演示】王芳', role: 'SALES' },
  { key: 'sales2', name: '【演示】陈静', role: 'SALES' },
  { key: 'viewer', name: '【演示】周会计', role: 'READONLY' },
] as const;

/** 新注册公司的试用天数（TRIAL_DAYS，默认 30；0 表示不设到期）/ trial days for new companies (TRIAL_DAYS, default 30; 0 = no expiry) */
export function trialDays(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.TRIAL_DAYS ?? 30);
  return Number.isInteger(n) && n >= 0 && n <= 3650 ? n : 30;
}

const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60 * 1000;
const failures = new Map<string, { count: number; resetAt: number }>();

/** 清空注册限流状态（仅供测试）/ reset the registration limiter (tests only) */
export function resetRegisterLimiter(): void {
  failures.clear();
}

/** 记一次失败 / count a failure */
function fail(key: string, now: number): void {
  const entry = failures.get(key);
  failures.set(key, { count: entry && entry.resetAt > now ? entry.count + 1 : 1, resetAt: entry && entry.resetAt > now ? entry.resetAt : now + WINDOW_MS });
}

/**
 * 用邀请码注册公司：建公司、管理员（注册人，使用自己设置的密码）与【演示】同事，标记邀请码，写审计；随后写入演示数据。
 * Register a company with an invite code: creates the company, its admin (the registrant, with their own password)
 * and the 【演示】 colleagues, marks the code and audits; then writes the demo data.
 * @returns 新公司与管理员信息；demoData 表示演示数据是否写入成功 / the company and admin; demoData tells whether the demo data was written
 * @throws ApiError 400 邀请码无效 invite_invalid；409 邮箱已注册 taken；429 失败次数过多或全系统发信上限；503 发信未配置
 */
export async function registerOrganization(input: z.infer<typeof registerSchema>, baseUrl: string, meta?: RequestMeta) {
  const key = meta?.ip ?? 'unknown';
  const now = Date.now();
  const entry = failures.get(key);
  if (entry && entry.resetAt > now && entry.count >= MAX_FAILURES) throw new ApiError(429, 'RATE_LIMITED', 'Too many failed attempts');

  const passwordHash = await hashPassword(input.password);
  const colleagueHashes = await Promise.all(COLLEAGUES.map(() => hashPassword(randomBytes(24).toString('base64url'))));
  const created = await prisma.$transaction(async (tx) => {
    // 锁定邀请码行，防止并发重复使用 / lock the code row so concurrent uses cannot both succeed
    const codes = await tx.$queryRaw<{ id: string; expires_at: Date; used_at: Date | null }[]>`
      SELECT id, expires_at, used_at FROM invite_codes WHERE code_hash = ${hashToken(input.inviteCode)} FOR UPDATE`;
    const code = codes[0];
    if (!code || code.used_at || code.expires_at.getTime() <= Date.now()) {
      fail(key, now);
      throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid invite code', { inviteCode: ['invite_invalid'] });
    }
    if (await tx.user.findUnique({ where: { email: input.email }, select: { id: true } })) throw new ApiError(409, 'CONFLICT', 'Email already registered', { email: ['taken'] });
    // 试用期：到期后与停用相同，平台可延长 / trial: afterwards like disabled; the platform may extend it
    const days = trialDays();
    const org = await tx.organization.create({ data: { name: input.organization, expiresAt: days ? new Date(Date.now() + days * 86_400_000) : null } });
    // 验证邮箱前不能登录 / no sign-in until the email is verified
    const admin = await tx.user.create({ data: { organizationId: org.id, name: input.name, email: input.email, role: 'ADMIN', passwordHash, emailVerificationPending: true } });
    const ids = { admin: admin.id } as DemoUserIds;
    for (const [i, c] of COLLEAGUES.entries()) {
      // 邮箱带组织前缀保证全局唯一；随机密码不输出，不是演示账号（不出现在登录页）/ org-prefixed for global uniqueness; random unprinted password; not a demo account (not on the sign-in page)
      const u = await tx.user.create({
        data: { organizationId: org.id, name: c.name, email: `demo-${c.key}-${org.id.slice(0, 8)}@demo.yonlink.test`, role: c.role, passwordHash: colleagueHashes[i]!, reportsToId: c.key === 'viewer' ? null : admin.id },
      });
      ids[c.key] = u.id;
    }
    await tx.inviteCode.update({ where: { id: code.id }, data: { usedAt: new Date(), organizationId: org.id } });
    await issueVerification(tx, { organizationId: org.id, userId: admin.id, email: admin.email, name: admin.name, organization: org.name, baseUrl });
    await audit(tx, { organizationId: org.id, actorId: admin.id, action: 'auth.register', entityType: 'auth', entityId: admin.id, changes: { organization: org.name, inviteCodeId: code.id }, meta });
    return { org, admin, ids };
  });
  failures.delete(key);

  // 演示数据较多，放在注册事务之外；失败时公司照常可用，只是没有演示数据 / the demo data is large, so it runs outside the registration; on failure the company still works without it
  let demoData = true;
  try {
    await seedDemoInto(created.org.id, created.ids);
  } catch (err) {
    demoData = false;
    console.error(`演示数据写入失败 / demo data failed: ${created.org.id} ${(err as Error).message}`);
  }
  return { organization: { id: created.org.id, name: created.org.name, expiresAt: created.org.expiresAt }, admin: { id: created.admin.id, email: created.admin.email }, demoData };
}
