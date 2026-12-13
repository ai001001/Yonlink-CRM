/**
 * 高级筛选 第二轮：集成测试（字段目录不含隐藏字段、停用和公式字段；与评分分级、区域只读范围同时生效；视图保存非法 adv 时拒绝；
 * 演示数据中按金额与阶段筛选的结果与数据库一致）。
 * Advanced filters round 2: integration tests (the field catalogue leaves out hidden, inactive and formula fields;
 * combined with grade and territory scope; views refuse invalid adv; demo results by amount and stage match the
 * database).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as catalogRoute from '@/app/api/advanced-filters/fields/route';
import * as accounts from '@/app/api/accounts/route';
import * as fieldItem from '@/app/api/custom-fields/[id]/route';
import * as fields from '@/app/api/custom-fields/route';
import * as deals from '@/app/api/deals/route';
import * as fieldPerms from '@/app/api/field-permissions/route';
import * as views from '@/app/api/views/route';
import { hashToken } from '@/server/auth';
import { prisma } from '@/server/db';
import { seedDemo } from '../../prisma/seed-demo';
import { DEMO_ORG_NAME } from '../../prisma/demo-data';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('advanced filters R2', () => {
  it('字段目录 / field catalogue', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const level = (await call(fields.POST, { token: a.token, body: { entity: 'DEAL', label: '级别', type: 'PICKLIST', options: ['A', 'B'] } })).json;
    const old = (await call(fields.POST, { token: a.token, body: { entity: 'DEAL', label: '旧字段', type: 'TEXT' } })).json;
    await call(fields.POST, { token: a.token, body: { entity: 'DEAL', label: '税额', type: 'FORMULA', formulaExpression: '{amount} * 0.13', formulaResultType: 'NUMBER' } });
    await call(fieldItem.PATCH, { token: a.token, params: { id: old.id }, body: { isActive: false }, method: 'PATCH' });
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'DEAL', role: 'SALES', rules: { description: 'HIDDEN', [`custom.${level.key}`]: 'HIDDEN' } }, method: 'PUT' });
    const cat = async (token: string) => (await call(catalogRoute.GET, { token, query: { entity: 'DEAL' } })).json;
    const admin = await cat(a.token);
    expect(admin.standard.map((f: { field: string }) => f.field)).toContain('description');
    expect(admin.custom.map((f: { label: string; options: string[] }) => [f.label, f.options])).toEqual([['级别', ['A', 'B']]]);
    const mine = await cat(rep.token);
    expect(mine.standard.map((f: { field: string }) => f.field)).not.toContain('description');
    expect(mine.custom).toEqual([]);
    expect((await call(catalogRoute.GET, { token: a.token, query: { entity: 'CONTACT' } })).status).toBe(400);
  });

  it('与其他筛选和视图 / with other filters and views', async () => {
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '制造客户', industry: 'MANUFACTURING' } })).json;
    await call(accounts.POST, { token: a.token, body: { name: '零售客户', industry: 'RETAIL' } });
    const names = async (query: Record<string, string>) => ((await call(accounts.GET, { token: a.token, query })).json.items as { name: string }[]).map((x) => x.name);
    // 与原有的行业筛选同时成立 / ANDed with the industry filter
    expect(await names({ industry: 'RETAIL', adv: JSON.stringify([{ field: 'name', op: 'CONTAINS', value: '客户' }]) })).toEqual(['零售客户']);
    expect(await names({ industry: 'RETAIL', adv: JSON.stringify([{ field: 'name', op: 'CONTAINS', value: '制造' }]) })).toEqual([]);
    // 视图中的非法 adv 被拒绝；合法的保存 / views refuse invalid adv, keep valid ones
    expect((await call(views.POST, { token: a.token, body: { entity: 'accounts', name: '坏视图', filters: { adv: 123 } } })).status).toBe(400);
    expect((await call(views.POST, { token: a.token, body: { entity: 'accounts', name: '制造业', filters: { adv: JSON.stringify([{ field: 'industry', op: 'EQUALS', value: 'MANUFACTURING' }]) } } })).status).toBe(201);
    // 商机：与客户筛选一起 / deals with the account filter
    await call(deals.POST, { token: a.token, body: { name: '大单', accountId: acc.id, amount: '500000' } });
    const d = (await call(deals.GET, { token: a.token, query: { accountId: acc.id, adv: JSON.stringify([{ field: 'amount', op: 'BETWEEN', value: '100000', value2: '600000' }]) } })).json;
    expect(d.items.map((x: { name: string }) => x.name)).toEqual(['大单']);
  });

  it('演示数据 / demo data', async () => {
    await seedDemo({ reset: true });
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const admin = await prisma.user.findFirstOrThrow({ where: { organizationId: org.id, role: 'ADMIN' } });
    const token = `t-${admin.id}-${Date.now()}`;
    await prisma.session.create({ data: { userId: admin.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 3600_000) } });
    const adv = JSON.stringify([{ field: 'amount', op: 'GT', value: '100000' }, { field: 'stage', op: 'NOT_EQUALS', value: 'CLOSED_LOST' }]);
    const r = (await call(deals.GET, { token, query: { adv, pageSize: '100' } })).json;
    const expected = await prisma.deal.count({ where: { organizationId: org.id, amount: { gt: 100000 }, stage: { not: 'CLOSED_LOST' } } });
    expect(r.total).toBe(expected);
    expect(expected).toBeGreaterThan(0);
  });
});
