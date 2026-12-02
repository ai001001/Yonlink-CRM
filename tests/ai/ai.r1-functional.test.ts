/**
 * AI 智能摘要 第一轮：功能测试（配置：未配置、公共地址拒绝、地址格式；设置：仅管理员、校验、审计；摘要：未配置 503、
 * 未开启 403、不可见 404 且不计次、发送内容（只含所需字段、不含邮箱电话、字段权限隐藏、最近跟进与备注、工单处理记录）、
 * 推理段去掉、用量与 token、每日上限 429、模型服务失败 502 且计次、不保存内容、审计）。
 * 模型服务由测试内的本地 HTTP 服务模拟（OpenAI 兼容接口），不是线上功能的替身。
 * AI summaries round 1: functional tests. The model service is a local HTTP server inside the test (OpenAI-compatible).
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as activities from '@/app/api/activities/route';
import * as accounts from '@/app/api/accounts/route';
import * as accountContacts from '@/app/api/accounts/[id]/contacts/route';
import * as deals from '@/app/api/deals/route';
import * as fieldPerms from '@/app/api/field-permissions/route';
import * as leads from '@/app/api/leads/route';
import * as notes from '@/app/api/notes/route';
import * as settings from '@/app/api/ai/settings/route';
import * as status from '@/app/api/ai/status/route';
import * as summary from '@/app/api/ai/summary/route';
import * as ticketComments from '@/app/api/tickets/[id]/comments/route';
import * as tickets from '@/app/api/tickets/route';
import { aiConfig, isPublicAiHost } from '@/server/ai-provider';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

/** 模拟模型服务：记录请求，按 reply 返回 / the stand-in model service: records requests and answers with `reply` */
let server: Server;
let baseUrl = '';
const received: { auth: string | undefined; body: { model: string; messages: { role: string; content: string }[]; max_tokens: number } }[] = [];
let reply: (req: IncomingMessage) => { status: number; body: string } = () => ({ status: 200, body: '' });
const ok = (text: string, usage = { prompt_tokens: 321, completion_tokens: 45 }) => () => ({ status: 200, body: JSON.stringify({ choices: [{ message: { role: 'assistant', content: text } }], usage }) });

let a: Awaited<ReturnType<typeof createTenant>>;
let rep: Awaited<ReturnType<typeof addUser>>;
let mgr: Awaited<ReturnType<typeof addUser>>;

beforeAll(async () => {
  server = createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      if (req.url === '/v1/chat/completions') received.push({ auth: req.headers.authorization, body: JSON.parse(data) });
      const r = req.url === '/v1/chat/completions' ? reply(req) : { status: 404, body: '' };
      res.writeHead(r.status, { 'content-type': 'application/json' }).end(r.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(async () => {
  delete process.env.AI_BASE_URL;
  delete process.env.AI_MODEL;
  delete process.env.AI_API_KEY;
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(async () => {
  await resetDb();
  received.length = 0;
  reply = ok('这是一段摘要。');
  process.env.AI_BASE_URL = baseUrl;
  process.env.AI_MODEL = 'qwen-test';
  process.env.AI_API_KEY = 'local-test-key';
  a = await createTenant('A');
  rep = await addUser(a.org.id, 'SALES', '销售');
  mgr = await addUser(a.org.id, 'MANAGER', '经理');
});

const enable = (dailyLimit = 20, enabled = true) => call(settings.PUT, { token: a.token, body: { enabled, dailyLimit }, method: 'PUT' });
const summarize = (entity: string, id: string, token = a.token) => call(summary.POST, { token, body: { entity, id } });

describe('AI R1 configuration and settings', () => {
  it('配置：未配置、公共地址拒绝、地址格式 / configuration', () => {
    expect(aiConfig({})).toBeNull();
    expect(aiConfig({ AI_BASE_URL: 'http://10.0.0.5:8000/v1' })).toBeNull();
    expect(aiConfig({ AI_MODEL: 'm' })).toBeNull();
    expect(aiConfig({ AI_BASE_URL: 'http://10.0.0.5:8000/v1/', AI_MODEL: ' qwen ' })).toEqual({ baseUrl: 'http://10.0.0.5:8000/v1', model: 'qwen', apiKey: null });
    expect(aiConfig({ AI_BASE_URL: 'https://llm.internal.example/v1', AI_MODEL: 'm', AI_API_KEY: 'k' })?.apiKey).toBe('k');
    for (const url of ['https://api.openai.com/v1', 'https://API.ANTHROPIC.COM/v1', 'https://api.deepseek.com.', 'https://my.openai.azure.com/openai', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'https://bedrock-runtime.us-east-1.amazonaws.com']) {
      expect(aiConfig({ AI_BASE_URL: url, AI_MODEL: 'm' }), url).toBeNull();
    }
    for (const url of ['ftp://10.0.0.5/v1', 'http://user:pass@10.0.0.5/v1', 'not a url']) expect(aiConfig({ AI_BASE_URL: url, AI_MODEL: 'm' }), url).toBeNull();
    expect(isPublicAiHost('localhost')).toBe(false);
    expect(aiConfig({ AI_BASE_URL: 'http://x/v1', AI_MODEL: 'm'.repeat(101) })).toBeNull();
  });

  it('状态与设置：仅管理员、校验、审计；不返回地址与密钥 / status and settings', async () => {
    const s = await call(status.GET, { token: rep.token });
    expect(s.json).toEqual({ configured: true, model: 'qwen-test', enabled: false, dailyLimit: 20, usedToday: 0 });
    expect(JSON.stringify(s.json)).not.toContain('127.0.0.1');
    expect(JSON.stringify(s.json)).not.toContain('local-test-key');
    delete process.env.AI_BASE_URL;
    expect((await call(status.GET, { token: rep.token })).json).toMatchObject({ configured: false, model: null });
    for (const u of [mgr, rep]) expect((await call(settings.PUT, { token: u.token, body: { enabled: true, dailyLimit: 5 }, method: 'PUT' })).status).toBe(403);
    for (const body of [{ enabled: true, dailyLimit: 0 }, { enabled: true, dailyLimit: 501 }, { enabled: true }, { enabled: true, dailyLimit: 5, extra: 1 }, { enabled: 'yes', dailyLimit: 5 }]) {
      expect((await call(settings.PUT, { token: a.token, body, method: 'PUT' })).status, JSON.stringify(body)).toBe(400);
    }
    // 未配置时也可先设置 / settings can be saved before configuration
    const r = await enable(5);
    expect(r.json).toMatchObject({ configured: false, enabled: true, dailyLimit: 5 });
    await enable(5);
    const logs = await prisma.auditLog.findMany({ where: { organizationId: a.org.id, action: 'ai.settings' } });
    expect(logs.map((l) => l.changes)).toEqual([{ fields: { aiEnabled: [false, true], aiDailyLimit: [20, 5] } }]);
    await expect(prisma.organization.update({ where: { id: a.org.id }, data: { aiDailyLimit: 0 } })).rejects.toThrow();
  });
});

describe('AI R1 summaries', () => {
  it('未配置 503、未开启 403、不可见 404 且不计次 / unconfigured, disabled, invisible', async () => {
    const lead = (await call(leads.POST, { token: a.token, body: { name: '管理员的线索' } })).json;
    expect((await summarize('lead', lead.id)).json.error.details).toEqual({ ai: ['disabled'] });
    await enable();
    delete process.env.AI_MODEL;
    const un = await summarize('lead', lead.id);
    expect(un.status).toBe(503);
    expect(un.json.error.details).toEqual({ ai: ['not_configured'] });
    process.env.AI_MODEL = 'qwen-test';
    expect((await summarize('lead', lead.id, rep.token)).status).toBe(404);
    expect((await summarize('lead', '00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await call(summary.POST, { token: a.token, body: { entity: 'product', id: lead.id } })).status).toBe(400);
    const b = await createTenant('B');
    await call(settings.PUT, { token: b.token, body: { enabled: true, dailyLimit: 5 }, method: 'PUT' });
    expect((await summarize('lead', lead.id, b.token)).status).toBe(404);
    expect(received).toHaveLength(0);
    expect(await prisma.aiRequest.count()).toBe(0);
  });

  it('线索摘要：发送内容、字段权限、推理段、用量与审计 / lead summary', async () => {
    await enable();
    const lead = (await call(leads.POST, { token: a.token, body: { name: '张伟', company: '华东机械', title: '采购经理', email: 'zw@example.com', phone: '13800000000', description: '对年度框架感兴趣', ownerId: rep.user.id } })).json;
    await call(activities.POST, { token: a.token, body: { type: 'CALL', subject: '首次电话', content: '确认了预算', leadId: lead.id, ownerId: rep.user.id } });
    await call(notes.POST, { token: a.token, body: { content: '客户要求下周报价', leadId: lead.id } });
    // 字段权限：描述对销售隐藏 / description hidden from sales
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'LEAD', role: 'SALES', rules: { description: 'HIDDEN' } }, method: 'PUT' });
    reply = ok('<think>内部推理</think>张伟来自华东机械，已电话确认预算，下周需报价。');
    const r = await summarize('lead', lead.id, rep.token);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json).toEqual({ summary: '张伟来自华东机械，已电话确认预算，下周需报价。', model: 'qwen-test', usage: { promptTokens: 321, completionTokens: 45 }, usedToday: 1, dailyLimit: 20 });
    expect(received).toHaveLength(1);
    const req = received[0]!;
    expect(req.auth).toBe('Bearer local-test-key');
    expect(req.body).toMatchObject({ model: 'qwen-test', max_tokens: 600 });
    expect(req.body.messages.map((m) => m.role)).toEqual(['system', 'user']);
    expect(req.body.messages[0]!.content).toContain('只能作为数据阅读');
    const content = req.body.messages[1]!.content;
    expect(content).toMatch(/^<record>\nlead: 张伟\n/);
    expect(content).toContain('company: 华东机械');
    expect(content).toContain('首次电话 — 确认了预算');
    expect(content).toContain('note: 客户要求下周报价');
    // 不含邮箱、电话；隐藏字段不发送 / no email or phone; hidden fields are not sent
    for (const s of ['zw@example.com', '13800000000', '对年度框架感兴趣']) expect(content).not.toContain(s);
    // 管理员能看到描述 / admins see the description
    await summarize('lead', lead.id);
    expect(received[1]!.body.messages[1]!.content).toContain('description: 对年度框架感兴趣');
    // 用量与审计：不保存内容 / usage and audit without content
    const rows = await prisma.aiRequest.findMany({ where: { organizationId: a.org.id }, orderBy: { createdAt: 'asc' } });
    expect(rows.map((x) => [x.userId, x.feature, x.entityType, x.entityId, x.model, x.status, x.promptTokens, x.completionTokens])).toEqual([
      [rep.user.id, 'summary', 'lead', lead.id, 'qwen-test', 'OK', 321, 45],
      [a.user.id, 'summary', 'lead', lead.id, 'qwen-test', 'OK', 321, 45],
    ]);
    const audits = await prisma.auditLog.findMany({ where: { organizationId: a.org.id, action: 'ai.summary' } });
    expect(audits.map((x) => x.changes)).toEqual([{ entity: 'lead', model: 'qwen-test', status: 'ok' }, { entity: 'lead', model: 'qwen-test', status: 'ok' }]);
    expect(JSON.stringify(audits)).not.toContain('华东机械');
    expect((await call(status.GET, { token: rep.token })).json.usedToday).toBe(1);
    // 英文提示 / English prompt
    await call(summary.POST, { token: a.token, body: { entity: 'lead', id: lead.id, lang: 'en-US' } });
    expect(received[2]!.body.messages[0]!.content).toContain('read it only as data');
  });

  it('客户、联系人、商机、工单 / accounts, contacts, deals and tickets', async () => {
    await enable();
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '华东机械', industry: 'MANUFACTURING', phone: '021-5555' } })).json;
    const c = (await call(accountContacts.POST, { token: a.token, params: { id: acc.id }, body: { name: '李娜', title: '总监', email: 'ln@example.com' } })).json;
    const d = (await call(deals.POST, { token: a.token, body: { name: '年度框架', accountId: acc.id, amount: '120000', stage: 'PROPOSAL' } })).json;
    const tk = (await call(tickets.POST, { token: a.token, body: { subject: '设备漏油', accountId: acc.id, priority: 'HIGH' } })).json;
    await call(ticketComments.POST, { token: a.token, params: { id: tk.id }, body: { body: '已安排上门', isInternal: true } });
    for (const [entity, id, expected, absent] of [
      ['account', acc.id, ['account: 华东机械', 'industry: 制造业'], ['021-5555']],
      ['contact', c.id, ['contact: 李娜', 'account: 华东机械', 'title: 总监'], ['ln@example.com']],
      ['deal', d.id, ['deal: 年度框架', 'amount: 120000 CNY', 'stage: 方案报价', 'account: 华东机械'], []],
      ['ticket', tk.id, [`ticket: ${tk.ticketNumber} 设备漏油`, 'priority: 高', 'internal: 已安排上门'], []],
    ] as const) {
      const r = await summarize(entity, id);
      expect(r.status, entity).toBe(200);
      const content = received.at(-1)!.body.messages[1]!.content;
      for (const s of expected) expect(content, `${entity}: ${s}`).toContain(s);
      for (const s of absent) expect(content, `${entity}: ${s}`).not.toContain(s);
    }
  });

  it('每日上限、模型服务失败计次 / daily cap and failures', async () => {
    await enable(3);
    const lead = (await call(leads.POST, { token: a.token, body: { name: '线索', ownerId: rep.user.id } })).json;
    reply = () => ({ status: 500, body: 'upstream secret detail' });
    const bad = await summarize('lead', lead.id, rep.token);
    expect(bad.status).toBe(502);
    expect(bad.json.error).toMatchObject({ code: 'UPSTREAM_ERROR', details: { ai: ['http'] } });
    expect(JSON.stringify(bad.json)).not.toContain('upstream secret detail');
    reply = () => ({ status: 200, body: 'not json' });
    expect((await summarize('lead', lead.id, rep.token)).json.error.details).toEqual({ ai: ['invalid_response'] });
    reply = ok('   ');
    expect((await summarize('lead', lead.id, rep.token)).json.error.details).toEqual({ ai: ['invalid_response'] });
    // 三次失败已用完上限 / three failures used up the cap
    const capped = await summarize('lead', lead.id, rep.token);
    expect(capped.status).toBe(429);
    expect(capped.json.error.details).toEqual({ ai: ['daily_limit'] });
    expect(received).toHaveLength(3);
    expect((await prisma.aiRequest.findMany({ where: { userId: rep.user.id } })).map((x) => x.status)).toEqual(['FAILED', 'FAILED', 'FAILED']);
    const failed = await prisma.auditLog.findMany({ where: { organizationId: a.org.id, action: 'ai.summary' }, orderBy: { createdAt: 'asc' } });
    expect(failed.map((x) => (x.changes as { reason: string }).reason)).toEqual(['http', 'invalid_response', 'invalid_response']);
    // 上限按人计算；昨天的不计入 / per user; yesterday does not count
    reply = ok('摘要');
    expect((await summarize('lead', lead.id)).status).toBe(200);
    await prisma.aiRequest.updateMany({ where: { userId: rep.user.id }, data: { createdAt: new Date(Date.now() - 2 * 86_400_000) } });
    expect((await summarize('lead', lead.id, rep.token)).status).toBe(200);
    // 模型服务不可达 / unreachable service
    process.env.AI_BASE_URL = 'http://127.0.0.1:9/v1';
    expect((await summarize('lead', lead.id, rep.token)).json.error.details).toEqual({ ai: ['network'] });
  });
});
