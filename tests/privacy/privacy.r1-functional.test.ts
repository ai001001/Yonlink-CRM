/**
 * 隐私与合规 第一轮：功能测试（退订：标记与时间由数据库维护、取消退订清空、改其他字段不变、审计；已退订不能发信；
 * 匿名化线索：个人字段与自定义字段清空、备注附件与文件、邮件记录删除、跟进内容清空、业务字段保留、审计只记数量、
 * 不能重复、并发只成功一次；匿名化联系人：门户账号停用并清除登录信息、会话删除；权限：经理与自定义角色不可用、
 * 其他组织 404；保留期限：设置校验与审计、预览数量、只处理不合格未转化且过期的、未设置时 409、执行审计、每次 200 条）。
 * Privacy round 1: functional tests (opt-out: flag and time kept by the database, cleared on opt-in, unchanged by
 * other edits, audited; no email to opted-out records; anonymising leads: personal and custom fields cleared, notes,
 * attachments with files and email records deleted, activity contents cleared, business fields kept, counts-only
 * audit, no repeats, one winner under concurrency; anonymising contacts: portal account disabled with sign-in data
 * removed and sessions deleted; permissions: managers and custom roles refused, other tenants 404; retention:
 * validation and audit, preview counts, only unqualified, unconverted, expired leads, 409 when unset, run audit, 200
 * per run).
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import * as accountContacts from '@/app/api/accounts/[id]/contacts/route';
import * as accounts from '@/app/api/accounts/route';
import * as activities from '@/app/api/activities/route';
import * as contactItem from '@/app/api/contacts/[id]/route';
import * as messages from '@/app/api/email/messages/route';
import * as leadItem from '@/app/api/leads/[id]/route';
import * as leads from '@/app/api/leads/route';
import * as notes from '@/app/api/notes/route';
import * as customFields from '@/app/api/custom-fields/route';
import * as anonymizeRoute from '@/app/api/privacy/anonymize/route';
import * as retention from '@/app/api/privacy/retention/route';
import * as privacy from '@/app/api/privacy/route';
import { prisma } from '@/server/db';
import { GRANTABLE } from '@/server/permissions';
import { randomBytes } from 'node:crypto';
import { addUser, call, createTenant, resetDb } from '../helpers';
import { onDisk, upload } from '../attachments/files';

let a: Awaited<ReturnType<typeof createTenant>>;
const anonymize = (entity: string, id: string, token = a.token) => call(anonymizeRoute.POST, { token, body: { entity, id } });
const details = (r: { json: { error?: { details?: unknown } } }) => r.json.error?.details;

/** 发信配置（只入队，不连接 SMTP）/ email config (queueing only; no SMTP connection) */
function configureEmail() {
  Object.assign(process.env, { SMTP_HOST: '127.0.0.1', SMTP_PORT: '2525', SMTP_TLS: 'none', SMTP_FROM: 'crm@example.test', EMAIL_OUTBOX_KEYS: `k1:${randomBytes(32).toString('base64')}`, EMAIL_OUTBOX_ACTIVE_KEY_ID: 'k1' });
}
afterAll(() => {
  for (const k of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_TLS', 'SMTP_FROM', 'EMAIL_OUTBOX_KEYS', 'EMAIL_OUTBOX_ACTIVE_KEY_ID']) delete process.env[k];
});

beforeEach(async () => {
  await resetDb();
  configureEmail();
  a = await createTenant('A');
});

describe('privacy R1 opt-out', () => {
  it('退订标记、时间、审计与发信拦截 / opt-out flag, time, audit and email refusal', async () => {
    const lead = (await call(leads.POST, { token: a.token, body: { name: '张三', email: 'z@example.com', emailOptOut: true } })).json;
    const row = () => prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    const first = await row();
    expect(first.emailOptOut).toBe(true);
    expect(first.emailOptOutAt).toBeInstanceOf(Date);
    // 改其他字段不改变退订时间 / other edits keep the time
    await call(leadItem.PATCH, { token: a.token, params: { id: lead.id }, body: { company: '星河' }, method: 'PATCH' });
    expect((await row()).emailOptOutAt).toEqual(first.emailOptOutAt);
    // 已退订：不能发信 / opted out: no email
    const refused = await call(messages.POST, { token: a.token, body: { entity: 'lead', id: lead.id, subject: '你好', body: '内容' } });
    expect(refused.status).toBe(409);
    expect(details(refused)).toEqual({ email: ['opted_out'] });
    expect(await prisma.emailOutbox.count()).toBe(0);
    // 取消退订：时间清空，可以发信 / opt back in: time cleared, email allowed
    await call(leadItem.PATCH, { token: a.token, params: { id: lead.id }, body: { emailOptOut: false }, method: 'PATCH' });
    expect(await row()).toMatchObject({ emailOptOut: false, emailOptOutAt: null });
    expect((await call(messages.POST, { token: a.token, body: { entity: 'lead', id: lead.id, subject: '你好', body: '内容' } })).status).toBe(202);
    const logs = await prisma.auditLog.findMany({ where: { entityId: lead.id, action: 'lead.update' }, orderBy: { createdAt: 'asc' } });
    expect(logs.at(-1)?.changes).toMatchObject({ fields: { emailOptOut: [true, false] } });
    // 联系人同样 / contacts too
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
    const c = (await call(accountContacts.POST, { token: a.token, params: { id: acc.id }, body: { name: '李四', email: 'l@example.com', emailOptOut: true } })).json;
    expect((await prisma.contact.findUniqueOrThrow({ where: { id: c.id } })).emailOptOutAt).toBeInstanceOf(Date);
    expect(details(await call(messages.POST, { token: a.token, body: { entity: 'contact', id: c.id, subject: '你好', body: '内容' } }))).toEqual({ email: ['opted_out'] });
    await call(contactItem.PATCH, { token: a.token, params: { id: c.id }, body: { emailOptOut: false }, method: 'PATCH' });
    expect(await prisma.contact.findUniqueOrThrow({ where: { id: c.id } })).toMatchObject({ emailOptOut: false, emailOptOutAt: null });
  });
});

describe('privacy R1 anonymisation', () => {
  it('线索：清除、删除、保留、审计与重复 / leads: cleared, deleted, kept, audited, no repeats', async () => {
    const cf = (await call(customFields.POST, { token: a.token, body: { entity: 'LEAD', label: '微信', type: 'TEXT' } })).json;
    const lead = (await call(leads.POST, { token: a.token, body: { name: '王五', company: '星河科技', title: '经理', email: 'w@example.com', phone: '021-1', mobile: '138', description: '私人备注', source: 'WEBSITE', custom: { [cf.key]: 'wx_w5' } } })).json;
    await call(notes.POST, { token: a.token, body: { leadId: lead.id, content: '电话里提到家庭住址' } });
    const file = (await upload(a.token, { leadId: lead.id }, '名片.txt', '王五 138')).json;
    await call(activities.POST, { token: a.token, body: { type: 'CALL', subject: '回访', content: '王五说下周再联系', leadId: lead.id } });
    expect((await call(messages.POST, { token: a.token, body: { entity: 'lead', id: lead.id, subject: '你好', body: '内容' } })).status).toBe(202);
    expect(await onDisk(a.org.id, file.id)).toBe(true);

    const r = await anonymize('LEAD', lead.id);
    expect(r.status).toBe(200);
    const after = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    expect(after).toMatchObject({ name: `已匿名 #${lead.id.slice(0, 8)}`, title: null, email: null, phone: null, mobile: null, description: null, custom: {}, emailOptOut: true, company: '星河科技', source: 'WEBSITE', ownerId: a.user.id });
    expect(after.anonymizedAt).toBeInstanceOf(Date);
    expect(await prisma.note.count({ where: { leadId: lead.id } })).toBe(0);
    expect(await prisma.attachment.count({ where: { leadId: lead.id } })).toBe(0);
    expect(await onDisk(a.org.id, file.id)).toBe(false);
    expect(await prisma.emailMessage.count({ where: { leadId: lead.id } })).toBe(0);
    expect(await prisma.emailOutbox.count({ where: { organizationId: a.org.id } })).toBe(0);
    expect((await prisma.activity.findFirstOrThrow({ where: { leadId: lead.id } })).content).toBeNull();
    // 审计只记数量 / the audit records counts only
    const log = await prisma.auditLog.findFirstOrThrow({ where: { entityId: lead.id, action: 'lead.anonymize' } });
    expect(log.changes).toEqual({ via: 'manual', notes: 1, attachments: 1, activities: 1, emails: 1 });
    expect(JSON.stringify(log.changes)).not.toContain('王五');
    // 不能重复；不存在 404 / no repeats; unknown ids 404
    expect(details(await anonymize('LEAD', lead.id))).toEqual({ id: ['already_anonymized'] });
    expect((await anonymize('LEAD', '00000000-0000-4000-8000-000000000000')).status).toBe(404);
    // 并发：只成功一次 / concurrency: one winner
    const l2 = (await call(leads.POST, { token: a.token, body: { name: '赵六' } })).json;
    const both = await Promise.all([anonymize('LEAD', l2.id), anonymize('LEAD', l2.id)]);
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(await prisma.auditLog.count({ where: { entityId: l2.id, action: 'lead.anonymize' } })).toBe(1);
  });

  it('联系人与门户账号、权限 / contacts with portal accounts, permissions', async () => {
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
    const c = (await call(accountContacts.POST, { token: a.token, params: { id: acc.id }, body: { name: '孙七', title: '采购', email: 's7@example.com', phone: '139' } })).json;
    const portal = await prisma.portalUser.create({ data: { organizationId: a.org.id, contactId: c.id, email: 's7@example.com', passwordHash: 'x', status: 'ACTIVE', invitedById: a.user.id } });
    await prisma.portalSession.create({ data: { portalUserId: portal.id, tokenHash: 'a'.repeat(64), expiresAt: new Date(Date.now() + 3600_000) } });

    // 经理不能匿名化；privacy.manage 不能授予自定义角色；其他组织 404 / managers refused; not grantable; other tenants 404
    const mgr = await addUser(a.org.id, 'MANAGER', '经理');
    expect((await anonymize('CONTACT', c.id, mgr.token)).status).toBe(403);
    expect(GRANTABLE).not.toContain('privacy.manage');
    const b = await createTenant('B');
    expect((await anonymize('CONTACT', c.id, b.token)).status).toBe(404);

    expect((await anonymize('CONTACT', c.id)).status).toBe(200);
    expect(await prisma.contact.findUniqueOrThrow({ where: { id: c.id } })).toMatchObject({ name: `已匿名 #${c.id.slice(0, 8)}`, title: null, email: null, phone: null, emailOptOut: true, accountId: acc.id });
    expect(await prisma.portalUser.findUniqueOrThrow({ where: { id: portal.id } })).toMatchObject({ email: `anonymized-${portal.id}@invalid`, passwordHash: null, status: 'DISABLED' });
    expect(await prisma.portalSession.count({ where: { portalUserId: portal.id } })).toBe(0);
    expect((await prisma.auditLog.findFirstOrThrow({ where: { entityId: c.id, action: 'contact.anonymize' } })).changes).toEqual({ emails: 0, portal: true });
  });
});

describe('privacy R1 retention', () => {
  it('设置、预览、执行与批量上限 / settings, preview, runs and the batch cap', async () => {
    const put = (body: object, token = a.token) => call(privacy.PUT, { token, body, method: 'PUT' });
    expect((await put({ leadRetentionDays: 29 })).status).toBe(400);
    expect((await put({ leadRetentionDays: 3651 })).status).toBe(400);
    const mgr = await addUser(a.org.id, 'MANAGER', '经理');
    expect((await call(privacy.GET, { token: mgr.token })).status).toBe(403);
    expect(details(await call(retention.POST, { token: a.token }))).toEqual({ leadRetentionDays: ['not_set'] });

    // 过期的不合格线索、近期的、合格的、已转化的 / expired unqualified, recent, qualified, converted
    const mk = async (name: string, status: string) => (await call(leads.POST, { token: a.token, body: { name, status } })).json.id as string;
    const old = await mk('过期不合格', 'UNQUALIFIED');
    const recent = await mk('近期不合格', 'UNQUALIFIED');
    const qualified = await mk('过期合格', 'QUALIFIED');
    const converted = await mk('过期已转化', 'UNQUALIFIED');
    // 已转化的线索状态为 CONVERTED（数据库约束）/ converted leads have status CONVERTED (database check)
    await prisma.lead.update({ where: { id: converted }, data: { status: 'CONVERTED', convertedAt: new Date() } });
    await prisma.$executeRaw`UPDATE leads SET updated_at = now() - interval '400 days' WHERE id IN (${old}::uuid, ${qualified}::uuid, ${converted}::uuid)`;

    expect((await put({ leadRetentionDays: 365 })).json).toMatchObject({ leadRetentionDays: 365, due: 1, batch: 200 });
    const run = await call(retention.POST, { token: a.token });
    expect(run.json).toEqual({ anonymized: 1, remaining: 0 });
    const names = Object.fromEntries((await prisma.lead.findMany({ where: { id: { in: [old, recent, qualified, converted] } } })).map((l) => [l.id, l.name]));
    expect(names).toEqual({ [old]: `已匿名 #${old.slice(0, 8)}`, [recent]: '近期不合格', [qualified]: '过期合格', [converted]: '过期已转化' });
    expect((await prisma.auditLog.findFirstOrThrow({ where: { entityId: old, action: 'lead.anonymize' } })).changes).toMatchObject({ via: 'retention' });
    const runs = await prisma.auditLog.findMany({ where: { organizationId: a.org.id, action: { startsWith: 'privacy.' } }, orderBy: { createdAt: 'asc' } });
    expect(runs.map((l) => [l.action, l.changes])).toEqual([
      ['privacy.update', { leadRetentionDays: [null, 365] }],
      ['privacy.retention_run', { leadRetentionDays: 365, anonymized: 1, remaining: 0 }],
    ]);
    expect((await call(privacy.GET, { token: a.token })).json).toMatchObject({ due: 0, anonymized: { leads: 1, contacts: 0 } });

    // 每次最多 200 条 / up to 200 per run
    await prisma.lead.createMany({ data: Array.from({ length: 201 }, (_, i) => ({ organizationId: a.org.id, name: `批量${i}`, status: 'UNQUALIFIED' as const, ownerId: a.user.id })) });
    await prisma.$executeRaw`UPDATE leads SET updated_at = now() - interval '400 days' WHERE organization_id = ${a.org.id}::uuid AND name LIKE '批量%'`;
    expect((await call(retention.POST, { token: a.token })).json).toEqual({ anonymized: 200, remaining: 1 });
    // 关闭 / turn off
    expect((await put({ leadRetentionDays: null })).json).toMatchObject({ leadRetentionDays: null, due: 0 });
  });
});
