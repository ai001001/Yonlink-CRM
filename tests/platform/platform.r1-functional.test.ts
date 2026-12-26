/**
 * 平台管理后台 第一轮：功能测试（只有平台运营组织的系统管理员可用；公司概况只含计数与时间；停用后会话失效、不能登录、
 * API 密钥不可用，平台运营组织不能停用；启用后恢复；邀请码生成只返回一次、列表不含邀请码、可用于注册、可作废；审计）。
 * Platform console round 1: functional tests.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as disable from '@/app/api/platform/organizations/[id]/disable/route';
import * as enable from '@/app/api/platform/organizations/[id]/enable/route';
import * as orgs from '@/app/api/platform/organizations/route';
import * as revoke from '@/app/api/platform/invite-codes/[id]/revoke/route';
import * as invites from '@/app/api/platform/invite-codes/route';
import * as apiKeys from '@/app/api/api-keys/route';
import * as login from '@/app/api/auth/login/route';
import * as me from '@/app/api/auth/me/route';
import * as register from '@/app/api/auth/register/route';
import * as leads from '@/app/api/leads/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';
import { configureMail, unconfigureMail } from '../registration/mail';

let p: Awaited<ReturnType<typeof createTenant>>;
let b: Awaited<ReturnType<typeof createTenant>>;

beforeEach(async () => {
  await resetDb();
  p = await createTenant('P');
  await prisma.organization.update({ where: { id: p.org.id }, data: { isPlatform: true, name: '平台运营' } });
  b = await createTenant('B');
  configureMail();
});
afterEach(() => unconfigureMail());

describe('platform R1', () => {
  it('只有平台管理员可用；概况只含计数与时间 / platform admins only; the overview has counts and times only', async () => {
    const platformMgr = await addUser(p.org.id, 'MANAGER', 'pmgr');
    const endpoints = (token: string) => [
      call(orgs.GET, { token }),
      call(invites.GET, { token }),
      call(invites.POST, { token, body: { validDays: 7 } }),
      call(disable.POST, { token, params: { id: b.org.id }, body: { reason: 'x' } }),
      call(enable.POST, { token, params: { id: b.org.id } }),
    ];
    // 其他公司的系统管理员、平台运营组织中的非管理员都不行 / other companies' admins and non-admins of the platform org are refused
    for (const token of [b.token, platformMgr.token]) for (const r of await Promise.all(endpoints(token))) expect(r.status).toBe(403);
    expect((await call(me.GET, { token: p.token })).json.platformAdmin).toBe(true);
    expect((await call(me.GET, { token: b.token })).json.platformAdmin).toBe(false);
    await prisma.lead.create({ data: { organizationId: b.org.id, name: '机密线索', ownerId: b.user.id, email: 'secret@b.test' } });
    const list = (await call(orgs.GET, { token: p.token })).json.items as Record<string, unknown>[];
    expect(list.map((o) => [o.name, o.isPlatform])).toEqual([['平台运营', true], ['测试组织 B', false]]);
    expect(list[1]).toMatchObject({ users: 1, activeUsers: 1, leads: 1, accounts: 0, deals: 0, disabledAt: null });
    // 不含业务内容 / no business content
    expect(JSON.stringify(list)).not.toContain('机密线索');
    expect(JSON.stringify(list)).not.toContain('secret@b.test');
  });

  it('停用与启用公司 / disable and enable a company', async () => {
    const key = (await call(apiKeys.POST, { token: b.token, body: { name: '集成', userId: b.user.id } })).json.key as string;
    expect((await call(leads.GET, { token: key })).status).toBe(200);
    // 停用须填原因；平台运营组织不能停用 / a reason is required; the platform org cannot be disabled
    expect((await call(disable.POST, { token: p.token, params: { id: b.org.id }, body: { reason: ' ' } })).status).toBe(400);
    expect((await call(disable.POST, { token: p.token, params: { id: p.org.id }, body: { reason: '测试' } })).json.error.details).toEqual({ organization: ['platform'] });
    expect((await call(disable.POST, { token: p.token, params: { id: '00000000-0000-4000-8000-000000000000' }, body: { reason: '测试' } })).status).toBe(404);
    const off = await call(disable.POST, { token: p.token, params: { id: b.org.id }, body: { reason: '未续费' } });
    expect(off.status).toBe(200);
    expect(off.json).toMatchObject({ disabledReason: '未续费', disabledAt: expect.any(String) });
    expect((await call(disable.POST, { token: p.token, params: { id: b.org.id }, body: { reason: '再次' } })).status).toBe(409);
    // 会话失效、密码正确也不能登录、API 密钥不可用 / sessions gone, the right password is refused, the API key stops
    expect((await call(me.GET, { token: b.token })).status).toBe(401);
    expect(await prisma.session.count({ where: { userId: b.user.id } })).toBe(0);
    const refused = await call(login.POST, { body: { email: b.user.email, password: b.password } });
    expect(refused.status).toBe(403);
    expect(refused.json.error.details).toEqual({ organization: ['disabled'] });
    // 密码错误时仍是普通失败（不泄露停用状态）/ a wrong password is an ordinary failure (no disclosure)
    expect((await call(login.POST, { body: { email: b.user.email, password: 'wrong-password' } })).status).toBe(401);
    expect((await call(leads.GET, { token: key })).status).toBe(401);
    // 平台运营组织不受影响 / the platform org is unaffected
    expect((await call(orgs.GET, { token: p.token })).status).toBe(200);
    // 启用：可以重新登录，API 密钥恢复 / enable: sign-in works again, the key works again
    expect((await call(enable.POST, { token: p.token, params: { id: b.org.id } })).json).toMatchObject({ disabledAt: null, disabledReason: null });
    expect((await call(enable.POST, { token: p.token, params: { id: b.org.id } })).status).toBe(409);
    expect((await call(login.POST, { body: { email: b.user.email, password: b.password } })).status).toBe(200);
    expect((await call(leads.GET, { token: key })).status).toBe(200);
    // 审计写在平台运营组织 / audited in the platform org
    const logs = await prisma.auditLog.findMany({ where: { organizationId: p.org.id, action: { startsWith: 'platform.' } }, orderBy: { createdAt: 'asc' } });
    expect(logs.map((l) => l.action)).toEqual(['platform.org_disable', 'platform.org_enable']);
    expect(logs[0]!.changes).toMatchObject({ organization: '测试组织 B', reason: '未续费', revokedSessions: 1 });
    // 数据库约束：平台运营组织不能有停用时间 / database check: the platform org never has a disable time
    await expect(prisma.organization.update({ where: { id: p.org.id }, data: { disabledAt: new Date() } })).rejects.toThrow(/organizations_platform_never_disabled/);
  });

  it('邀请码：生成一次可见、列表不含邀请码、可注册、作废 / invite codes: shown once, never listed, register, void', { timeout: 180_000 }, async () => {
    expect((await call(invites.POST, { token: p.token, body: { validDays: 0 } })).status).toBe(400);
    const made = await call(invites.POST, { token: p.token, body: { note: '买家甲', validDays: 10 } });
    expect(made.status).toBe(201);
    const code = made.json.code as string;
    expect(code).toMatch(/^[A-Za-z0-9_-]{20}$/);
    const spare = (await call(invites.POST, { token: p.token, body: { note: '买家乙' } })).json;
    let list = (await call(invites.GET, { token: p.token })).json.items as { id: string; note: string; status: string }[];
    expect(JSON.stringify(list)).not.toContain(code);
    expect(list.map((i) => [i.note, i.status]).sort()).toEqual([['买家乙', 'ACTIVE'], ['买家甲', 'ACTIVE']]);
    // 用生成的邀请码注册；列表显示已使用与注册的公司，概况显示备注 / register with it; the list shows it used, the overview shows the note
    const reg = await call(register.POST, { body: { inviteCode: code, organization: '甲公司', name: '甲', email: 'jia@buyer.test', password: 'Buyer-Pass-0001' } });
    expect(reg.status).toBe(201);
    list = (await call(invites.GET, { token: p.token })).json.items;
    expect(list.find((i) => i.note === '买家甲')).toMatchObject({ status: 'USED', organization: { name: '甲公司' } });
    expect(((await call(orgs.GET, { token: p.token })).json.items as { name: string; inviteNote: string | null }[]).find((o) => o.name === '甲公司')?.inviteNote).toBe('买家甲');
    // 作废：未使用的变为过期且不能注册；已使用的 409 / void: unused ones expire and cannot register; used ones 409
    expect((await call(revoke.POST, { token: p.token, params: { id: spare.id } })).status).toBe(204);
    expect((await call(invites.GET, { token: p.token })).json.items.find((i: { id: string }) => i.id === spare.id).status).toBe('EXPIRED');
    expect((await call(revoke.POST, { token: p.token, params: { id: list.find((i) => i.note === '买家甲')!.id } })).status).toBe(409);
    expect((await call(register.POST, { body: { inviteCode: spare.code, organization: '乙公司', name: '乙', email: 'yi@buyer.test', password: 'Buyer-Pass-0002' } })).status).toBe(400);
    expect(await prisma.auditLog.count({ where: { organizationId: p.org.id, action: { in: ['platform.invite_create', 'platform.invite_revoke'] } } })).toBe(3);
  });
});
