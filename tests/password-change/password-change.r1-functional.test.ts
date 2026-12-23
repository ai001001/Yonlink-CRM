/**
 * 首次登录强制改密码 第一轮：功能测试（管理员新建用户、重置密码后须改密码；须改密码时只放行个人信息、改密码与退出，
 * 其他接口 403；本人修改后恢复正常；演示账号不受影响；已有账号不受影响；用户列表显示状态；审计）。
 * Forced password change round 1: functional tests.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as userPassword from '@/app/api/admin/users/[id]/password/route';
import * as users from '@/app/api/admin/users/route';
import * as login from '@/app/api/auth/login/route';
import * as logout from '@/app/api/auth/logout/route';
import * as me from '@/app/api/auth/me/route';
import * as leads from '@/app/api/leads/route';
import * as password from '@/app/api/profile/password/route';
import * as profile from '@/app/api/profile/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

/** 用密码登录，返回令牌 / sign in with a password and return the token */
async function signIn(email: string, pw: string): Promise<string> {
  const res = await call(login.POST, { body: { email, password: pw } });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json.token as string;
}

describe('forced password change R1', () => {
  it('新建用户须先改密码；只放行个人信息、改密码与退出；改后恢复 / new users change the password first; only profile, change and sign-out pass; normal afterwards', async () => {
    const created = await call(users.POST, { token: a.token, body: { name: '新员工', email: 'Newbie@yonlink.test', role: 'SALES', password: 'Initial-Pass-01' } });
    expect(created.status).toBe(201);
    expect(created.json.mustChangePassword).toBe(true);
    // 首字母大写的邮箱同样可以登录 / a capitalised email signs in too
    const token = await signIn('Newbie@yonlink.test', 'Initial-Pass-01');
    expect((await call(me.GET, { token })).json).toMatchObject({ passwordChangeRequired: true });
    expect((await call(profile.GET, { token })).status).toBe(200);
    // 其他接口一律 403 / everything else is 403
    const blocked = await call(leads.GET, { token });
    expect(blocked.status).toBe(403);
    expect(blocked.json.error.details).toEqual({ password: ['change_required'] });
    expect((await call(leads.POST, { token, body: { name: '不应创建' } })).status).toBe(403);
    // 当前密码错误、新旧相同：仍须改密码 / a wrong current password or the same password keeps the requirement
    expect((await call(password.POST, { token, body: { currentPassword: 'wrong-password-1', newPassword: 'Another-Pass-02' } })).json.error.details).toEqual({ currentPassword: ['incorrect'] });
    expect((await call(password.POST, { token, body: { currentPassword: 'Initial-Pass-01', newPassword: 'Initial-Pass-01' } })).json.error.details).toEqual({ newPassword: ['same'] });
    expect((await call(me.GET, { token })).json.passwordChangeRequired).toBe(true);
    // 修改成功：当前会话立即恢复正常，标记清除，写审计 / success: the current session is normal at once, the flag is cleared, audited
    expect((await call(password.POST, { token, body: { currentPassword: 'Initial-Pass-01', newPassword: 'My-Own-Pass-03' } })).status).toBe(200);
    expect((await call(me.GET, { token })).json.passwordChangeRequired).toBe(false);
    expect((await call(leads.GET, { token })).status).toBe(200);
    const row = await prisma.user.findUniqueOrThrow({ where: { email: 'newbie@yonlink.test' } });
    expect(row.mustChangePassword).toBe(false);
    expect(await prisma.auditLog.count({ where: { action: 'user.change_password', entityId: row.id } })).toBe(1);
    // 退出不受限制 / sign-out is never blocked
    const t2 = await signIn('newbie@yonlink.test', 'My-Own-Pass-03');
    expect((await call(logout.POST, { token: t2 })).status).toBe(204);
  });

  it('管理员重置密码后须再次修改；用户列表显示；演示与已有账号不受影响 / an admin reset requires a change again; listed; demo and existing accounts unaffected', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    // 已有账号（功能上线前建的）默认不须改密码 / existing accounts are not flagged by default
    expect((await call(me.GET, { token: rep.token })).json.passwordChangeRequired).toBe(false);
    expect((await call(leads.GET, { token: rep.token })).status).toBe(200);
    // 重置：标记置位、旧会话失效 / reset: flagged and old sessions revoked
    expect((await call(userPassword.POST, { token: a.token, params: { id: rep.user.id }, body: { password: 'Reset-Pass-0001' } })).status).toBe(204);
    expect((await call(me.GET, { token: rep.token })).status).toBe(401);
    const token = await signIn(rep.user.email, 'Reset-Pass-0001');
    expect((await call(leads.GET, { token })).status).toBe(403);
    const list = (await call(users.GET, { token: a.token })).json;
    expect(list.items.find((u: { id: string }) => u.id === rep.user.id).mustChangePassword).toBe(true);
    // 演示账号即使带标记也不受限制 / demo accounts are never restricted, even when flagged
    const demo = await addUser(a.org.id, 'SALES', 'demo');
    await prisma.user.update({ where: { id: demo.user.id }, data: { isDemo: true, mustChangePassword: true } });
    expect((await call(me.GET, { token: demo.token })).json.passwordChangeRequired).toBe(false);
    expect((await call(leads.GET, { token: demo.token })).status).toBe(200);
  });
});
