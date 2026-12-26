/**
 * 平台管理后台 第二轮：集成测试（停用后客户门户会话失效、门户登录被拒，启用后恢复；停用一家公司不影响其他公司；
 * 演示组织被停用时一键登录得到的会话也不能用；开通脚本可以建立平台运营组织）。
 * Platform console round 2: integration tests.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import * as accountContacts from '@/app/api/accounts/[id]/contacts/route';
import * as accounts from '@/app/api/accounts/route';
import * as demoAccounts from '@/app/api/auth/demo-accounts/route';
import * as demoLogin from '@/app/api/auth/demo-login/route';
import * as me from '@/app/api/auth/me/route';
import * as portalInvite from '@/app/api/contacts/[id]/portal/invite/route';
import * as leads from '@/app/api/leads/route';
import * as disable from '@/app/api/platform/organizations/[id]/disable/route';
import * as enable from '@/app/api/platform/organizations/[id]/enable/route';
import * as accept from '@/app/api/portal/auth/accept/route';
import * as portalLogin from '@/app/api/portal/auth/login/route';
import * as portalMe from '@/app/api/portal/me/route';
import * as settings from '@/app/api/portal-settings/route';
import { prisma } from '@/server/db';
import { resetPortalLimiter } from '@/server/portal-auth';
import { DEMO_ORG_NAME } from '../../prisma/demo-data';
import { seedDemo } from '../../prisma/seed-demo';
import { call, createTenant, resetDb } from '../helpers';

let p: Awaited<ReturnType<typeof createTenant>>;

beforeEach(async () => {
  await resetDb();
  resetPortalLimiter();
  p = await createTenant('P');
  await prisma.organization.update({ where: { id: p.org.id }, data: { isPlatform: true } });
});

const off = (id: string) => call(disable.POST, { token: p.token, params: { id }, body: { reason: '测试停用' } });
const on = (id: string) => call(enable.POST, { token: p.token, params: { id } });

describe('platform R2', () => {
  it('客户门户随公司停用失效；其他公司不受影响 / the portal stops with the company; other companies are unaffected', async () => {
    const a = await createTenant('A');
    const c = await createTenant('C');
    const key = (await call(settings.PATCH, { token: a.token, body: { isEnabled: true }, method: 'PATCH' })).json.portalKey as string;
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '门户客户' } })).json;
    const ct = (await call(accountContacts.POST, { token: a.token, params: { id: acc.id }, body: { name: '门户联系人', email: 'portal@a.test' } })).json;
    const inv = (await call(portalInvite.POST, { token: a.token, params: { id: ct.id } })).json;
    const portalToken = (await call(accept.POST, { body: { token: inv.token, password: 'Portal-pass-123' } })).json.token as string;
    const portalHeaders = { authorization: `Bearer ${portalToken}` };
    expect((await call(portalMe.GET, { headers: portalHeaders })).status).toBe(200);

    expect((await off(a.org.id)).status).toBe(200);
    // 门户会话删除、门户登录被拒（与门户未开启相同的提示）/ portal sessions are gone; portal sign-in is refused like a disabled portal
    expect((await call(portalMe.GET, { headers: portalHeaders })).status).toBe(401);
    expect(await prisma.portalSession.count({ where: { portalUser: { organizationId: a.org.id } } })).toBe(0);
    expect((await call(portalLogin.POST, { body: { portalKey: key, email: 'portal@a.test', password: 'Portal-pass-123' } })).status).toBe(401);
    // 其他公司照常 / other companies carry on
    expect((await call(leads.GET, { token: c.token })).status).toBe(200);
    expect((await call(me.GET, { token: c.token })).status).toBe(200);
    // 启用后门户可以重新登录 / after enabling, the portal signs in again
    expect((await on(a.org.id)).status).toBe(200);
    expect((await call(portalLogin.POST, { body: { portalKey: key, email: 'portal@a.test', password: 'Portal-pass-123' } })).status).toBe(200);
  });

  it('停用演示组织：一键登录得到的会话不能用；启用后恢复 / a disabled demo org: one-click sessions do not work; enabling restores them', { timeout: 300_000 }, async () => {
    await seedDemo();
    const demoOrg = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const saved = process.env.DEMO_LOGIN_ENABLED;
    process.env.DEMO_LOGIN_ENABLED = '1';
    try {
      const user = (await call(demoAccounts.GET)).json.items[0] as { id: string };
      expect((await off(demoOrg.id)).status).toBe(200);
      const t1 = (await call(demoLogin.POST, { body: { userId: user.id } })).json.token as string | undefined;
      if (t1) expect((await call(me.GET, { token: t1 })).status).toBe(401);
      expect((await on(demoOrg.id)).status).toBe(200);
      const t2 = (await call(demoLogin.POST, { body: { userId: user.id } })).json.token as string;
      expect((await call(me.GET, { token: t2 })).status).toBe(200);
    } finally {
      process.env.DEMO_LOGIN_ENABLED = saved;
    }
  });

  it('开通脚本建立平台运营组织与平台管理员 / the setup script creates the platform org and admin', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'platform-'));
    try {
      const plan = join(dir, 'plan.json');
      const out = join(dir, 'cred.txt');
      execFileSync('node', ['-e', `require('fs').writeFileSync(${JSON.stringify(plan)}, JSON.stringify({ organization: '平台运营（测试）', platform: true, users: [{ name: '平台管理员', email: 'Platform@ops.test', role: 'ADMIN', title: '平台管理员', reportsTo: null }] }))`]);
      const env = { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL, ORG_PLAN: plan, CREDENTIALS_OUT: out };
      expect(execFileSync('npx', ['tsx', 'scripts/org-setup.ts'], { env, encoding: 'utf8' })).toContain('accounts created: 1');
      const org = await prisma.organization.findFirstOrThrow({ where: { name: '平台运营（测试）' } });
      expect(org.isPlatform).toBe(true);
      expect(await prisma.user.findUniqueOrThrow({ where: { email: 'platform@ops.test' } })).toMatchObject({ role: 'ADMIN', mustChangePassword: true, organizationId: org.id });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
