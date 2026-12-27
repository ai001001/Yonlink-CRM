/**
 * 平台管理后台：只有平台运营组织的系统管理员可用。查看各公司概况（人数、记录数、最近登录、注册所用邀请码），
 * 停用与启用公司，设置到期时间（试用、续期），生成与作废邀请码。不读取、不返回任何公司的业务记录内容。操作审计写在平台运营组织。
 * - 停用：该公司所有用户的会话与门户会话立即删除，之后登录、API 密钥与客户门户都不可用；数据完整保留，可随时启用。
 * - 平台运营组织不能被停用（数据库约束同样禁止）。
 * Platform console: platform operations admins only. Shows each company's overview (people, record counts, last
 * sign-in, the invite code used), disables and enables companies, and issues and voids invite codes. Never reads or
 * returns any company's business record content. Actions are audited in the platform organization.
 * Disabling deletes the company's sessions and portal sessions at once; afterwards sign-in, API keys and the portal
 * are refused; data is kept and the company can be enabled again. The platform organization can never be disabled.
 */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { audit, by } from '../audit';
import { hashToken, type AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import { optionalText } from '../validation';

/** 停用 / disable */
export const disableSchema = z.strictObject({ reason: z.string().trim().min(1).max(200) });
/** 到期时间（null 为不到期）/ expiry (null = never) */
export const expirySchema = z.strictObject({ expiresAt: z.coerce.date().nullable() });
/** 新邀请码 / new invite code */
export const inviteCreateSchema = z.strictObject({ note: optionalText(200), validDays: z.number().int().min(1).max(365).default(30) });

/** 须为平台管理员 / platform admins only */
function requirePlatform(ctx: AuthContext): void {
  if (!ctx.platformAdmin) throw new ApiError(403, 'FORBIDDEN', 'Platform admins only', { permission: ['platform'] });
}

/** 公司概况行 / company overview row */
interface OrgRow {
  id: string;
  name: string;
  is_platform: boolean;
  created_at: Date;
  disabled_at: Date | null;
  disabled_reason: string | null;
  expires_at: Date | null;
  users: number;
  active_users: number;
  accounts: number;
  leads: number;
  deals: number;
  last_login: Date | null;
  invite_note: string | null;
}

/**
 * 全部公司的概况（只有计数与时间，不含业务内容）。
 * Every company's overview (counts and times only, no business content).
 */
export async function listOrganizations(ctx: AuthContext) {
  requirePlatform(ctx);
  const rows = await prisma.$queryRaw<OrgRow[]>`
    SELECT o.id, o.name, o.is_platform, o.created_at, o.disabled_at, o.disabled_reason, o.expires_at,
      (SELECT count(*)::int FROM users u WHERE u.organization_id = o.id) AS users,
      (SELECT count(*)::int FROM users u WHERE u.organization_id = o.id AND u.is_active) AS active_users,
      (SELECT count(*)::int FROM accounts a WHERE a.organization_id = o.id) AS accounts,
      (SELECT count(*)::int FROM leads l WHERE l.organization_id = o.id) AS leads,
      (SELECT count(*)::int FROM deals d WHERE d.organization_id = o.id) AS deals,
      (SELECT max(g.created_at) FROM audit_logs g WHERE g.organization_id = o.id AND g.action = 'auth.login') AS last_login,
      (SELECT i.note FROM invite_codes i WHERE i.organization_id = o.id ORDER BY i.used_at LIMIT 1) AS invite_note
    FROM organizations o ORDER BY o.created_at ASC, o.id ASC`;
  return {
    items: rows.map((r) => ({
      id: r.id,
      name: r.name,
      isPlatform: r.is_platform,
      createdAt: r.created_at,
      disabledAt: r.disabled_at,
      disabledReason: r.disabled_reason,
      expiresAt: r.expires_at,
      users: r.users,
      activeUsers: r.active_users,
      accounts: r.accounts,
      leads: r.leads,
      deals: r.deals,
      lastLogin: r.last_login,
      inviteNote: r.invite_note,
    })),
  };
}

/** 读取要操作的公司（不能是平台运营组织）/ the company to act on (never the platform organization) */
async function targetOrg(id: string) {
  const org = await prisma.organization.findUnique({ where: { id }, select: { id: true, name: true, isPlatform: true, disabledAt: true } });
  if (!org) throw notFound();
  if (org.isPlatform) throw new ApiError(400, 'VALIDATION_ERROR', 'The platform organization cannot be disabled', { organization: ['platform'] });
  return org;
}

/**
 * 停用公司：记录时间与原因，删除其所有会话与门户会话，写审计。已停用时返回 409。
 * Disable a company: records the time and reason, deletes its sessions and portal sessions, audited. 409 when already disabled.
 */
export async function disableOrganization(ctx: AuthContext, id: string, input: z.infer<typeof disableSchema>) {
  requirePlatform(ctx);
  const org = await targetOrg(id);
  if (org.disabledAt) throw new ApiError(409, 'CONFLICT', 'Already disabled', { organization: ['already_disabled'] });
  return prisma.$transaction(async (tx) => {
    const updated = await tx.organization.update({ where: { id }, data: { disabledAt: new Date(), disabledReason: input.reason }, select: { id: true, name: true, disabledAt: true, disabledReason: true } });
    const sessions = await tx.session.deleteMany({ where: { user: { organizationId: id } } });
    const portal = await tx.portalSession.deleteMany({ where: { portalUser: { organizationId: id } } });
    await audit(tx, { ...by(ctx), action: 'platform.org_disable', entityType: 'security', entityId: id, changes: { organization: org.name, reason: input.reason, revokedSessions: sessions.count, revokedPortalSessions: portal.count } });
    return updated;
  });
}

/**
 * 启用公司：清除停用时间与原因，写审计。未停用时返回 409。
 * Enable a company: clears the disable time and reason, audited. 409 when not disabled.
 */
export async function enableOrganization(ctx: AuthContext, id: string) {
  requirePlatform(ctx);
  const org = await targetOrg(id);
  if (!org.disabledAt) throw new ApiError(409, 'CONFLICT', 'Not disabled', { organization: ['not_disabled'] });
  return prisma.$transaction(async (tx) => {
    const updated = await tx.organization.update({ where: { id }, data: { disabledAt: null, disabledReason: null }, select: { id: true, name: true, disabledAt: true, disabledReason: true } });
    await audit(tx, { ...by(ctx), action: 'platform.org_enable', entityType: 'security', entityId: id, changes: { organization: org.name } });
    return updated;
  });
}

/**
 * 设置公司到期时间（延长试用、续期，或清除为不到期）；平台运营组织不能设置。写审计。
 * Set a company's expiry (extend a trial, renew, or clear to never); not for the platform organization. Audited.
 */
export async function setOrganizationExpiry(ctx: AuthContext, id: string, input: z.infer<typeof expirySchema>) {
  requirePlatform(ctx);
  const org = await prisma.organization.findUnique({ where: { id }, select: { id: true, name: true, isPlatform: true, expiresAt: true } });
  if (!org) throw notFound();
  if (org.isPlatform) throw new ApiError(400, 'VALIDATION_ERROR', 'The platform organization never expires', { organization: ['platform'] });
  return prisma.$transaction(async (tx) => {
    const updated = await tx.organization.update({ where: { id }, data: { expiresAt: input.expiresAt }, select: { id: true, name: true, expiresAt: true } });
    await audit(tx, { ...by(ctx), action: 'platform.org_expiry', entityType: 'security', entityId: id, changes: { organization: org.name, from: org.expiresAt?.toISOString() ?? null, to: input.expiresAt?.toISOString() ?? null } });
    return updated;
  });
}

/**
 * 全部邀请码（不含邀请码本身，只有备注、时间、状态与注册的公司）。
 * Every invite code (never the code itself: note, times, status and the registered company).
 */
export async function listInviteCodes(ctx: AuthContext) {
  requirePlatform(ctx);
  const rows = await prisma.inviteCode.findMany({ orderBy: { createdAt: 'desc' }, select: { id: true, note: true, createdAt: true, expiresAt: true, usedAt: true, organization: { select: { id: true, name: true } } } });
  const now = Date.now();
  return { items: rows.map((r) => ({ ...r, status: r.usedAt ? 'USED' : r.expiresAt.getTime() <= now ? 'EXPIRED' : 'ACTIVE' })) };
}

/**
 * 生成邀请码：只存哈希，邀请码只在这次返回；写审计（不含邀请码）。
 * Issue an invite code: only the hash is stored and the code is returned this once; audited (without the code).
 */
export async function createInviteCode(ctx: AuthContext, input: z.infer<typeof inviteCreateSchema>) {
  requirePlatform(ctx);
  const code = randomBytes(15).toString('base64url');
  const expiresAt = new Date(Date.now() + input.validDays * 86_400_000);
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.inviteCode.create({ data: { codeHash: hashToken(code), note: input.note ?? null, expiresAt }, select: { id: true, note: true, expiresAt: true } });
    await audit(tx, { ...by(ctx), action: 'platform.invite_create', entityType: 'security', entityId: created.id, changes: { note: created.note, expiresAt: expiresAt.toISOString() } });
    return created;
  });
  return { ...row, code };
}

/**
 * 作废未使用的邀请码（有效期改为现在）；已使用的返回 409。
 * Void an unused invite code (expires now); used codes yield 409.
 */
export async function revokeInviteCode(ctx: AuthContext, id: string): Promise<void> {
  requirePlatform(ctx);
  const row = await prisma.inviteCode.findUnique({ where: { id } });
  if (!row) throw notFound();
  if (row.usedAt) throw new ApiError(409, 'CONFLICT', 'Invite code already used', { inviteCode: ['used'] });
  await prisma.$transaction(async (tx) => {
    await tx.inviteCode.update({ where: { id }, data: { expiresAt: new Date() } });
    await audit(tx, { ...by(ctx), action: 'platform.invite_revoke', entityType: 'security', entityId: id, changes: { note: row.note } });
  });
}
