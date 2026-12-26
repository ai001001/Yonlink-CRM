/**
 * 公司注册（邀请码）第二轮：集成测试（与演示组织共存且互相隔离：列表与按 ID 访问都看不到对方；登录页演示账号只列演示组织；
 * 同一邀请码并发注册只有一个成功；邀请码生成脚本只存哈希）。
 * Company registration (invite code) round 2: integration tests.
 */
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as verify from '@/app/api/auth/verify-email/route';
import * as accountItem from '@/app/api/accounts/[id]/route';
import * as accounts from '@/app/api/accounts/route';
import * as demoAccounts from '@/app/api/auth/demo-accounts/route';
import * as login from '@/app/api/auth/login/route';
import * as register from '@/app/api/auth/register/route';
import { hashToken } from '@/server/auth';
import { prisma } from '@/server/db';
import { DEMO_ORG_NAME } from '../../prisma/demo-data';
import { seedDemo } from '../../prisma/seed-demo';
import { call, resetDb } from '../helpers';
import { configureMail, latestVerification, unconfigureMail } from './mail';

const invite = (code: string) => prisma.inviteCode.create({ data: { codeHash: hashToken(code), expiresAt: new Date(Date.now() + 86_400_000) } });
const reg = (code: string, email: string, organization = '新公司') =>
  call(register.POST, { body: { inviteCode: code, organization, name: '负责人', email, password: 'Owner-Pass-0001' }, headers: { 'x-forwarded-for': '203.0.113.20' } });
/** 验证邮箱后登录，返回令牌 / verify the email, then sign in and return the token */
const tokenOf = async (email: string) => {
  await call(verify.POST, { body: { token: (await latestVerification(email)).token } });
  return (await call(login.POST, { body: { email, password: 'Owner-Pass-0001' } })).json.token as string;
};

beforeEach(async () => {
  await resetDb();
  configureMail();
});
afterEach(() => unconfigureMail());

describe('registration R2', () => {
  it('与演示组织共存且隔离；登录页只列演示组织的账号 / coexists with the demo organization, isolated; the sign-in page lists demo accounts only', { timeout: 300_000 }, async () => {
    await seedDemo();
    const demoOrg = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    await invite('ISOLATION-CODE-1');
    await invite('ISOLATION-CODE-2');
    expect((await reg('ISOLATION-CODE-1', 'one@co1.test', '一号公司')).status).toBe(201);
    expect((await reg('ISOLATION-CODE-2', 'two@co2.test', '二号公司')).status).toBe(201);
    const t1 = await tokenOf('one@co1.test');
    const t2 = await tokenOf('two@co2.test');
    const org1 = (await prisma.user.findUniqueOrThrow({ where: { email: 'one@co1.test' } })).organizationId;
    // 各自只看到自己公司的客户（演示数据名称相同，但记录不同）/ each sees only its own accounts (same demo names, different records)
    const l1 = (await call(accounts.GET, { token: t1 })).json;
    const l2 = (await call(accounts.GET, { token: t2 })).json;
    expect(l1.total).toBe(await prisma.account.count({ where: { organizationId: org1 } }));
    const ids1 = new Set(l1.items.map((x: { id: string }) => x.id));
    expect(l2.items.some((x: { id: string }) => ids1.has(x.id))).toBe(false);
    // 按 ID 访问其他公司（含演示组织）的记录：404 / other companies' records by id (the demo org included): 404
    const demoAcc = await prisma.account.findFirstOrThrow({ where: { organizationId: demoOrg.id } });
    expect((await call(accountItem.GET, { token: t1, params: { id: demoAcc.id } })).status).toBe(404);
    expect((await call(accountItem.GET, { token: t2, params: { id: l1.items[0].id } })).status).toBe(404);
    // 演示组织数据不受影响 / the demo organization's data is untouched
    expect(await prisma.account.count({ where: { organizationId: demoOrg.id } })).toBe(l1.total);
    // 登录页的演示账号只来自演示组织（新公司的【演示】同事不是演示账号）/ sign-in demo accounts come from the demo org only
    const saved = process.env.DEMO_LOGIN_ENABLED;
    process.env.DEMO_LOGIN_ENABLED = '1';
    try {
      const listed = (await call(demoAccounts.GET)).json.items as { organizationName: string }[];
      expect(listed.length).toBe(5);
      expect(listed.every((u) => u.organizationName === DEMO_ORG_NAME)).toBe(true);
    } finally {
      process.env.DEMO_LOGIN_ENABLED = saved;
    }
  });

  it('同一邀请码并发注册只有一个成功；生成脚本只存哈希 / concurrent use of one code: exactly one succeeds; the script stores the hash only', { timeout: 300_000 }, async () => {
    await invite('RACE-CODE-000001');
    const results = await Promise.all([reg('RACE-CODE-000001', 'race1@co.test'), reg('RACE-CODE-000001', 'race2@co.test')]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 400]);
    expect(await prisma.organization.count()).toBe(1);
    // 生成脚本：终端显示一次邀请码，数据库只存哈希，可用于注册 / the script prints the code once; only the hash is stored; the code works
    const env = { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL, NOTE: '测试买家', VALID_DAYS: '7' };
    const out = execFileSync('npx', ['tsx', 'scripts/invite-code.ts'], { env, encoding: 'utf8' });
    const code = /invite code: (\S+)/.exec(out)![1]!;
    const row = await prisma.inviteCode.findFirstOrThrow({ where: { note: '测试买家' } });
    expect(row.codeHash).toBe(hashToken(code));
    expect(JSON.stringify(row)).not.toContain(code);
    expect(Math.round((row.expiresAt.getTime() - Date.now()) / 86_400_000)).toBe(7);
    expect((await reg(code, 'script@co.test')).status).toBe(201);
  });
});
