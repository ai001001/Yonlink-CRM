/**
 * 隐私与合规 第二轮：集成测试（退订时间对任何写入路径都由数据库维护；匿名化后搜索不到原姓名，删除后回收站快照也不含
 * 个人信息；此前的审计按只追加保留；保留期限只处理本组织；两次执行同时进行时不会重复处理；邮件投递任务没有残留；
 * 角色页面的权限列表不含 privacy.manage）。
 * Privacy round 2: integration tests (the database keeps the opt-out time on every write path; anonymised records are
 * not found by their old names and recycle-bin snapshots taken afterwards hold no personal data; earlier audit
 * entries stay (append-only); retention only touches the organization; concurrent runs never process a lead twice;
 * no outbox work remains; custom roles cannot be granted privacy.manage).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as customRoles from '@/app/api/roles/route';
import * as leadItem from '@/app/api/leads/[id]/route';
import * as leads from '@/app/api/leads/route';
import * as anonymizeRoute from '@/app/api/privacy/anonymize/route';
import * as retention from '@/app/api/privacy/retention/route';
import * as privacy from '@/app/api/privacy/route';
import * as search from '@/app/api/search/route';
import { prisma } from '@/server/db';
import { call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('privacy R2 database and other modules', () => {
  it('退订时间、搜索、回收站与审计 / opt-out time, search, recycle bin and audit', async () => {
    // 直接写库（如导入、批量、工作流）同样由触发器维护时间 / direct writes (imports, bulk, workflows) get the time from the trigger
    const raw = await prisma.lead.create({ data: { organizationId: a.org.id, name: '直写', emailOptOut: true } });
    expect(raw.emailOptOutAt).toBeInstanceOf(Date);
    await expect(prisma.$executeRaw`UPDATE leads SET email_opt_out_at = NULL WHERE id = ${raw.id}::uuid`).resolves.toBe(1);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: raw.id } })).emailOptOutAt).toEqual(raw.emailOptOutAt);

    const lead = (await call(leads.POST, { token: a.token, body: { name: '周八', email: 'z8@example.com', phone: '13800000008' } })).json;
    expect((await call(search.GET, { token: a.token, query: { q: '周八' } })).json.leads).toHaveLength(1);
    expect((await call(anonymizeRoute.POST, { token: a.token, body: { entity: 'LEAD', id: lead.id } })).status).toBe(200);
    expect((await call(search.GET, { token: a.token, query: { q: '周八' } })).json.leads).toEqual([]);
    // 删除后回收站快照不含个人信息 / recycle-bin snapshots taken afterwards hold no personal data
    expect((await call(leadItem.DELETE, { token: a.token, params: { id: lead.id }, method: 'DELETE' })).status).toBe(204);
    const item = await prisma.recycleBinItem.findFirstOrThrow({ where: { organizationId: a.org.id, entityId: lead.id } });
    const snap = JSON.stringify(item);
    expect(snap).not.toContain('周八');
    expect(snap).not.toContain('z8@example.com');
    // 审计只追加：创建时的审计仍保留姓名，邮箱与电话已脱敏 / append-only audit: the create entry keeps the name, email and phone masked
    const created = JSON.stringify((await prisma.auditLog.findFirstOrThrow({ where: { entityId: lead.id, action: 'lead.create' } })).changes);
    expect(created).toContain('周八');
    expect(created).not.toContain('z8@example.com');
    expect(created).not.toContain('13800000008');
    // 自定义角色不能授予 / custom roles cannot be granted it
    const role = await call(customRoles.POST, { token: a.token, body: { name: '隐私专员', baseRole: 'MANAGER', permissions: ['privacy.manage'] } });
    expect(role.status).toBe(400);
  });

  it('保留期限的租户隔离与并发 / retention tenant isolation and concurrency', async () => {
    const b = await createTenant('B');
    const seed = async (orgId: string, ownerId: string, n: number) => {
      await prisma.lead.createMany({ data: Array.from({ length: n }, (_, i) => ({ organizationId: orgId, name: `旧线索${i}`, status: 'UNQUALIFIED' as const, ownerId })) });
      await prisma.$executeRaw`UPDATE leads SET updated_at = now() - interval '100 days' WHERE organization_id = ${orgId}::uuid`;
    };
    await seed(a.org.id, a.user.id, 30);
    await seed(b.org.id, b.user.id, 5);
    await call(privacy.PUT, { token: a.token, body: { leadRetentionDays: 30 }, method: 'PUT' });
    // 两次同时执行：合计正好 30 条，不重复 / two concurrent runs: exactly 30 in total, none twice
    const [r1, r2] = await Promise.all([call(retention.POST, { token: a.token }), call(retention.POST, { token: a.token })]);
    expect(r1.json.anonymized + r2.json.anonymized).toBe(30);
    expect(await prisma.auditLog.count({ where: { organizationId: a.org.id, action: 'lead.anonymize' } })).toBe(30);
    expect(await prisma.lead.count({ where: { organizationId: a.org.id, anonymizedAt: { not: null } } })).toBe(30);
    // 其他组织不受影响，也看不到本组织的设置 / the other tenant is untouched and keeps its own settings
    expect(await prisma.lead.count({ where: { organizationId: b.org.id, anonymizedAt: { not: null } } })).toBe(0);
    expect((await call(privacy.GET, { token: b.token })).json).toMatchObject({ leadRetentionDays: null, due: 0 });
    expect(await prisma.emailOutbox.count()).toBe(0);
  });
});
