/**
 * 查找字段的相关列表 第二轮：集成测试（单条共享后相关列表出现该记录，取消后消失；商机关联商机；演示数据中联系人的相关
 * 列表列出把其作为“技术对接人”的商机）。
 * Lookup related lists round 2: integration tests (a manual share adds the record to the list and removing it takes it
 * out; deals linking deals; demo contacts list the deals using them as technical contact).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as fields from '@/app/api/custom-fields/route';
import * as deals from '@/app/api/deals/route';
import * as related from '@/app/api/lookup/related/route';
import * as shareItem from '@/app/api/record-shares/[id]/route';
import * as shares from '@/app/api/record-shares/route';
import { prisma } from '@/server/db';
import { lookupRelated } from '@/server/modules/lookups';
import { seedDemo } from '../../prisma/seed-demo';
import { DEMO_LOOKUP_FIELD, DEMO_ORG_NAME } from '../../prisma/demo-data';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('lookup related R2', () => {
  it('共享与商机关联商机 / sharing and deals linking deals', async () => {
    const f = (await call(fields.POST, { token: a.token, body: { entity: 'DEAL', label: '前序商机', type: 'LOOKUP', lookupEntity: 'DEAL' } })).json;
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const repAcc = (await call(accounts.POST, { token: rep.token, body: { name: '销售客户' } })).json;
    const target = (await call(deals.POST, { token: rep.token, body: { name: '一期', accountId: repAcc.id } })).json;
    const adminAcc = (await call(accounts.POST, { token: a.token, body: { name: '管理员客户' } })).json;
    const follow = (await call(deals.POST, { token: a.token, body: { name: '二期', accountId: adminAcc.id, custom: { [f.key]: target.id } } })).json;
    const list = async () => (await call(related.GET, { token: rep.token, query: { entity: 'DEAL', id: target.id } })).json.groups as { items: { name: string }[] }[];
    expect(await list()).toEqual([]);
    const s = (await call(shares.POST, { token: a.token, body: { entity: 'DEAL', recordId: follow.id, userId: rep.user.id, access: 'READ' } })).json;
    expect((await list()).map((g) => g.items.map((x) => x.name))).toEqual([['二期']]);
    await call(shareItem.DELETE, { token: a.token, params: { id: s.id }, method: 'DELETE' });
    expect(await list()).toEqual([]);
  });

  it('演示数据：联系人被商机作为技术对接人 / demo: contacts used as technical contacts', async () => {
    await seedDemo({ reset: true });
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const admin = await prisma.user.findFirstOrThrow({ where: { organizationId: org.id, role: 'ADMIN' } });
    const def = await prisma.customField.findFirstOrThrow({ where: { organizationId: org.id, label: DEMO_LOOKUP_FIELD.label } });
    const deal = (await prisma.deal.findMany({ where: { organizationId: org.id }, select: { custom: true } })).find((d) => typeof (d.custom as Record<string, unknown>)[def.key] === 'string')!;
    const contactId = (deal.custom as Record<string, string>)[def.key]!;
    const expected = (await prisma.deal.findMany({ where: { organizationId: org.id }, select: { custom: true } })).filter((d) => (d.custom as Record<string, unknown>)[def.key] === contactId).length;
    const ctx = { userId: admin.id, organizationId: org.id, role: 'ADMIN' as const, permissions: undefined, access: undefined } as unknown as Parameters<typeof lookupRelated>[0];
    const r = await lookupRelated(ctx, 'CONTACT', contactId);
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0]).toMatchObject({ field: { label: DEMO_LOOKUP_FIELD.label, entity: 'DEAL' }, total: expected });
  });
});
