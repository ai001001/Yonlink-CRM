/**
 * 试用期与到期停用 第一轮：功能测试（注册时按 TRIAL_DAYS 设置到期；到期后登录、会话、API 密钥被拒，未到期与不到期照常；
 * /me 返回到期时间；平台设置、延长、清除到期日，平台运营组织不能设置（接口与数据库都拒绝），写审计）。
 * Trial and expiry round 1: functional tests.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as apiKeys from '@/app/api/api-keys/route';
import * as login from '@/app/api/auth/login/route';
import * as me from '@/app/api/auth/me/route';
import * as register from '@/app/api/auth/register/route';
import * as leads from '@/app/api/leads/route';
import * as expiry from '@/app/api/platform/organizations/[id]/expiry/route';
import * as orgs from '@/app/api/platform/organizations/route';
import { hashToken } from '@/server/auth';
import { prisma } from '@/server/db';
import { trialDays } from '@/server/modules/registration';
import { call, createTenant, resetDb } from '../helpers';
import { configureMail, unconfigureMail } from '../registration/mail';

const DAY = 86_400_000;
let p: Awaited<ReturnType<typeof createTenant>>;
let b: Awaited<ReturnType<typeof createTenant>>;

beforeEach(async () => {
  await resetDb();
  configureMail();
  p = await createTenant('P');
  await prisma.organization.update({ where: { id: p.org.id }, data: { isPlatform: true } });
  b = await createTenant('B');
});
afterEach(() => {
  unconfigureMail();
  delete process.env.TRIAL_DAYS;
});

const setExpiry = (id: string, expiresAt: string | null, token = p.token) => call(expiry.POST, { token, params: { id }, body: { expiresAt } });

describe('org expiry R1', () => {
  it('注册时按试用天数设置到期 / registration sets the trial expiry', { timeout: 300_000 }, async () => {
    expect(trialDays({})).toBe(30);
    expect(trialDays({ TRIAL_DAYS: '0' })).toBe(0);
    expect(trialDays({ TRIAL_DAYS: 'x' })).toBe(30);
    const reg = async (code: string, email: string) => {
      await prisma.inviteCode.create({ data: { codeHash: hashToken(code), expiresAt: new Date(Date.now() + DAY) } });
      return call(register.POST, { body: { inviteCode: code, organization: code, name: '试用', email, password: 'Trial-Pass-0001' }, headers: { 'x-forwarded-for': '203.0.113.50' } });
    };
    const def = (await reg('TRIAL-DEFAULT-01', 'def@trial.test')).json;
    expect(Math.round((new Date(def.organization.expiresAt).getTime() - Date.now()) / DAY)).toBe(30);
    process.env.TRIAL_DAYS = '7';
    const seven = (await reg('TRIAL-SEVEN-0001', 'seven@trial.test')).json;
    expect(Math.round((new Date(seven.organization.expiresAt).getTime() - Date.now()) / DAY)).toBe(7);
    process.env.TRIAL_DAYS = '0';
    expect((await reg('TRIAL-NONE-00001', 'none@trial.test')).json.organization.expiresAt).toBeNull();
  });

  it('到期后不能使用，延长或清除后恢复 / unusable after expiry; extending or clearing restores', async () => {
    const key = (await call(apiKeys.POST, { token: b.token, body: { name: '集成', userId: b.user.id } })).json.key as string;
    // 不到期（默认）与未到期：照常；/me 返回到期时间 / no expiry (default) and future expiry: normal; /me returns it
    expect((await call(me.GET, { token: b.token })).json.orgExpiresAt).toBeNull();
    const future = new Date(Date.now() + 5 * DAY).toISOString();
    expect((await setExpiry(b.org.id, future)).json.expiresAt).toBe(future);
    expect((await call(me.GET, { token: b.token })).json.orgExpiresAt).toBe(future);
    expect((await call(leads.GET, { token: key })).status).toBe(200);
    // 已到期：会话、登录、API 密钥都被拒（密码错误时仍是普通失败）/ expired: session, sign-in and the key refused (a wrong password stays ordinary)
    expect((await setExpiry(b.org.id, new Date(Date.now() - 1000).toISOString())).status).toBe(200);
    const s = await call(me.GET, { token: b.token });
    expect(s.status).toBe(401);
    expect(s.json.error.details).toEqual({ organization: ['expired'] });
    const l = await call(login.POST, { body: { email: b.user.email, password: b.password } });
    expect(l.status).toBe(403);
    expect(l.json.error.details).toEqual({ organization: ['expired'] });
    expect((await call(login.POST, { body: { email: b.user.email, password: 'wrong-password' } })).status).toBe(401);
    expect((await call(leads.GET, { token: key })).status).toBe(401);
    // 数据保留 / data is kept
    expect(await prisma.user.count({ where: { organizationId: b.org.id } })).toBe(1);
    // 延长：恢复（已有会话也恢复，未被删除）/ extend: restored (the existing session too; it was never deleted)
    expect((await setExpiry(b.org.id, new Date(Date.now() + 30 * DAY).toISOString())).status).toBe(200);
    expect((await call(me.GET, { token: b.token })).status).toBe(200);
    expect((await call(leads.GET, { token: key })).status).toBe(200);
    // 清除为不到期 / clear to never
    expect((await setExpiry(b.org.id, null)).json.expiresAt).toBeNull();
    // 列表显示到期时间 / the list shows the expiry
    const list = (await call(orgs.GET, { token: p.token })).json.items as { id: string; expiresAt: string | null }[];
    expect(list.find((o) => o.id === b.org.id)?.expiresAt).toBeNull();
    // 审计 / audited
    expect(await prisma.auditLog.count({ where: { organizationId: p.org.id, action: 'platform.org_expiry' } })).toBe(4);
  });

  it('权限与校验；平台运营组织不能设置到期 / permission and validation; the platform org never expires', async () => {
    expect((await setExpiry(b.org.id, null, b.token)).status).toBe(403);
    expect((await setExpiry(b.org.id, 'not-a-date')).status).toBe(400);
    expect((await setExpiry('00000000-0000-4000-8000-000000000000', null)).status).toBe(404);
    expect((await setExpiry(p.org.id, new Date(Date.now() + DAY).toISOString())).json.error.details).toEqual({ organization: ['platform'] });
    await expect(prisma.organization.update({ where: { id: p.org.id }, data: { expiresAt: new Date() } })).rejects.toThrow(/organizations_platform_never_expires/);
  });
});
