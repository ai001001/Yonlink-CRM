/**
 * AI 智能摘要 第二轮：集成测试（同一用户并发请求不超过每日上限；区域只读范围的记录可摘要；审计日志可按 ai 查询且
 * 设置变更显示字段；组织关闭后立即不可用；其他组织的用量与上限互不影响；未配置时状态如实显示）。
 * 模型服务由测试内的本地 HTTP 服务模拟（OpenAI 兼容接口）。
 * AI summaries round 2: integration tests (the model service is a local HTTP server inside the test).
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as auditLogs from '@/app/api/audit-logs/route';
import * as deals from '@/app/api/deals/route';
import * as leads from '@/app/api/leads/route';
import * as settings from '@/app/api/ai/settings/route';
import * as status from '@/app/api/ai/status/route';
import * as summary from '@/app/api/ai/summary/route';
import * as territories from '@/app/api/territories/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let server: Server;
let baseUrl = '';
let calls = 0;

let a: Awaited<ReturnType<typeof createTenant>>;
let rep: Awaited<ReturnType<typeof addUser>>;

beforeAll(async () => {
  server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      calls += 1;
      // 稍作延迟，让并发请求重叠 / a short delay so concurrent requests overlap
      setTimeout(() => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: '摘要' } }] })), 50);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(async () => {
  delete process.env.AI_BASE_URL;
  delete process.env.AI_MODEL;
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(async () => {
  await resetDb();
  calls = 0;
  process.env.AI_BASE_URL = baseUrl;
  process.env.AI_MODEL = 'llama-test';
  a = await createTenant('A');
  rep = await addUser(a.org.id, 'SALES', '销售');
});

const enable = (token: string, enabled: boolean, dailyLimit: number) => call(settings.PUT, { token, body: { enabled, dailyLimit }, method: 'PUT' });

describe('AI R2', () => {
  it('并发请求不超过上限；token 数缺失时为空 / concurrency respects the cap; missing token counts are null', async () => {
    await enable(a.token, true, 2);
    const lead = (await call(leads.POST, { token: a.token, body: { name: '线索', ownerId: rep.user.id } })).json;
    const results = await Promise.all(Array.from({ length: 5 }, () => call(summary.POST, { token: rep.token, body: { entity: 'lead', id: lead.id } })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 429, 429, 429]);
    expect(calls).toBe(2);
    expect(await prisma.aiRequest.count({ where: { userId: rep.user.id } })).toBe(2);
    expect((await prisma.aiRequest.findFirstOrThrow({ where: { userId: rep.user.id } })).promptTokens).toBeNull();
  });

  it('区域只读范围、关闭后立即不可用、组织隔离、审计查询 / territory scope, switching off, isolation, audit', async () => {
    await enable(a.token, true, 10);
    const owner = await addUser(a.org.id, 'SALES', '负责人');
    const ter = (await call(territories.POST, { token: a.token, body: { name: '华东', memberIds: [rep.user.id] } })).json;
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '区域客户', ownerId: owner.user.id, territoryId: ter.id } })).json;
    const deal = (await call(deals.POST, { token: a.token, body: { name: '区域商机', accountId: acc.id, amount: '100', ownerId: owner.user.id } })).json;
    // 区域成员可以摘要区域内他人的客户与商机 / territory members can summarize others' accounts and deals in the territory
    expect((await call(summary.POST, { token: rep.token, body: { entity: 'account', id: acc.id } })).status).toBe(200);
    expect((await call(summary.POST, { token: rep.token, body: { entity: 'deal', id: deal.id } })).status).toBe(200);
    // 其他组织：用量与上限互不影响 / other organizations are independent
    const b = await createTenant('B');
    expect((await call(status.GET, { token: b.token })).json).toMatchObject({ enabled: false, dailyLimit: 20, usedToday: 0 });
    expect((await call(summary.POST, { token: b.token, body: { entity: 'account', id: acc.id } })).status).toBe(403);
    // 关闭后立即不可用 / switching off applies at once
    await enable(a.token, false, 10);
    const off = await call(summary.POST, { token: rep.token, body: { entity: 'account', id: acc.id } });
    expect(off.json.error.details).toEqual({ ai: ['disabled'] });
    expect(calls).toBe(2);
    // 审计日志可按 ai 查询 / the audit log can filter by ai
    const logs = (await call(auditLogs.GET, { token: a.token, query: { entityType: 'ai' } })).json.items as { action: string }[];
    expect(logs.map((l) => l.action).sort()).toEqual(['ai.settings', 'ai.settings', 'ai.summary', 'ai.summary']);
    // 未配置时状态如实显示 / unconfigured status is reported honestly
    process.env.AI_BASE_URL = 'https://api.openai.com/v1';
    expect((await call(status.GET, { token: rep.token })).json).toMatchObject({ configured: false, model: null });
    expect((await call(summary.POST, { token: rep.token, body: { entity: 'account', id: acc.id } })).status).toBe(503);
  });
});
