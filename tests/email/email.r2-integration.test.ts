/**
 * 邮件框架 第二轮：集成测试（自定义角色授予模板维护权限；记录可见范围：经理看团队记录的邮件、销售看不到他人的；
 * 删除模板保留名称；审计日志可查发送与模板；记录时间线出现“发送邮件”；租户隔离：邮件列表、模板与投递互不影响）。
 * SMTP 服务由测试内的本地模拟服务提供。
 * Email framework round 2: integration tests (SMTP is a local mock inside the tests).
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as auditLogs from '@/app/api/audit-logs/route';
import * as leads from '@/app/api/leads/route';
import * as messages from '@/app/api/email/messages/route';
import * as templateItem from '@/app/api/email/templates/[id]/route';
import * as templates from '@/app/api/email/templates/route';
import * as roles from '@/app/api/roles/route';
import * as userItem from '@/app/api/admin/users/[id]/route';
import * as timeline from '@/app/api/timeline/route';
import { prisma } from '@/server/db';
import { sweepEmails } from '@/server/modules/emails';
import { addUser, call, createTenant, resetDb } from '../helpers';
import { startSmtpMock, type SmtpMock } from './smtp-mock';

let smtp: SmtpMock;
let a: Awaited<ReturnType<typeof createTenant>>;
let rep: Awaited<ReturnType<typeof addUser>>;
let mgr: Awaited<ReturnType<typeof addUser>>;

beforeAll(async () => {
  smtp = await startSmtpMock();
});
afterAll(async () => {
  for (const k of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_TLS', 'SMTP_FROM', 'EMAIL_OUTBOX_KEYS', 'EMAIL_OUTBOX_ACTIVE_KEY_ID']) delete process.env[k];
  await smtp.close();
});
beforeEach(async () => {
  await resetDb();
  Object.assign(process.env, { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.port), SMTP_TLS: 'none', SMTP_FROM: 'crm@example.test', EMAIL_OUTBOX_KEYS: `k1:${randomBytes(32).toString('base64')}`, EMAIL_OUTBOX_ACTIVE_KEY_ID: 'k1' });
  smtp.received.length = 0;
  a = await createTenant('A');
  rep = await addUser(a.org.id, 'SALES', '销售');
  mgr = await addUser(a.org.id, 'MANAGER', '经理');
});

const send = (entity: string, id: string, token = a.token, extra: object = {}) => call(messages.POST, { token, body: { entity, id, subject: '主题', body: '正文', ...extra } });

describe('email R2', () => {
  it('自定义角色授予模板维护；删除模板保留名称 / custom roles; deleting a template keeps its name', async () => {
    const role = await call(roles.POST, { token: a.token, body: { name: '市场专员', baseRole: 'SALES', permissions: ['record.create', 'record.update.own', 'emailtemplate.manage'] } });
    expect(role.status, JSON.stringify(role.json)).toBe(201);
    expect((await call(userItem.PATCH, { token: a.token, params: { id: rep.user.id }, body: { customRoleId: role.json.id }, method: 'PATCH' })).status).toBe(200);
    const tpl = await call(templates.POST, { token: rep.token, body: { name: '活动邀请', subject: '邀请', body: '欢迎 {{name}}' } });
    expect(tpl.status).toBe(201);
    const lead = (await call(leads.POST, { token: rep.token, body: { name: '线索', email: 'l@example.com' } })).json;
    expect((await send('lead', lead.id, rep.token, { templateId: tpl.json.id })).status).toBe(202);
    expect((await call(templateItem.DELETE, { token: rep.token, params: { id: tpl.json.id }, method: 'DELETE' })).status).toBe(204);
    const m = await prisma.emailMessage.findFirstOrThrow();
    expect(m).toMatchObject({ templateId: null, templateName: '活动邀请' });
    // 去掉权限后不能再维护 / without the permission maintenance is refused
    await call(userItem.PATCH, { token: a.token, params: { id: rep.user.id }, body: { customRoleId: null }, method: 'PATCH' });
    expect((await call(templates.POST, { token: rep.token, body: { name: '再建', subject: 's', body: 'b' } })).status).toBe(403);
  });

  it('可见范围、审计、时间线、租户隔离 / visibility, audit, timeline, isolation', async () => {
    const own = (await call(leads.POST, { token: rep.token, body: { name: '销售的线索', email: 'own@example.com' } })).json;
    const adminLead = (await call(leads.POST, { token: a.token, body: { name: '管理员的线索', email: 'adm@example.com' } })).json;
    await send('lead', own.id, rep.token);
    await send('lead', adminLead.id);
    // 销售看不到他人记录的邮件；经理看到 / sales cannot see others' record emails; managers can
    expect((await call(messages.GET, { token: rep.token, query: { entity: 'lead', id: adminLead.id } })).status).toBe(404);
    expect((await call(messages.GET, { token: mgr.token, query: { entity: 'lead', id: own.id } })).json.items).toHaveLength(1);
    expect((await call(messages.GET, { token: a.token, query: { entity: 'lead', id: 'bad' } })).status).toBe(400);
    // 审计日志与时间线 / audit log and timeline
    const logs = (await call(auditLogs.GET, { token: a.token, query: { action: 'lead.email_sent' } })).json.items;
    expect(logs).toHaveLength(2);
    const tl = (await call(timeline.GET, { token: rep.token, query: { entity: 'lead', id: own.id } })).json.items as { kind: string; entry?: { action: string; changes: { recipient: string } } }[];
    expect(tl.find((x) => x.entry?.action === 'lead.email_sent')!.entry!.changes.recipient).toBe('o***@example.com');
    // 其他组织：记录 404，模板互不可见，投递各自进行 / other organizations: 404, separate templates, independent delivery
    const b = await createTenant('B');
    expect((await call(messages.GET, { token: b.token, query: { entity: 'lead', id: own.id } })).status).toBe(404);
    await call(templates.POST, { token: a.token, body: { name: 'A 模板', subject: 's', body: 'b' } });
    expect((await call(templates.GET, { token: b.token })).json.items).toEqual([]);
    const bLead = (await call(leads.POST, { token: b.token, body: { name: 'B 线索', email: 'b@example.com' } })).json;
    await send('lead', bLead.id, b.token);
    expect(await sweepEmails()).toMatchObject({ claimed: 3, sent: 3 });
    expect(smtp.received.map((x) => x.to[0]).sort()).toEqual(['adm@example.com', 'b@example.com', 'own@example.com']);
    expect((await call(messages.GET, { token: b.token, query: { entity: 'lead', id: bLead.id } })).json.items.map((x: { status: string }) => x.status)).toEqual(['SENT']);
  });
});
