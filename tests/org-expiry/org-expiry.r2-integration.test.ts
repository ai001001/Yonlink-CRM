/**
 * 试用期与到期停用 第二轮：集成测试（到期后客户门户登录与会话被拒，延长后恢复；其他公司不受影响；同时停用与到期时提示停用；
 * 到期判断的边界）。
 * Trial and expiry round 2: integration tests.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accountContacts from '@/app/api/accounts/[id]/contacts/route';
import * as accounts from '@/app/api/accounts/route';
import * as login from '@/app/api/auth/login/route';
import * as me from '@/app/api/auth/me/route';
import * as portalInvite from '@/app/api/contacts/[id]/portal/invite/route';
import * as disable from '@/app/api/platform/organizations/[id]/disable/route';
import * as expiry from '@/app/api/platform/organizations/[id]/expiry/route';
import * as accept from '@/app/api/portal/auth/accept/route';
import * as portalLogin from '@/app/api/portal/auth/login/route';
import * as portalMe from '@/app/api/portal/me/route';
import * as settings from '@/app/api/portal-settings/route';
import { prisma } from '@/server/db';
import { orgBlock } from '@/server/org-status';
import { resetPortalLimiter } from '@/server/portal-auth';
import { call, createTenant, resetDb } from '../helpers';

const DAY = 86_400_000;
let p: Awaited<ReturnType<typeof createTenant>>;

beforeEach(async () => {
  await resetDb();
  resetPortalLimiter();
  p = await createTenant('P');
  await prisma.organization.update({ where: { id: p.org.id }, data: { isPlatform: true } });
});
const setExpiry = (id: string, at: Date | null) => call(expiry.POST, { token: p.token, params: { id }, body: { expiresAt: at?.toISOString() ?? null } });

describe('org expiry R2', () => {
  it('到期后客户门户被拒、延长后恢复；其他公司不受影响 / the portal is refused after expiry and restored on extension; others unaffected', async () => {
    const a = await createTenant('A');
    const c = await createTenant('C');
    const key = (await call(settings.PATCH, { token: a.token, body: { isEnabled: true }, method: 'PATCH' })).json.portalKey as string;
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '门户客户' } })).json;
    const ct = (await call(accountContacts.POST, { token: a.token, params: { id: acc.id }, body: { name: '门户联系人', email: 'portal@expiry.test' } })).json;
    const inv = (await call(portalInvite.POST, { token: a.token, params: { id: ct.id } })).json;
    const portalToken = (await call(accept.POST, { body: { token: inv.token, password: 'Portal-pass-123' } })).json.token as string;
    const headers = { authorization: `Bearer ${portalToken}` };
    const doPortalLogin = () => call(portalLogin.POST, { body: { portalKey: key, email: 'portal@expiry.test', password: 'Portal-pass-123' } });

    await setExpiry(a.org.id, new Date(Date.now() - 1000));
    expect((await call(portalMe.GET, { headers })).status).toBe(401);
    expect((await doPortalLogin()).status).toBe(401);
    // 其他公司照常 / other companies carry on
    expect((await call(me.GET, { token: c.token })).status).toBe(200);
    // 延长后门户会话与登录恢复（到期不删除会话）/ extending restores the portal session and sign-in (expiry never deletes sessions)
    await setExpiry(a.org.id, new Date(Date.now() + DAY));
    expect((await call(portalMe.GET, { headers })).status).toBe(200);
    expect((await doPortalLogin()).status).toBe(200);
  });

  it('同时停用与到期时提示停用；到期边界 / disabled and expired together report disabled; the expiry boundary', async () => {
    const b = await createTenant('B');
    await setExpiry(b.org.id, new Date(Date.now() - DAY));
    expect((await call(login.POST, { body: { email: b.user.email, password: b.password } })).json.error.details).toEqual({ organization: ['expired'] });
    expect((await call(disable.POST, { token: p.token, params: { id: b.org.id }, body: { reason: '欠费' } })).status).toBe(200);
    expect((await call(login.POST, { body: { email: b.user.email, password: b.password } })).json.error.details).toEqual({ organization: ['disabled'] });
    // 边界：到期时刻即不可用 / boundary: unusable at the expiry instant
    const t = Date.now();
    expect(orgBlock({ disabledAt: null, expiresAt: new Date(t) }, t)).toBe('expired');
    expect(orgBlock({ disabledAt: null, expiresAt: new Date(t + 1) }, t)).toBeNull();
    expect(orgBlock({ disabledAt: null, expiresAt: null }, t)).toBeNull();
  });
});
