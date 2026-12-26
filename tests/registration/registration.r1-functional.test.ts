/**
 * 公司注册（邀请码）第一轮：功能测试（用有效邀请码开通公司：管理员、【演示】同事、邀请码标记、审计、可登录、附带演示数据；
 * 邀请码无效/已用/过期返回同一错误；邮箱已注册时不消耗邀请码；输入校验；失败过多限流）。
 * Company registration (invite code) round 1: functional tests.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as verify from '@/app/api/auth/verify-email/route';
import * as login from '@/app/api/auth/login/route';
import * as me from '@/app/api/auth/me/route';
import * as register from '@/app/api/auth/register/route';
import * as accounts from '@/app/api/accounts/route';
import { hashToken } from '@/server/auth';
import { prisma } from '@/server/db';
import { call, createTenant, resetDb } from '../helpers';
import { configureMail, latestVerification, unconfigureMail } from './mail';

/** 建一个邀请码（只存哈希）/ create an invite code (hash only) */
async function invite(code: string, days = 30) {
  return prisma.inviteCode.create({ data: { codeHash: hashToken(code), note: '测试', expiresAt: new Date(Date.now() + days * 86_400_000) } });
}
const body = (over: object = {}) => ({ inviteCode: 'INVITE-CODE-0001', organization: '测试新公司', name: '张总', email: 'Boss@new-co.test', password: 'Boss-Pass-0001', ...over });
const reg = (b: object, ip = '203.0.113.10') => call(register.POST, { body: b, headers: { 'x-forwarded-for': ip } });

beforeEach(async () => {
  await resetDb();
  configureMail();
});
afterEach(() => unconfigureMail());

describe('registration R1', () => {
  it('有效邀请码开通公司：管理员、同事、标记、审计、登录、演示数据 / a valid code opens a company: admin, colleagues, marking, audit, sign-in, demo data', { timeout: 180_000 }, async () => {
    const code = await invite('INVITE-CODE-0001');
    const res = await reg(body());
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect(res.json).toMatchObject({ organization: { name: '测试新公司' }, admin: { email: 'boss@new-co.test' }, demoData: true });
    const orgId = res.json.organization.id as string;
    // 管理员（自己设的密码，不须改密）与 4 个【演示】同事（非演示账号，不能一键登录）/ the admin (own password, no forced change) and four 【演示】 colleagues (not demo accounts)
    const users = await prisma.user.findMany({ where: { organizationId: orgId }, orderBy: { createdAt: 'asc' } });
    expect(users.map((u) => [u.name, u.role, u.isDemo, u.mustChangePassword])).toEqual([
      ['张总', 'ADMIN', false, false],
      ['【演示】郑经理', 'MANAGER', false, false],
      ['【演示】王芳', 'SALES', false, false],
      ['【演示】陈静', 'SALES', false, false],
      ['【演示】周会计', 'READONLY', false, false],
    ]);
    expect(users.slice(1).every((u) => u.email.endsWith(`-${orgId.slice(0, 8)}@demo.yonlink.test`))).toBe(true);
    // 邀请码已用并关联公司；审计 / the code is used and linked; audited
    expect(await prisma.inviteCode.findUniqueOrThrow({ where: { id: code.id } })).toMatchObject({ organizationId: orgId, usedAt: expect.any(Date) });
    expect(await prisma.auditLog.count({ where: { organizationId: orgId, action: 'auth.register' } })).toBe(1);
    // 演示数据写入新公司，全部标注【演示】/ demo data in the new company, all labelled 【演示】
    const accs = await prisma.account.findMany({ where: { organizationId: orgId }, select: { name: true } });
    expect(accs.length).toBeGreaterThan(20);
    expect(accs.every((a) => a.name.startsWith('【演示】'))).toBe(true);
    expect(await prisma.deal.count({ where: { organizationId: orgId } })).toBeGreaterThan(20);
    // 验证邮箱前不能登录；验证后用首字母大写的邮箱登录，进入系统（不须改密）/ no sign-in before verification; afterwards a capitalised email signs in, no forced change
    const early = await call(login.POST, { body: { email: 'Boss@new-co.test', password: 'Boss-Pass-0001' } });
    expect(early.status).toBe(403);
    expect(early.json.error.details).toEqual({ email: ['unverified'] });
    const mail = await latestVerification('boss@new-co.test');
    expect(mail.to).toBe('boss@new-co.test');
    expect((await call(verify.POST, { body: { token: mail.token } })).status).toBe(200);
    const signIn = await call(login.POST, { body: { email: 'Boss@new-co.test', password: 'Boss-Pass-0001' } });
    expect(signIn.status).toBe(200);
    const token = signIn.json.token as string;
    expect((await call(me.GET, { token })).json).toMatchObject({ role: 'ADMIN', passwordChangeRequired: false, organization: { name: '测试新公司' } });
    expect((await call(accounts.GET, { token })).json.total).toBe(accs.length);
  });

  it('邀请码无效、已用、过期同一错误；邮箱已注册不消耗邀请码；校验；限流 / invalid, used and expired codes share one error; a taken email keeps the code; validation; rate limit', { timeout: 180_000 }, async () => {
    const a = await createTenant('A');
    await invite('EXPIRED-CODE-001', -1);
    const good = await invite('GOOD-CODE-00001');
    for (const c of ['NO-SUCH-CODE-01', 'EXPIRED-CODE-001']) {
      const r = await reg(body({ inviteCode: c }));
      expect(r.status).toBe(400);
      expect(r.json.error.details).toEqual({ inviteCode: ['invite_invalid'] });
    }
    // 邮箱已被其他公司使用：409，邀请码不消耗，也不留下公司 / email taken by another company: 409, the code is kept and no company is left
    const orgs = await prisma.organization.count();
    const taken = await reg(body({ inviteCode: 'GOOD-CODE-00001', email: a.user.email.toUpperCase() }));
    expect(taken.status).toBe(409);
    expect(taken.json.error.details).toEqual({ email: ['taken'] });
    expect((await prisma.inviteCode.findUniqueOrThrow({ where: { id: good.id } })).usedAt).toBeNull();
    expect(await prisma.organization.count()).toBe(orgs);
    // 输入校验 / validation
    const bad = await reg({ inviteCode: 'x', organization: ' ', name: '', email: 'not-mail', password: 'short' });
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.json.error.details).sort()).toEqual(['email', 'inviteCode', 'name', 'organization', 'password']);
    expect((await reg({ ...body(), role: 'ADMIN' })).status).toBe(400);
    // 用掉后再用：同一错误 / reused: the same error
    expect((await reg(body({ inviteCode: 'GOOD-CODE-00001', email: 'one@new-co.test' }))).status).toBe(201);
    expect((await reg(body({ inviteCode: 'GOOD-CODE-00001', email: 'two@new-co.test' }))).json.error.details).toEqual({ inviteCode: ['invite_invalid'] });
    // 同一 IP 失败 10 次后限流（其他 IP 不受影响）/ 10 failures from one IP trigger the limit (other IPs unaffected)
    for (let i = 0; i < 10; i += 1) await reg(body({ inviteCode: `WRONG-CODE-${i}0000` }), '198.51.100.7');
    expect((await reg(body({ inviteCode: 'WRONG-CODE-X0000' }), '198.51.100.7')).status).toBe(429);
    expect((await reg(body({ inviteCode: 'WRONG-CODE-Y0000' }), '198.51.100.8')).status).toBe(400);
  });
});
