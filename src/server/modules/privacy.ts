/**
 * 隐私与合规（#83，对标 Zoho 的 GDPR / 数据保护）：
 * - 退订邮件：线索与联系人的“退订邮件”标记（表单中设置，时间由数据库记录）；已退订的记录不能发信（见 emails.ts）。
 * - 匿名化（privacy.manage，仅管理员，不可恢复）：清除一条线索或联系人的个人信息，保留记录与业务关联。
 *   线索：姓名改为“已匿名 #编号”，职位、邮箱、电话、手机、描述与全部自定义字段清空，跟进内容清空，删除备注、附件
 *   （含文件）与邮件记录；联系人：姓名改为“已匿名 #编号”，职位、邮箱、电话与自定义字段清空，删除邮件记录，门户账号
 *   停用并清除登录邮箱与密码。两者都标记为已退订并记录匿名化时间；已匿名化的不能再次匿名化。审计只记录数量。
 *   审计日志只追加：此前审计中的姓名保留（邮箱、电话在审计中本就脱敏）。
 * - 线索保留期限（天，30–3650，默认不启用）：未转化、状态为“不合格”、超过期限未更新的线索可匿名化。管理员先预览
 *   数量再执行，每次最多处理 200 条；不自动定时执行。
 * Privacy (#83, cf. Zoho GDPR / data protection):
 * - Email opt-out: a flag on leads and contacts (set in forms; the database records the time); opted-out records get
 *   no email (see emails.ts).
 * - Anonymisation (privacy.manage, admins only, irreversible): removes a lead's or contact's personal data and keeps
 *   the record and its business links. Leads: name becomes "已匿名 #id", title, email, phone, mobile, description and
 *   every custom value are cleared, activity contents cleared, notes, attachments (files too) and email records
 *   deleted. Contacts: name becomes "已匿名 #id", title, email, phone and custom values cleared, email records deleted,
 *   the portal account disabled with its sign-in email and password removed. Both are marked opted out and stamped;
 *   anonymised records cannot be anonymised again. The audit records counts only. Audit logs are append-only, so
 *   names in earlier entries remain (emails and phones were already masked there).
 * - Lead retention (days, 30–3650, off by default): unconverted, unqualified leads not updated within the period can
 *   be anonymised. Admins preview the count and then run it, up to 200 per run; nothing runs on a schedule.
 */
import { z } from 'zod';
import type { Prisma } from '@/generated/prisma/client';
import { LeadStatus } from '@/generated/prisma/enums';
import { audit, by } from '../audit';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import { requirePermission } from '../permissions';
import { removeFile } from '../storage';

/** 每次执行保留期限最多处理的线索数 / max leads per retention run */
export const RETENTION_BATCH = 200;

/** 保留期限设置 / retention settings */
export const privacySettingsSchema = z.strictObject({ leadRetentionDays: z.number().int().min(30).max(3650).nullable() });
/** 匿名化请求 / anonymisation request */
export const anonymizeSchema = z.strictObject({ entity: z.enum(['LEAD', 'CONTACT']), id: z.uuid() });

/** 匿名化后的名称 / the name after anonymisation */
const anonymousName = (id: string) => `已匿名 #${id.slice(0, 8)}`;

/** 超过保留期限的线索条件 / leads past the retention period */
function retentionWhere(organizationId: string, days: number, now = new Date()): Prisma.LeadWhereInput {
  return { organizationId, status: LeadStatus.UNQUALIFIED, convertedAt: null, anonymizedAt: null, updatedAt: { lt: new Date(now.getTime() - days * 86_400_000) } };
}

/**
 * 隐私设置与超过保留期限的线索数。
 * Privacy settings and the number of leads past the retention period.
 */
export async function getPrivacy(ctx: AuthContext) {
  requirePermission(ctx, 'privacy.manage');
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { leadRetentionDays: true } });
  const due = org.leadRetentionDays ? await prisma.lead.count({ where: retentionWhere(ctx.organizationId, org.leadRetentionDays) }) : 0;
  const anonymized = await prisma.lead.count({ where: { organizationId: ctx.organizationId, anonymizedAt: { not: null } } });
  const contacts = await prisma.contact.count({ where: { organizationId: ctx.organizationId, anonymizedAt: { not: null } } });
  return { leadRetentionDays: org.leadRetentionDays, due, batch: RETENTION_BATCH, anonymized: { leads: anonymized, contacts } };
}

/**
 * 修改线索保留期限（写审计）。
 * Change the lead retention period (audited).
 */
export async function updatePrivacy(ctx: AuthContext, input: z.infer<typeof privacySettingsSchema>) {
  requirePermission(ctx, 'privacy.manage');
  await prisma.$transaction(async (tx) => {
    const before = await tx.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { leadRetentionDays: true } });
    if (before.leadRetentionDays === input.leadRetentionDays) return;
    await tx.organization.update({ where: { id: ctx.organizationId }, data: { leadRetentionDays: input.leadRetentionDays } });
    await audit(tx, { ...by(ctx), action: 'privacy.update', entityType: 'privacy', changes: { leadRetentionDays: [before.leadRetentionDays, input.leadRetentionDays] } });
  });
  return getPrivacy(ctx);
}

/** 删除邮件记录（经 Outbox 级联）/ delete email records (cascading from the outbox) */
async function dropEmails(tx: Prisma.TransactionClient, organizationId: string, where: { leadId?: string; contactId?: string }): Promise<number> {
  const rows = await tx.emailMessage.findMany({ where: { organizationId, ...where }, select: { outboxId: true } });
  if (rows.length) await tx.emailOutbox.deleteMany({ where: { organizationId, id: { in: rows.map((r) => r.outboxId) } } });
  return rows.length;
}

/**
 * 在事务内匿名化一条线索；返回要删除的附件文件 ID（提交后删除文件）。
 * Anonymise one lead inside a transaction; returns attachment file ids to delete after commit.
 */
async function anonymizeLead(tx: Prisma.TransactionClient, ctx: AuthContext, id: string, via: string): Promise<string[]> {
  const org = ctx.organizationId;
  const [{ count: notes }, attachments, { count: activities }, emails] = await Promise.all([
    tx.note.deleteMany({ where: { organizationId: org, leadId: id } }),
    tx.attachment.findMany({ where: { organizationId: org, leadId: id }, select: { id: true } }),
    tx.activity.updateMany({ where: { organizationId: org, leadId: id }, data: { content: null } }),
    dropEmails(tx, org, { leadId: id }),
  ]);
  await tx.attachment.deleteMany({ where: { organizationId: org, leadId: id } });
  await tx.lead.update({
    where: { id },
    data: { name: anonymousName(id), title: null, email: null, phone: null, mobile: null, description: null, custom: {}, emailOptOut: true, anonymizedAt: new Date() },
  });
  await audit(tx, { ...by(ctx), action: 'lead.anonymize', entityType: 'lead', entityId: id, changes: { via, notes, attachments: attachments.length, activities, emails } });
  return attachments.map((a) => a.id);
}

/**
 * 在事务内匿名化一名联系人。
 * Anonymise one contact inside a transaction.
 */
async function anonymizeContact(tx: Prisma.TransactionClient, ctx: AuthContext, id: string): Promise<void> {
  const org = ctx.organizationId;
  const emails = await dropEmails(tx, org, { contactId: id });
  // 门户账号：停用并清除登录信息（工单评论保留）/ portal account: disabled, sign-in data removed (ticket comments stay)
  const portal = await tx.portalUser.findFirst({ where: { organizationId: org, contactId: id }, select: { id: true } });
  if (portal) {
    await tx.portalSession.deleteMany({ where: { portalUserId: portal.id } });
    await tx.portalUser.update({ where: { id: portal.id }, data: { email: `anonymized-${portal.id}@invalid`, passwordHash: null, status: 'DISABLED', inviteTokenHash: null, inviteExpiresAt: null } });
  }
  await tx.contact.update({ where: { id }, data: { name: anonymousName(id), title: null, email: null, phone: null, custom: {}, emailOptOut: true, anonymizedAt: new Date() } });
  await audit(tx, { ...by(ctx), action: 'contact.anonymize', entityType: 'contact', entityId: id, changes: { emails, portal: !!portal } });
}

/**
 * 匿名化一条线索或联系人（不可恢复）。
 * Anonymise a lead or contact (irreversible).
 * @throws 404 不存在 / not found；409 已匿名化 / already anonymised
 */
export async function anonymize(ctx: AuthContext, input: z.infer<typeof anonymizeSchema>): Promise<{ anonymizedAt: Date }> {
  requirePermission(ctx, 'privacy.manage');
  const files = await prisma.$transaction(async (tx) => {
    // 锁定记录，防止并发重复匿名化 / lock the row against concurrent runs
    const rows =
      input.entity === 'LEAD'
        ? await tx.$queryRaw<{ anonymized_at: Date | null }[]>`SELECT anonymized_at FROM leads WHERE id = ${input.id}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`
        : await tx.$queryRaw<{ anonymized_at: Date | null }[]>`SELECT anonymized_at FROM contacts WHERE id = ${input.id}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
    if (!rows.length) throw notFound();
    if (rows[0]!.anonymized_at) throw new ApiError(409, 'CONFLICT', 'Already anonymised', { id: ['already_anonymized'] });
    if (input.entity === 'LEAD') return anonymizeLead(tx, ctx, input.id, 'manual');
    await anonymizeContact(tx, ctx, input.id);
    return [];
  });
  for (const f of files) await removeFile(ctx.organizationId, f);
  return { anonymizedAt: new Date() };
}

/**
 * 按保留期限匿名化线索（每次最多 200 条）；返回处理数与剩余数。
 * Anonymise leads past the retention period (up to 200 per run); returns the processed and remaining counts.
 * @throws 409 未设置保留期限 / no retention period set
 */
export async function runRetention(ctx: AuthContext): Promise<{ anonymized: number; remaining: number }> {
  requirePermission(ctx, 'privacy.manage');
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { leadRetentionDays: true } });
  if (!org.leadRetentionDays) throw new ApiError(409, 'CONFLICT', 'No retention period', { leadRetentionDays: ['not_set'] });
  const days = org.leadRetentionDays;
  const ids = (await prisma.lead.findMany({ where: retentionWhere(ctx.organizationId, days), select: { id: true }, orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }], take: RETENTION_BATCH })).map((l) => l.id);
  let anonymized = 0;
  for (const id of ids) {
    const files = await prisma.$transaction(async (tx) => {
      // 事务内复核条件（期间可能被修改或已处理）/ re-check inside the transaction (it may have changed meanwhile)
      const [row] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM leads WHERE id = ${id}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
      if (!row || !(await tx.lead.count({ where: { id, ...retentionWhere(ctx.organizationId, days) } }))) return null;
      return anonymizeLead(tx, ctx, id, 'retention');
    });
    if (!files) continue;
    anonymized += 1;
    for (const f of files) await removeFile(ctx.organizationId, f);
  }
  const remaining = await prisma.lead.count({ where: retentionWhere(ctx.organizationId, days) });
  await prisma.$transaction(async (tx) => {
    await audit(tx, { ...by(ctx), action: 'privacy.retention_run', entityType: 'privacy', changes: { leadRetentionDays: days, anonymized, remaining } });
  });
  return { anonymized, remaining };
}
