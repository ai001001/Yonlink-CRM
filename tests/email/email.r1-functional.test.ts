/**
 * 邮件框架 第一轮：功能测试（配置解析：SMTP 与密钥环；载荷加密：往返、绑定不符、篡改、缺少密钥；模板：权限、校验、
 * 名称唯一、启停、审计；发送：未配置 503、只读 403、不可见 404、邮箱隐藏 403、没有邮箱 400、合并字段、Outbox 中没有
 * 明文、元数据与审计、每日上限 429；投递：成功并清理密文、4xx 重试、5xx 失败、截止时间、密钥不可用暂停不计次、租约
 * 过期重新领取、并发不重复、未配置时不领取）。
 * SMTP 服务由测试内的本地模拟服务提供（tests/email/smtp-mock.ts），不是线上功能的替身。
 * Email framework round 1: functional tests. SMTP is a local mock inside the tests (tests/email/smtp-mock.ts).
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as accountContacts from '@/app/api/accounts/[id]/contacts/route';
import * as fieldPerms from '@/app/api/field-permissions/route';
import * as leads from '@/app/api/leads/route';
import * as messages from '@/app/api/email/messages/route';
import * as status from '@/app/api/email/status/route';
import * as templateItem from '@/app/api/email/templates/[id]/route';
import * as templates from '@/app/api/email/templates/route';
import { decryptPayload, encryptPayload, KeyUnavailableError, maskEmail, outboxKeyring } from '@/server/email-crypto';
import { smtpConfig } from '@/server/email-transport';
import { prisma } from '@/server/db';
import { renderMerge, sweepEmails } from '@/server/modules/emails';
import { addUser, call, createTenant, resetDb } from '../helpers';
import { startSmtpMock, type SmtpMock } from './smtp-mock';

const KEY1 = randomBytes(32).toString('base64');
const KEY2 = randomBytes(32).toString('base64');
let smtp: SmtpMock;
let a: Awaited<ReturnType<typeof createTenant>>;
let rep: Awaited<ReturnType<typeof addUser>>;
let mgr: Awaited<ReturnType<typeof addUser>>;
let ro: Awaited<ReturnType<typeof addUser>>;

/** 配置本地模拟 SMTP 与密钥 / configure the local mock SMTP and keys */
function configure() {
  Object.assign(process.env, { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_TLS: 'none', SMTP_FROM: '永联CRM <crm@example.test>', EMAIL_OUTBOX_KEYS: `k1:${KEY1}`, EMAIL_OUTBOX_ACTIVE_KEY_ID: 'k1' });
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASSWORD;
}
function unconfigure() {
  for (const k of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_TLS', 'SMTP_FROM', 'EMAIL_OUTBOX_KEYS', 'EMAIL_OUTBOX_ACTIVE_KEY_ID']) delete process.env[k];
}

beforeAll(async () => {
  smtp = await startSmtpMock();
});
afterAll(async () => {
  unconfigure();
  await smtp.close();
});
beforeEach(async () => {
  await resetDb();
  configure();
  smtp.received.length = 0;
  smtp.dataReply = () => '250 2.0.0 OK queued';
  smtp.delayMs = 0;
  a = await createTenant('A');
  rep = await addUser(a.org.id, 'SALES', '销售');
  mgr = await addUser(a.org.id, 'MANAGER', '经理');
  ro = await addUser(a.org.id, 'READONLY', '只读');
});

const send = (body: object, token = a.token) => call(messages.POST, { token, body: { subject: '你好', body: '内容', ...body } });
const outbox = () => prisma.emailOutbox.findMany({ orderBy: { createdAt: 'asc' } });

describe('email R1 configuration and crypto', () => {
  it('SMTP 配置与密钥环解析 / SMTP config and keyring parsing', () => {
    expect(smtpConfig({})).toBeNull();
    expect(smtpConfig({ SMTP_HOST: 'smtp.example.com' })).toBeNull();
    expect(smtpConfig({ SMTP_HOST: 'smtp.example.com', SMTP_FROM: 'crm@example.com' })).toEqual({ host: 'smtp.example.com', port: 587, mode: 'starttls', user: null, password: null, from: 'crm@example.com' });
    expect(smtpConfig({ SMTP_HOST: 'smtp.example.com', SMTP_FROM: '永联 <crm@example.com>', SMTP_TLS: 'tls' })?.port).toBe(465);
    // 不加密只允许本机 / plain only for local relays
    expect(smtpConfig({ SMTP_HOST: 'smtp.example.com', SMTP_FROM: 'crm@example.com', SMTP_TLS: 'none' })).toBeNull();
    expect(smtpConfig({ SMTP_HOST: 'localhost', SMTP_FROM: 'crm@example.com', SMTP_TLS: 'none' })?.port).toBe(25);
    for (const bad of [{ SMTP_TLS: 'ssl' }, { SMTP_PORT: '0' }, { SMTP_PORT: 'abc' }, { SMTP_USER: 'u' }, { SMTP_FROM: 'not an address' }, { SMTP_FROM: 'Name <crm@example.com' }, { SMTP_FROM: 'a\r\nBcc: x@y.z' }]) {
      expect(smtpConfig({ SMTP_HOST: 'smtp.example.com', SMTP_FROM: 'crm@example.com', ...bad }), JSON.stringify(bad)).toBeNull();
    }
    expect(smtpConfig({ SMTP_HOST: 'smtp.example.com', SMTP_FROM: 'crm@example.com', SMTP_USER: 'u', SMTP_PASSWORD: 'p' })).toMatchObject({ user: 'u', password: 'p' });
    expect(outboxKeyring({})).toBeNull();
    for (const keys of ['k1', `k1:${randomBytes(16).toString('base64')}`, `k1:${KEY1},k1:${KEY2}`, `bad id:${KEY1}`]) expect(outboxKeyring({ EMAIL_OUTBOX_KEYS: keys, EMAIL_OUTBOX_ACTIVE_KEY_ID: 'k1' }), keys).toBeNull();
    expect(outboxKeyring({ EMAIL_OUTBOX_KEYS: `k1:${KEY1}`, EMAIL_OUTBOX_ACTIVE_KEY_ID: 'k2' })).toBeNull();
    expect(outboxKeyring({ EMAIL_OUTBOX_KEYS: `k1:${KEY1}, k2:${KEY2}`, EMAIL_OUTBOX_ACTIVE_KEY_ID: 'k2' })?.keys.size).toBe(2);
    expect(maskEmail('zhang.wei@example.com')).toBe('z***@example.com');
    expect(renderMerge('您好 {{name}}，{{ company }} {{unknown}}', { name: '张伟', company: '华东' })).toBe('您好 张伟，华东 {{unknown}}');
  });

  it('载荷加密：往返、绑定不符、篡改、缺少密钥 / payload encryption', () => {
    const ring = outboxKeyring({ EMAIL_OUTBOX_KEYS: `k1:${KEY1},k2:${KEY2}`, EMAIL_OUTBOX_ACTIVE_KEY_ID: 'k2' })!;
    const binding = { id: 'i1', eventType: 'crm.email', organizationId: 'o1', idempotencyKey: 'x' };
    const sealed = encryptPayload(ring, binding, { to: 'a@b.c', subject: '秘密' });
    expect(sealed.keyId).toBe('k2');
    expect(sealed.nonce).toHaveLength(12);
    expect(sealed.ciphertext.toString('utf8')).not.toContain('秘密');
    expect(decryptPayload(ring, binding, sealed)).toEqual({ to: 'a@b.c', subject: '秘密' });
    expect(() => decryptPayload(ring, { ...binding, id: 'i2' }, sealed)).toThrow(KeyUnavailableError);
    expect(() => decryptPayload(ring, { ...binding, organizationId: 'o2' }, sealed)).toThrow(KeyUnavailableError);
    const tampered = Buffer.from(sealed.ciphertext);
    tampered[0] = tampered[0]! ^ 1;
    expect(() => decryptPayload(ring, binding, { ...sealed, ciphertext: tampered })).toThrow(KeyUnavailableError);
    const old = outboxKeyring({ EMAIL_OUTBOX_KEYS: `k1:${KEY1}`, EMAIL_OUTBOX_ACTIVE_KEY_ID: 'k1' });
    expect(() => decryptPayload(old, binding, sealed)).toThrow(KeyUnavailableError);
    expect(() => decryptPayload(null, binding, sealed)).toThrow(KeyUnavailableError);
  });

  it('状态 / status', async () => {
    expect((await call(status.GET, { token: rep.token })).json).toEqual({ configured: true, smtp: true, keys: true, from: 'crm@example.test', sentToday: 0, dailyLimit: 200, globalLimit: 50 });
    delete process.env.EMAIL_OUTBOX_KEYS;
    expect((await call(status.GET, { token: rep.token })).json).toMatchObject({ configured: false, smtp: true, keys: false });
    unconfigure();
    expect((await call(status.GET, { token: rep.token })).json).toMatchObject({ configured: false, smtp: false, from: null });
  });
});

describe('email R1 templates', () => {
  it('模板：权限、校验、唯一、启停、审计 / templates', async () => {
    const create = (body: object, token = a.token) => call(templates.POST, { token, body: { name: '首次联系', subject: '{{name}}，您好', body: '我是 {{sender}}。', ...body } });
    for (const u of [rep, ro]) expect((await create({ name: `x${u.user.id.slice(0, 4)}` }, u.token)).status).toBe(403);
    const t1 = await create({}, mgr.token);
    expect(t1.status).toBe(201);
    expect((await create({ name: ' 首次联系 ' })).json.error.details).toEqual({ name: ['taken'] });
    for (const bad of [{ subject: '换\n行' }, { subject: '' }, { body: '   ' }, { body: 'x'.repeat(20001) }, { name: '' }, { extra: 1 }]) expect((await create({ name: '新模板', ...bad })).status, JSON.stringify(bad)).toBe(400);
    const t2 = (await create({ name: '停用的', isActive: false })).json;
    // 销售只看到启用的；经理看到全部 / sales see active ones; managers see all
    expect((await call(templates.GET, { token: rep.token })).json.items.map((x: { name: string }) => x.name)).toEqual(['首次联系']);
    expect((await call(templates.GET, { token: mgr.token })).json.items.map((x: { name: string }) => x.name).sort()).toEqual(['停用的', '首次联系']);
    expect((await call(templates.GET, { token: rep.token })).json.mergeFields).toEqual(['name', 'company', 'account', 'title', 'owner', 'sender']);
    const up = await call(templateItem.PATCH, { token: a.token, params: { id: t2.id }, body: { isActive: true, body: '新正文' }, method: 'PATCH' });
    expect(up.json).toMatchObject({ isActive: true, body: '新正文' });
    expect((await call(templateItem.PATCH, { token: rep.token, params: { id: t2.id }, body: { isActive: false }, method: 'PATCH' })).status).toBe(403);
    expect((await call(templateItem.DELETE, { token: a.token, params: { id: t2.id }, method: 'DELETE' })).status).toBe(204);
    const logs = await prisma.auditLog.findMany({ where: { organizationId: a.org.id, entityType: 'emailtemplate' }, orderBy: { createdAt: 'asc' } });
    expect(logs.map((l) => l.action)).toEqual(['emailtemplate.create', 'emailtemplate.create', 'emailtemplate.update', 'emailtemplate.delete']);
    // 正文变化不进审计内容 / body changes are not copied into the audit
    expect(logs[2]!.changes).toMatchObject({ fields: { isActive: [false, true], body: ['…', '…'] } });
    const b = await createTenant('B');
    expect((await call(templateItem.DELETE, { token: b.token, params: { id: t1.json.id }, method: 'DELETE' })).status).toBe(404);
  });
});

describe('email R1 sending', () => {
  it('拒绝的情况 / refusals', async () => {
    const own = (await call(leads.POST, { token: rep.token, body: { name: '销售的线索', email: 'own@example.com' } })).json;
    const other = (await call(leads.POST, { token: a.token, body: { name: '管理员的线索', email: 'admin@example.com' } })).json;
    const noMail = (await call(leads.POST, { token: a.token, body: { name: '没有邮箱' } })).json;
    unconfigure();
    expect((await send({ entity: 'lead', id: own.id }, rep.token)).json.error.details).toEqual({ email: ['not_configured'] });
    configure();
    expect((await send({ entity: 'lead', id: own.id }, ro.token)).status).toBe(403);
    expect((await send({ entity: 'lead', id: other.id }, rep.token)).status).toBe(404);
    expect((await send({ entity: 'lead', id: noMail.id })).json.error.details).toEqual({ email: ['no_email'] });
    expect((await send({ entity: 'lead', id: own.id, subject: '换\r\n行' })).status).toBe(400);
    expect((await send({ entity: 'deal', id: own.id })).status).toBe(400);
    expect((await send({ entity: 'lead', id: own.id, templateId: '00000000-0000-4000-8000-000000000000' })).json.error.details).toEqual({ templateId: ['not_found'] });
    // 邮箱对销售隐藏 / the email hidden from sales
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'LEAD', role: 'SALES', rules: { email: 'HIDDEN' } }, method: 'PUT' });
    expect((await send({ entity: 'lead', id: own.id }, rep.token)).json.error.details).toEqual({ email: ['field_hidden'] });
    const b = await createTenant('B');
    expect((await send({ entity: 'lead', id: own.id }, b.token)).status).toBe(404);
    expect(await prisma.emailOutbox.count()).toBe(0);
    expect(await prisma.emailMessage.count()).toBe(0);
  });

  it('发送：合并字段、Outbox 无明文、元数据、审计、投递 / send, merge, no plaintext, metadata, audit, delivery', async () => {
    const lead = (await call(leads.POST, { token: a.token, body: { name: '张伟', company: '华东机械', title: '采购经理', email: 'zhang.wei@example.com', ownerId: rep.user.id } })).json;
    // 职位对销售隐藏：合并为空 / title hidden from sales: merged as empty
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'LEAD', role: 'SALES', rules: { title: 'HIDDEN' } }, method: 'PUT' });
    const tpl = (await call(templates.POST, { token: a.token, body: { name: '首次联系', subject: '{{name}}，您好', body: 'x' } })).json;
    const r = await send({ entity: 'lead', id: lead.id, templateId: tpl.id, subject: '{{name}}（{{company}}）您好', body: '{{name}} {{title}}，我是 {{sender}}，负责人 {{owner}}。{{unknown}}' }, rep.token);
    expect(r.status, JSON.stringify(r.json)).toBe(202);
    expect(r.json).toMatchObject({ status: 'PENDING', recipientHint: 'z***@example.com' });
    const [row] = await outbox();
    expect(row).toMatchObject({ eventType: 'crm.email', subjectType: 'lead', subjectId: lead.id, recipientHint: 'z***@example.com', status: 'PENDING', attemptCount: 0, payloadKeyId: 'k1' });
    // Outbox 与元数据中没有收件人、主题、正文的明文 / no plaintext recipient, subject or body anywhere in the rows
    const dump = JSON.stringify(row, (_k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString('latin1') : v)) + JSON.stringify(await prisma.emailMessage.findMany());
    for (const s of ['zhang.wei@example.com', '张伟', '华东机械', '您好']) expect(dump).not.toContain(s);
    expect(await prisma.emailMessage.findFirst()).toMatchObject({ senderId: rep.user.id, leadId: lead.id, contactId: null, recipientHint: 'z***@example.com', templateId: tpl.id, templateName: '首次联系' });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'lead.email_sent' } });
    expect(audit.changes).toMatchObject({ recipient: 'z***@example.com', template: '首次联系' });
    expect(JSON.stringify(audit)).not.toContain('zhang.wei');
    // 投递 / delivery
    const res = await sweepEmails();
    expect(res).toMatchObject({ claimed: 1, sent: 1, retry: 0, failed: 0 });
    expect(smtp.received).toHaveLength(1);
    const mail = smtp.received[0]!;
    expect(mail.from).toBe('crm@example.test');
    expect(mail.to).toEqual(['zhang.wei@example.com']);
    expect(mail.data).toContain(`Message-ID: <${row!.id}@yonlink-crm>`);
    expect(mail.data).toMatch(/Reply-To: .*@yonlink\.test/);
    // 按邮件头声明的传输编码解码正文 / decode the body per its declared transfer encoding
    const [head = '', ...rest] = mail.data.split('\r\n\r\n');
    const raw = rest.join('\r\n\r\n');
    const decoded = /Content-Transfer-Encoding: base64/i.test(head)
      ? Buffer.from(raw.replace(/\r\n/g, ''), 'base64').toString('utf8')
      : Buffer.from(raw.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8');
    expect(decoded).toContain(`张伟 ，我是 ${rep.user.name}，负责人 ${rep.user.name}。{{unknown}}`);
    expect(mail.data).toMatch(/^Subject: =\?UTF-8\?/m);
    const done = (await outbox())[0]!;
    expect(done).toMatchObject({ status: 'SENT', attemptCount: 1, payloadCiphertext: null, payloadNonce: null, payloadKeyId: null, lockedBy: null });
    expect(done.sentAt).not.toBeNull();
    expect(done.payloadPurgedAt).not.toBeNull();
    const list = (await call(messages.GET, { token: rep.token, query: { entity: 'lead', id: lead.id } })).json.items;
    expect(list).toEqual([expect.objectContaining({ status: 'SENT', attempts: 1, templateName: '首次联系', recipientHint: 'z***@example.com', sender: { id: rep.user.id, name: rep.user.name } })]);
    expect((await call(messages.GET, { token: ro.token, query: { entity: 'lead', id: lead.id } })).json.items).toHaveLength(1);
    expect((await call(status.GET, { token: rep.token })).json.sentToday).toBe(1);
    // 再次运行不重复发送 / a second run sends nothing
    expect(await sweepEmails()).toMatchObject({ claimed: 0 });
  });

  it('联系人、每日上限 / contacts and the daily cap', async () => {
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '华东机械', ownerId: rep.user.id } })).json;
    const c = (await call(accountContacts.POST, { token: a.token, params: { id: acc.id }, body: { name: '李娜', email: 'li.na@example.com' } })).json;
    expect((await send({ entity: 'contact', id: c.id, subject: '{{name}} @ {{account}}' }, rep.token)).status).toBe(202);
    await sweepEmails();
    expect(smtp.received[0]!.to).toEqual(['li.na@example.com']);
    expect(await prisma.emailMessage.findFirst()).toMatchObject({ contactId: c.id, leadId: null });
    // 今天已发 200 封时拒绝（临时放宽全系统上限，只测每人上限）/ refused at 200 today (system-wide cap raised to test the per-user cap alone)
    process.env.EMAIL_GLOBAL_DAILY_LIMIT = '1000';
    await prisma.$executeRaw`
      WITH o AS (INSERT INTO email_outbox (id, organization_id, event_type, idempotency_key, recipient_hint, status, deliver_before, updated_at, sent_at, payload_purged_at)
        SELECT gen_random_uuid(), ${a.org.id}::uuid, 'crm.email', 'fill:' || g, 'x***@y', 'SENT', now(), now(), now(), now() FROM generate_series(1, 199) g RETURNING id)
      INSERT INTO email_messages (id, organization_id, outbox_id, sender_id, contact_id, recipient_hint) SELECT gen_random_uuid(), ${a.org.id}::uuid, o.id, ${rep.user.id}::uuid, ${c.id}::uuid, 'x***@y' FROM o`;
    const capped = await send({ entity: 'contact', id: c.id }, rep.token);
    expect(capped.status).toBe(429);
    expect(capped.json.error.details).toEqual({ email: ['daily_limit'] });
    expect((await send({ entity: 'contact', id: c.id }, mgr.token)).status).toBe(202);
    delete process.env.EMAIL_GLOBAL_DAILY_LIMIT;
  });

  it('全系统每日上限（默认 50）/ system-wide daily cap (default 50)', async () => {
    const { globalDailyLimit } = await import('@/server/modules/emails');
    expect([globalDailyLimit({}), globalDailyLimit({ EMAIL_GLOBAL_DAILY_LIMIT: '20' }), globalDailyLimit({ EMAIL_GLOBAL_DAILY_LIMIT: '0' }), globalDailyLimit({ EMAIL_GLOBAL_DAILY_LIMIT: 'x' })]).toEqual([50, 20, 50, 50]);
    process.env.EMAIL_GLOBAL_DAILY_LIMIT = '3';
    try {
      const lead = (await call(leads.POST, { token: rep.token, body: { name: '王五', email: 'w@example.com' } })).json;
      // 其他组织的发信也计入（额度按发信账号计）/ other organizations count too (the quota is per sending account)
      const b = await createTenant('B');
      const bLead = (await call(leads.POST, { token: b.token, body: { name: '赵六', email: 'z@example.com' } })).json;
      expect((await send({ entity: 'lead', id: lead.id }, rep.token)).status).toBe(202);
      expect((await send({ entity: 'lead', id: bLead.id }, b.token)).status).toBe(202);
      expect((await send({ entity: 'lead', id: lead.id }, mgr.token)).status).toBe(202);
      // 第 4 封（排队中也计入）被拒 / the 4th (queued ones count) is refused
      const capped = await send({ entity: 'lead', id: lead.id }, a.token);
      expect([capped.status, capped.json.error.details]).toEqual([429, { email: ['global_daily_limit'] }]);
      expect(await prisma.emailOutbox.count()).toBe(3);
      // 失败与取消的不计入 / failed and cancelled ones do not count
      await prisma.emailOutbox.updateMany({ where: { organizationId: b.org.id }, data: { status: 'FAILED', failedAt: new Date(), lastErrorCode: 'auth', payloadCiphertext: null, payloadNonce: null, payloadKeyId: null, payloadPurgedAt: new Date() } });
      expect((await send({ entity: 'lead', id: lead.id }, a.token)).status).toBe(202);
      // 投递：只发到上限，其余推迟 30 分钟且不计次数 / delivery: up to the cap, the rest deferred 30 minutes without counting
      process.env.EMAIL_GLOBAL_DAILY_LIMIT = '2';
      const r = await sweepEmails();
      expect([r.sent, r.deferred]).toEqual([2, 1]);
      const waiting = await prisma.emailOutbox.findFirstOrThrow({ where: { status: 'RETRY_WAIT' } });
      expect([waiting.lastErrorCode, waiting.attemptCount]).toEqual(['global_daily_limit', 0]);
      expect(waiting.nextAttemptAt.getTime() - Date.now()).toBeGreaterThan(29 * 60_000);
      expect(smtp.received).toHaveLength(2);
    } finally {
      delete process.env.EMAIL_GLOBAL_DAILY_LIMIT;
    }
  });
});

describe('email R1 delivery', () => {
  it('4xx 重试、5xx 失败、截止时间 / 4xx retry, 5xx failure, deadline', async () => {
    const lead = (await call(leads.POST, { token: a.token, body: { name: '线索', email: 'l@example.com' } })).json;
    await send({ entity: 'lead', id: lead.id });
    smtp.dataReply = () => '451 4.3.0 Try again later';
    expect(await sweepEmails()).toMatchObject({ claimed: 1, retry: 1 });
    let row = (await outbox())[0]!;
    expect(row).toMatchObject({ status: 'RETRY_WAIT', attemptCount: 1, lastErrorCode: 'smtp_4xx', lockedBy: null });
    expect(row.payloadCiphertext).not.toBeNull();
    expect(row.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 50_000);
    // 未到下次时间不领取 / not claimed before the next attempt time
    expect(await sweepEmails()).toMatchObject({ claimed: 0 });
    await prisma.emailOutbox.updateMany({ data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    smtp.dataReply = () => '250 OK';
    expect(await sweepEmails()).toMatchObject({ sent: 1 });
    expect((await outbox())[0]).toMatchObject({ status: 'SENT', attemptCount: 2 });
    // 5xx：永久失败并清理 / 5xx: permanent failure, purged
    await send({ entity: 'lead', id: lead.id });
    smtp.dataReply = () => '550 5.1.1 Mailbox unavailable';
    expect(await sweepEmails()).toMatchObject({ failed: 1 });
    row = (await outbox())[1]!;
    expect(row).toMatchObject({ status: 'FAILED', lastErrorCode: 'smtp_5xx', payloadCiphertext: null });
    expect(row.failedAt).not.toBeNull();
    // 截止时间已过：不发送，直接失败 / past the deadline: failed without sending
    await send({ entity: 'lead', id: lead.id });
    await prisma.emailOutbox.updateMany({ where: { status: 'PENDING' }, data: { deliverBefore: new Date(Date.now() - 1000) } });
    smtp.received.length = 0;
    expect(await sweepEmails()).toMatchObject({ failed: 1 });
    expect(smtp.received).toHaveLength(0);
    expect((await outbox())[2]).toMatchObject({ status: 'FAILED', lastErrorCode: 'deadline_exceeded', payloadCiphertext: null });
    // 达到最大次数：失败 / max attempts reached: failed
    await send({ entity: 'lead', id: lead.id });
    await prisma.emailOutbox.updateMany({ where: { status: 'PENDING' }, data: { maxAttempts: 1 } });
    smtp.dataReply = () => '451 busy';
    expect(await sweepEmails()).toMatchObject({ failed: 1 });
    expect((await outbox())[3]).toMatchObject({ status: 'FAILED', lastErrorCode: 'smtp_4xx' });
    // 列表显示失败与错误码 / the list shows the failure and code
    const items = (await call(messages.GET, { token: a.token, query: { entity: 'lead', id: lead.id } })).json.items;
    expect(items.map((x: { status: string }) => x.status).sort()).toEqual(['FAILED', 'FAILED', 'FAILED', 'SENT']);
  });

  it('密钥不可用暂停不计次、租约过期重新领取、并发不重复、未配置不领取 / key unavailable, lease expiry, concurrency, unconfigured', async () => {
    const lead = (await call(leads.POST, { token: a.token, body: { name: '线索', email: 'l@example.com' } })).json;
    await send({ entity: 'lead', id: lead.id });
    // 轮换后旧密钥被移除：暂停，不计次 / old key removed after rotation: paused without counting
    process.env.EMAIL_OUTBOX_KEYS = `k2:${KEY2}`;
    process.env.EMAIL_OUTBOX_ACTIVE_KEY_ID = 'k2';
    expect(await sweepEmails()).toMatchObject({ claimed: 1, deferred: 1 });
    expect((await outbox())[0]).toMatchObject({ status: 'RETRY_WAIT', attemptCount: 0, lastErrorCode: 'key_unavailable' });
    expect((await outbox())[0]!.payloadCiphertext).not.toBeNull();
    // 恢复旧密钥后发送 / sent once the old key is back
    process.env.EMAIL_OUTBOX_KEYS = `k1:${KEY1},k2:${KEY2}`;
    await prisma.emailOutbox.updateMany({ data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    expect(await sweepEmails()).toMatchObject({ sent: 1 });
    expect((await outbox())[0]).toMatchObject({ status: 'SENT', attemptCount: 1 });
    // 新邮件使用新的活动密钥 / new mail uses the new active key
    await send({ entity: 'lead', id: lead.id });
    expect((await outbox())[1]!.payloadKeyId).toBe('k2');
    // 租约过期（执行者中断）：重新领取并发送 / an expired lease (a crashed worker) is reclaimed
    await prisma.$executeRaw`UPDATE email_outbox SET status = 'PROCESSING', attempt_count = 1, locked_by = 'crashed', locked_at = now() - interval '10 minutes', lease_expires_at = now() - interval '5 minutes' WHERE status = 'PENDING'`;
    expect(await sweepEmails({ worker: 'w2' })).toMatchObject({ claimed: 1, sent: 1 });
    expect((await outbox())[1]).toMatchObject({ status: 'SENT', attemptCount: 2, lockedBy: null });
    // 并发运行不重复发送 / concurrent runs never send twice
    smtp.received.length = 0;
    for (let i = 0; i < 4; i++) await send({ entity: 'lead', id: lead.id });
    smtp.delayMs = 20;
    const runs = await Promise.all([sweepEmails({ batch: 2 }), sweepEmails({ batch: 2 }), sweepEmails({ batch: 2 })]);
    expect(runs.reduce((n, r) => n + r.sent, 0)).toBe(4);
    expect(smtp.received).toHaveLength(4);
    // 未配置 SMTP：不领取 / unconfigured SMTP: nothing claimed
    await send({ entity: 'lead', id: lead.id });
    delete process.env.SMTP_HOST;
    expect(await sweepEmails()).toEqual({ claimed: 0, sent: 0, retry: 0, failed: 0, deferred: 0, configured: false });
    expect(await prisma.emailOutbox.count({ where: { status: 'PENDING' } })).toBe(1);
    // 数据库约束：终态必须已清理密文 / database check: terminal states must be purged
    await expect(prisma.$executeRaw`UPDATE email_outbox SET status = 'SENT', sent_at = now() WHERE status = 'PENDING'`).rejects.toThrow();
  });
});
