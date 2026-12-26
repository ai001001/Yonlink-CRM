/**
 * 邮件（#64 第一部分，对标 Zoho CRM 的记录邮件与邮件模板）：从线索、联系人发送纯文本邮件，经事务性 Outbox 投递。
 * - 状态：服务器是否配置了 SMTP 与 Outbox 密钥（都只在环境变量中），发件地址，本人今日已发与上限。
 * - 模板：名称（组织内唯一）、主题、正文、启用；主题与正文可含合并字段 {{name}}、{{company}}、{{account}}、{{title}}、
 *   {{owner}}、{{sender}}。维护需 emailtemplate.manage（管理员、经理），写审计；所有用户可读启用的模板。
 * - 发送：
 *   - 需 record.update.own（只读用户不能发），记录须对发件人可见；收件人取记录的邮箱，邮箱字段对发件人隐藏时 403。
 *   - 合并字段按发件人可见的值在服务端替换（隐藏字段为空）。
 *   - 未配置 503，记录没有邮箱 400，超过每人每日上限（200）429。
 *   - 全系统发信上限（2026-12-22 负责人要求）：所有组织与用户合计，最近 24 小时已发出与排队中的邮件达到
 *     EMAIL_GLOBAL_DAILY_LIMIT（默认 50）时拒绝（429 global_daily_limit）；发信服务（Resend 免费额度）按账号计数。
 *   - 同一事务内写 Outbox（收件人、主题、正文只在加密载荷中）、邮件元数据与审计（收件人脱敏）。
 * - 投递（定时任务 sweepEmails，见 ER 设计 §3.11）：
 *   - 领取到期任务与租约过期的任务（FOR UPDATE SKIP LOCKED），租约 5 分钟。
 *   - 写回时校验租约与次数（围栏），旧的执行者不能覆盖结果。
 *   - 成功为已发送；4xx、网络、超时按退避重试；5xx、认证失败、超过次数或截止时间为失败。
 *   - 密钥不可用时暂停，不计次数，到截止时间后失败。
 *   - 投递前再次检查全系统上限：最近 24 小时已发送达到上限时，剩余任务推迟 30 分钟、不计次数。
 *   - 进入已发送、失败、取消时同一语句清理密文。
 * - 记录的邮件列表：只返回元数据与投递状态（主题与正文不保存）。
 * Email (#64 part 1, cf. Zoho CRM record emails and templates): plain-text emails from leads and contacts, delivered
 * through the transactional outbox. Status: whether the server has SMTP and outbox keys (env only), the sender
 * address, and today's sent count and cap. Templates: a unique name, subject, body and active flag, with merge fields;
 * maintained with emailtemplate.manage (admins, managers), audited; active templates are readable by everyone.
 * Sending needs record.update.own (read-only users cannot send) and a visible record; the recipient is the record's
 * email (403 when that field is hidden from the sender); merge fields use the sender's visible values. Unconfigured
 * 503, no email 400, over the per-user daily cap (200) 429. The outbox row (recipient, subject and body only in the
 * encrypted payload), the metadata and the audit (masked recipient) are written in one transaction. Delivery
 * (sweepEmails, ER design §3.11): claims due items and expired leases with SKIP LOCKED and a 5-minute lease; writes
 * are fenced by lease holder and attempt; success → sent; 4xx, network and timeouts retry with back-off; 5xx, auth
 * failures, too many attempts or the deadline → failed; an unavailable key pauses without counting until the
 * deadline; ciphertext is purged in the same statement on sent, failed or cancelled. Record email lists return
 * metadata and delivery status only (subject and body are not stored).
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { EmailOutboxStatus, Prisma } from '@/generated/prisma/client';
import { audit, by } from '../audit';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { decryptPayload, encryptPayload, KeyUnavailableError, maskEmail, outboxKeyring, type OutboxBinding } from '../email-crypto';
import { fromAddress, sendMail, smtpConfig, SmtpSendError } from '../email-transport';
import { ApiError, notFound } from '../errors';
import { maskRecord } from '../field-security';
import { can, requirePermission } from '../permissions';
import { requiredText } from '../validation';
import { getContact } from './accounts';
import { getLead } from './leads';

/** 每人每日发送上限 / per-user daily cap */
export const EMAIL_DAILY_LIMIT = 200;
/**
 * 全系统最近 24 小时发信上限（所有组织合计；服务器环境变量 EMAIL_GLOBAL_DAILY_LIMIT，默认 50，非法值按 50）。
 * System-wide sending cap over the last 24 hours (all organizations; EMAIL_GLOBAL_DAILY_LIMIT, default 50, invalid → 50).
 */
export function globalDailyLimit(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.EMAIL_GLOBAL_DAILY_LIMIT ?? 50);
  return Number.isInteger(n) && n > 0 ? n : 50;
}
const DAY_MS = 86_400_000;
/** 最近 24 小时已发送（全系统）/ sent in the last 24 hours (system-wide) */
const sentLastDay = (db: Prisma.TransactionClient | typeof prisma, now: Date) => db.emailOutbox.count({ where: { status: 'SENT', sentAt: { gte: new Date(now.getTime() - DAY_MS) } } });

/** 每组织模板上限 / templates per organization */
export const MAX_EMAIL_TEMPLATES = 100;
/** 记录邮件的投递期限 / delivery deadline for record emails */
const DELIVER_WITHIN_MS = 3 * 86_400_000;
/** 租约 / lease */
const LEASE_MS = 5 * 60_000;
/** 重试退避（分钟）/ retry back-off (minutes) */
const BACKOFF_MIN = [1, 5, 15, 60, 180, 360, 720];
/** 事件类型 / event type */
const EVENT = 'crm.email';
/** 合并字段 / merge fields */
export const MERGE_FIELDS = ['name', 'company', 'account', 'title', 'owner', 'sender'] as const;

/** 正文与主题 / body and subject */
const subjectText = requiredText(200).refine((v) => !/[\r\n]/.test(v), 'no_line_breaks');
const bodyText = z.string().max(20_000).refine((v) => v.trim().length > 0, 'required');

/** 模板 / template */
export const templateCreateSchema = z.strictObject({ name: requiredText(100), subject: subjectText, body: bodyText, isActive: z.boolean().default(true) });
export const templateUpdateSchema = z.strictObject({ name: requiredText(100), subject: subjectText, body: bodyText, isActive: z.boolean() }).partial();
/** 发送 / send */
export const emailSendSchema = z.strictObject({ entity: z.enum(['lead', 'contact']), id: z.uuid(), templateId: z.uuid().nullish(), subject: subjectText, body: bodyText });
/** 记录的邮件列表 / a record's emails */
export const emailListSchema = z.strictObject({ entity: z.enum(['lead', 'contact']), id: z.uuid() });

/** 当天（UTC）开始 / start of today (UTC) */
const todayStart = (now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

/**
 * 邮件状态（所有登录用户可读；不返回主机、账号与密钥）。
 * Email status (readable by everyone; never returns the host, account or keys).
 */
export async function getEmailStatus(ctx: AuthContext) {
  const cfg = smtpConfig();
  const sentToday = await prisma.emailMessage.count({ where: { organizationId: ctx.organizationId, senderId: ctx.userId, createdAt: { gte: todayStart() } } });
  return { configured: !!cfg && !!outboxKeyring(), smtp: !!cfg, keys: !!outboxKeyring(), from: cfg ? fromAddress(cfg) : null, sentToday, dailyLimit: EMAIL_DAILY_LIMIT, globalLimit: globalDailyLimit() };
}

const templateSelect = { id: true, name: true, subject: true, body: true, isActive: true, createdAt: true, updatedAt: true, createdBy: { select: { id: true, name: true } } } satisfies Prisma.EmailTemplateSelect;

/** 名称重复 / duplicate name */
function nameTaken(err: unknown): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ApiError(409, 'CONFLICT', 'Template name already exists', { name: ['taken'] });
  throw err;
}

/**
 * 模板列表：维护者看全部，其他人只看启用的。
 * Templates: maintainers see all, others only active ones.
 */
export async function listTemplates(ctx: AuthContext) {
  const all = can(ctx, 'emailtemplate.manage');
  return { items: await prisma.emailTemplate.findMany({ where: { organizationId: ctx.organizationId, ...(all ? {} : { isActive: true }) }, select: templateSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }] }), mergeFields: MERGE_FIELDS };
}

/**
 * 新建模板。
 * Create a template.
 */
export async function createTemplate(ctx: AuthContext, input: z.infer<typeof templateCreateSchema>) {
  requirePermission(ctx, 'emailtemplate.manage');
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtextextended(${`emailtemplate:${ctx.organizationId}`}, 0))`;
      if ((await tx.emailTemplate.count({ where: { organizationId: ctx.organizationId } })) >= MAX_EMAIL_TEMPLATES) throw new ApiError(409, 'CONFLICT', 'Too many templates', { name: ['limit_reached'] });
      const t = await tx.emailTemplate.create({ data: { ...input, organizationId: ctx.organizationId, createdById: ctx.userId }, select: templateSelect });
      await audit(tx, { ...by(ctx), action: 'emailtemplate.create', entityType: 'emailtemplate', entityId: t.id, changes: { after: { name: t.name, subject: t.subject, isActive: t.isActive } } });
      return t;
    });
  } catch (err) {
    nameTaken(err);
  }
}

/**
 * 修改模板。
 * Update a template.
 */
export async function updateTemplate(ctx: AuthContext, id: string, input: z.infer<typeof templateUpdateSchema>) {
  requirePermission(ctx, 'emailtemplate.manage');
  const current = await prisma.emailTemplate.findFirst({ where: { id, organizationId: ctx.organizationId }, select: templateSelect });
  if (!current) throw notFound();
  try {
    return await prisma.$transaction(async (tx) => {
      const t = await tx.emailTemplate.update({ where: { id }, data: input, select: templateSelect });
      const fields = Object.fromEntries((['name', 'subject', 'isActive'] as const).filter((k) => current[k] !== t[k]).map((k) => [k, [current[k], t[k]]]));
      if (current.body !== t.body) fields.body = ['…', '…'];
      if (Object.keys(fields).length) await audit(tx, { ...by(ctx), action: 'emailtemplate.update', entityType: 'emailtemplate', entityId: id, changes: { name: t.name, fields } });
      return t;
    });
  } catch (err) {
    nameTaken(err);
  }
}

/**
 * 删除模板（已发邮件保留模板名称）。
 * Delete a template (sent emails keep its name).
 */
export async function deleteTemplate(ctx: AuthContext, id: string): Promise<void> {
  requirePermission(ctx, 'emailtemplate.manage');
  const current = await prisma.emailTemplate.findFirst({ where: { id, organizationId: ctx.organizationId }, select: { name: true } });
  if (!current) throw notFound();
  await prisma.$transaction(async (tx) => {
    await tx.emailTemplate.delete({ where: { id } });
    await audit(tx, { ...by(ctx), action: 'emailtemplate.delete', entityType: 'emailtemplate', entityId: id, changes: { before: { name: current.name } } });
  });
}

/** 收件记录：邮箱与合并字段（按发件人可见的值）/ the recipient record: email and merge values (as visible to the sender) */
async function recipientOf(ctx: AuthContext, entity: 'lead' | 'contact', id: string) {
  if (entity === 'lead') {
    const raw = await getLead(ctx, id);
    const r = maskRecord(ctx, 'LEAD', raw) as typeof raw & Record<string, unknown>;
    return { hidden: !('email' in r), optOut: raw.emailOptOut, email: (r.email as string | null | undefined) ?? null, values: { name: r.name, company: (r.company as string | null) ?? '', account: '', title: (r.title as string | null | undefined) ?? '', owner: r.owner?.name ?? '' } };
  }
  const raw = await getContact(ctx, id);
  const r = maskRecord(ctx, 'CONTACT', raw) as typeof raw & Record<string, unknown>;
  return { hidden: !('email' in r), optOut: raw.emailOptOut, email: (r.email as string | null | undefined) ?? null, values: { name: r.name, company: r.account.name, account: r.account.name, title: (r.title as string | null | undefined) ?? '', owner: r.account.owner?.name ?? '' } };
}

/**
 * 替换合并字段（未知字段保留原样）。
 * Replace merge fields (unknown fields stay as written).
 */
export function renderMerge(text: string, values: Record<string, string>): string {
  return text.replace(/\{\{\s*([a-z]+)\s*\}\}/g, (all, key: string) => (key in values ? (values[key] ?? '') : all));
}

/**
 * 从记录发送邮件（写入 Outbox，由定时任务投递）。
 * Send an email from a record (queued in the outbox; the timer job delivers it).
 * @throws ApiError 503 未配置 / not configured；403 邮箱隐藏 / email hidden；409 已退订 / opted out；400 没有邮箱 / no email；429 超过上限 / daily cap
 */
export async function sendEmail(ctx: AuthContext, input: z.infer<typeof emailSendSchema>) {
  requirePermission(ctx, 'record.update.own');
  const ring = outboxKeyring();
  if (!smtpConfig() || !ring) throw new ApiError(503, 'NOT_CONFIGURED', 'Email is not configured', { email: ['not_configured'] });
  const rec = await recipientOf(ctx, input.entity, input.id);
  if (rec.hidden) throw new ApiError(403, 'FORBIDDEN', 'The email field is hidden', { email: ['field_hidden'] });
  // 已退订（#83）：不发信 / opted out (#83): no email
  if (rec.optOut) throw new ApiError(409, 'CONFLICT', 'The recipient opted out of email', { email: ['opted_out'] });
  if (!rec.email || !z.email().safeParse(rec.email).success) throw new ApiError(400, 'VALIDATION_ERROR', 'The record has no valid email', { email: ['no_email'] });
  const sender = await prisma.user.findUniqueOrThrow({ where: { id: ctx.userId }, select: { name: true, email: true } });
  const template = input.templateId ? await prisma.emailTemplate.findFirst({ where: { id: input.templateId, organizationId: ctx.organizationId, isActive: true }, select: { id: true, name: true } }) : null;
  if (input.templateId && !template) throw new ApiError(400, 'VALIDATION_ERROR', 'Unknown template', { templateId: ['not_found'] });
  const values = { ...rec.values, sender: sender.name };
  const subject = renderMerge(input.subject, values).replace(/[\r\n]+/g, ' ').slice(0, 200);
  const text = renderMerge(input.body, values);
  const hint = maskEmail(rec.email);
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    // 每人每日上限在锁内判断 / the per-user daily cap is checked under a lock
    await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtextextended(${`email:${ctx.organizationId}:${ctx.userId}`}, 0))`;
    if ((await tx.emailMessage.count({ where: { organizationId: ctx.organizationId, senderId: ctx.userId, createdAt: { gte: todayStart(now) } } })) >= EMAIL_DAILY_LIMIT) {
      throw new ApiError(429, 'RATE_LIMITED', 'Daily email limit reached', { email: ['daily_limit'] });
    }
    // 全系统上限：最近 24 小时已发出与排队中（不含失败与取消）的合计，全局锁内判断 / system-wide cap: sent plus queued in the last 24 hours, under a global lock
    await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtextextended('email:global', 0))`;
    if ((await tx.emailOutbox.count({ where: { createdAt: { gte: new Date(now.getTime() - DAY_MS) }, status: { notIn: ['FAILED', 'CANCELLED'] } } })) >= globalDailyLimit()) {
      throw new ApiError(429, 'RATE_LIMITED', 'System-wide daily email limit reached', { email: ['global_daily_limit'] });
    }
    const id = randomUUID();
    const binding: OutboxBinding = { id, eventType: EVENT, organizationId: ctx.organizationId, idempotencyKey: `crm.email:${id}` };
    const sealed = encryptPayload(ring, binding, { to: rec.email, replyTo: sender.email, subject, text });
    await tx.emailOutbox.create({
      data: {
        id,
        organizationId: ctx.organizationId,
        eventType: EVENT,
        idempotencyKey: binding.idempotencyKey,
        subjectType: input.entity,
        subjectId: input.id,
        recipientHint: hint,
        payloadCiphertext: new Uint8Array(sealed.ciphertext),
        payloadNonce: new Uint8Array(sealed.nonce),
        payloadKeyId: sealed.keyId,
        deliverBefore: new Date(now.getTime() + DELIVER_WITHIN_MS),
      },
    });
    const m = await tx.emailMessage.create({
      data: { organizationId: ctx.organizationId, outboxId: id, senderId: ctx.userId, leadId: input.entity === 'lead' ? input.id : null, contactId: input.entity === 'contact' ? input.id : null, recipientHint: hint, templateId: template?.id ?? null, templateName: template?.name ?? null },
      select: { id: true, createdAt: true },
    });
    await audit(tx, { ...by(ctx), action: `${input.entity}.email_sent`, entityType: input.entity, entityId: input.id, changes: { recipient: hint, template: template?.name ?? null, messageId: m.id } });
    return { id: m.id, status: EmailOutboxStatus.PENDING, recipientHint: hint, createdAt: m.createdAt };
  });
}

/**
 * 系统邮件入队（如注册邮箱验证）：与客户邮件相同的加密发件队列与全系统每日上限，没有回复地址，不记入客户邮件记录。
 * 须在调用方事务内执行，上限在全局锁内判断；发信未配置时返回 503，达到上限返回 429。
 * Enqueue a system email (e.g. registration verification): the same encrypted outbox and system-wide daily cap as
 * CRM email, no reply-to, not recorded as a CRM email. Runs inside the caller's transaction; the cap is checked under
 * the global lock. 503 when email is not configured, 429 at the cap.
 * @returns 发件队列 ID / the outbox id
 */
export async function enqueueSystemEmail(
  tx: Prisma.TransactionClient,
  input: { organizationId: string; eventType: string; to: string; subject: string; text: string; subjectType?: string; subjectId?: string },
): Promise<string> {
  const ring = outboxKeyring();
  if (!smtpConfig() || !ring) throw new ApiError(503, 'NOT_CONFIGURED', 'Email is not configured', { email: ['not_configured'] });
  const now = new Date();
  await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtextextended('email:global', 0))`;
  if ((await tx.emailOutbox.count({ where: { createdAt: { gte: new Date(now.getTime() - DAY_MS) }, status: { notIn: ['FAILED', 'CANCELLED'] } } })) >= globalDailyLimit()) {
    throw new ApiError(429, 'RATE_LIMITED', 'System-wide daily email limit reached', { email: ['global_daily_limit'] });
  }
  const id = randomUUID();
  const binding: OutboxBinding = { id, eventType: input.eventType, organizationId: input.organizationId, idempotencyKey: `${input.eventType}:${id}` };
  const sealed = encryptPayload(ring, binding, { to: input.to, subject: input.subject.replace(/[\r\n]+/g, ' ').slice(0, 200), text: input.text });
  await tx.emailOutbox.create({
    data: {
      id,
      organizationId: input.organizationId,
      eventType: input.eventType,
      idempotencyKey: binding.idempotencyKey,
      subjectType: input.subjectType ?? null,
      subjectId: input.subjectId ?? null,
      recipientHint: maskEmail(input.to),
      payloadCiphertext: new Uint8Array(sealed.ciphertext),
      payloadNonce: new Uint8Array(sealed.nonce),
      payloadKeyId: sealed.keyId,
      deliverBefore: new Date(now.getTime() + DELIVER_WITHIN_MS),
    },
  });
  return id;
}

/**
 * 记录的邮件（最新在前，最多 100 封；只有元数据与投递状态）。
 * A record's emails (newest first, up to 100; metadata and delivery status only).
 */
export async function listEmails(ctx: AuthContext, query: z.infer<typeof emailListSchema>) {
  if (query.entity === 'lead') await getLead(ctx, query.id);
  else await getContact(ctx, query.id);
  const rows = await prisma.emailMessage.findMany({
    where: { organizationId: ctx.organizationId, ...(query.entity === 'lead' ? { leadId: query.id } : { contactId: query.id }) },
    select: { id: true, recipientHint: true, templateName: true, createdAt: true, sender: { select: { id: true, name: true } }, outbox: { select: { status: true, attemptCount: true, sentAt: true, failedAt: true, lastErrorCode: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    take: 100,
  });
  return { items: rows.map(({ outbox, ...m }) => ({ ...m, status: outbox.status, attempts: outbox.attemptCount, sentAt: outbox.sentAt, failedAt: outbox.failedAt, error: outbox.lastErrorCode })) };
}

// ---------------------------------------------------------------------------
// 投递 / delivery

/** 领取到的任务 / a claimed item */
interface Claimed {
  id: string;
  organization_id: string;
  event_type: string;
  idempotency_key: string;
  payload_ciphertext: Uint8Array;
  payload_nonce: Uint8Array;
  payload_key_id: string;
  attempt_count: number;
  max_attempts: number;
  deliver_before: Date;
}

/** 解密后的载荷 / the decrypted payload */
interface Payload {
  to: string;
  replyTo: string | null;
  subject: string;
  text: string;
}

/**
 * 写回终态并清理密文（围栏：仍由本执行者持有且次数一致）。
 * Write a terminal state and purge the ciphertext (fenced by holder and attempt).
 */
async function finish(item: Claimed, worker: string, status: 'SENT' | 'FAILED', errorCode: string | null): Promise<boolean> {
  const n = await prisma.$executeRaw`
    UPDATE email_outbox SET status = ${status}::email_outbox_status,
      sent_at = CASE WHEN ${status} = 'SENT' THEN now() ELSE NULL END,
      failed_at = CASE WHEN ${status} = 'FAILED' THEN now() ELSE NULL END,
      last_error_code = COALESCE(${errorCode}, last_error_code), last_error_at = CASE WHEN ${errorCode}::text IS NULL THEN last_error_at ELSE now() END,
      payload_ciphertext = NULL, payload_nonce = NULL, payload_key_id = NULL, payload_purged_at = now(),
      locked_by = NULL, locked_at = NULL, lease_expires_at = NULL, updated_at = now()
    WHERE id = ${item.id}::uuid AND status = 'PROCESSING' AND locked_by = ${worker} AND attempt_count = ${item.attempt_count}`;
  return n === 1;
}

/**
 * 释放为待重试（围栏）；countAttempt 为 false 时回退次数（密钥不可用不计次）。
 * Release for a retry (fenced); countAttempt false rolls the attempt back (an unavailable key does not count).
 */
async function retryLater(item: Claimed, worker: string, at: Date, errorCode: string, countAttempt: boolean): Promise<boolean> {
  const n = await prisma.$executeRaw`
    UPDATE email_outbox SET status = 'RETRY_WAIT', next_attempt_at = ${at}, last_error_code = ${errorCode}, last_error_at = now(),
      attempt_count = attempt_count - ${countAttempt ? 0 : 1}, locked_by = NULL, locked_at = NULL, lease_expires_at = NULL, updated_at = now()
    WHERE id = ${item.id}::uuid AND status = 'PROCESSING' AND locked_by = ${worker} AND attempt_count = ${item.attempt_count}`;
  return n === 1;
}

/**
 * 投递到期的邮件（定时任务入口）。未配置 SMTP 时不领取任何任务。
 * Deliver due emails (timer entry). Nothing is claimed while SMTP is unconfigured.
 */
export async function sweepEmails(opts: { batch?: number; worker?: string; now?: () => Date } = {}) {
  const cfg = smtpConfig();
  const result = { claimed: 0, sent: 0, retry: 0, failed: 0, deferred: 0, configured: !!cfg };
  if (!cfg) return result;
  const ring = outboxKeyring();
  const worker = opts.worker ?? `sweep-${randomUUID()}`;
  const now = opts.now ?? (() => new Date());
  const items = await prisma.$queryRaw<Claimed[]>`
    UPDATE email_outbox o SET status = 'PROCESSING', attempt_count = o.attempt_count + 1, locked_by = ${worker}, locked_at = now(),
      lease_expires_at = now() + ${`${LEASE_MS / 1000} seconds`}::interval, updated_at = now()
    WHERE o.id IN (
      SELECT id FROM email_outbox
      WHERE (status IN ('PENDING', 'RETRY_WAIT') AND next_attempt_at <= now()) OR (status = 'PROCESSING' AND lease_expires_at < now())
      ORDER BY next_attempt_at, id LIMIT ${opts.batch ?? 50} FOR UPDATE SKIP LOCKED)
    RETURNING o.id, o.organization_id, o.event_type, o.idempotency_key, o.payload_ciphertext, o.payload_nonce, o.payload_key_id, o.attempt_count, o.max_attempts, o.deliver_before`;
  result.claimed = items.length;
  const limit = globalDailyLimit();
  let sentDay = await sentLastDay(prisma, now());
  for (const item of items) {
    // 全系统上限已满：推迟 30 分钟、不计次数 / system-wide cap reached: defer 30 minutes without counting
    if (sentDay >= limit) {
      if (await retryLater(item, worker, new Date(now().getTime() + 30 * 60_000), 'global_daily_limit', false)) result.deferred += 1;
      continue;
    }
    // 超过截止时间：失败 / past the deadline: failed
    if (now() > item.deliver_before) {
      if (await finish(item, worker, 'FAILED', 'deadline_exceeded')) result.failed += 1;
      continue;
    }
    const binding: OutboxBinding = { id: item.id, eventType: item.event_type, organizationId: item.organization_id, idempotencyKey: item.idempotency_key };
    let payload: Payload;
    try {
      payload = decryptPayload<Payload>(ring, binding, { ciphertext: item.payload_ciphertext, nonce: item.payload_nonce, keyId: item.payload_key_id });
    } catch (err) {
      if (!(err instanceof KeyUnavailableError)) throw err;
      // 密钥不可用：暂停 5 分钟、不计次数（不降级为明文）/ key unavailable: pause 5 minutes without counting (never fall back to plain text)
      if (await retryLater(item, worker, new Date(now().getTime() + 5 * 60_000), 'key_unavailable', false)) result.deferred += 1;
      continue;
    }
    try {
      await sendMail(cfg, { ...payload, messageId: `<${item.id}@yonlink-crm>` });
      if (await finish(item, worker, 'SENT', null)) {
        result.sent += 1;
        sentDay += 1;
      }
    } catch (err) {
      const e = err instanceof SmtpSendError ? err : new SmtpSendError('smtp_error', true);
      const next = new Date(now().getTime() + BACKOFF_MIN[Math.min(item.attempt_count - 1, BACKOFF_MIN.length - 1)]! * 60_000);
      if (e.retryable && item.attempt_count < item.max_attempts && next < item.deliver_before) {
        if (await retryLater(item, worker, next, e.code, true)) result.retry += 1;
      } else if (await finish(item, worker, 'FAILED', e.code)) result.failed += 1;
    }
  }
  return result;
}
