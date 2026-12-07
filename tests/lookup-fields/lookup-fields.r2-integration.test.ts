/**
 * 查找字段 第二轮：集成测试（单条共享后可以关联并解析名称，取消后名称隐藏；字段权限隐藏查找字段；布局规则可按查找字段
 * 是否为空要求其他字段；导入的可选字段不含查找字段；演示数据的查找值都指向同一客户的联系人）。
 * Lookup fields round 2: integration tests (a manual share lets a user link and resolve the record, and removing it
 * hides the name again; field permissions hide lookups; layout rules can require fields when a lookup is filled;
 * import fields exclude lookups; demo lookup values point to contacts of the deal's own account).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as fields from '@/app/api/custom-fields/route';
import * as dealImportAnalyze from '@/app/api/deals/import/analyze/route';
import * as dealItem from '@/app/api/deals/[id]/route';
import * as deals from '@/app/api/deals/route';
import * as fieldPerms from '@/app/api/field-permissions/route';
import * as layoutRules from '@/app/api/layout-rules/route';
import * as lookup from '@/app/api/lookup/route';
import * as shareItem from '@/app/api/record-shares/[id]/route';
import * as shares from '@/app/api/record-shares/route';
import { prisma } from '@/server/db';
import { seedDemo } from '../../prisma/seed-demo';
import { DEMO_LOOKUP_FIELD, DEMO_ORG_NAME } from '../../prisma/demo-data';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const details = (r: { json: { error?: { details?: unknown } } }) => r.json.error?.details;

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('lookup fields R2 sharing, permissions and rules', () => {
  it('共享、字段权限、布局规则与导入 / sharing, field permissions, layout rules and import', async () => {
    const f = (await call(fields.POST, { token: a.token, body: { entity: 'DEAL', label: '介绍客户', type: 'LOOKUP', lookupEntity: 'ACCOUNT' } })).json;
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const other = await addUser(a.org.id, 'SALES', 'other');
    const theirs = (await call(accounts.POST, { token: a.token, body: { name: '别人的客户', ownerId: other.user.id } })).json;
    const mine = (await call(accounts.POST, { token: rep.token, body: { name: '自己的客户' } })).json;
    const mk = (custom: object) => call(deals.POST, { token: rep.token, body: { name: '商机', accountId: mine.id, custom } });
    expect(details(await mk({ [f.key]: theirs.id }))).toEqual({ [`custom.${f.key}`]: ['lookup_not_found'] });
    // 单条共享后可以关联并看到名称 / after a manual share the rep can link it and see its name
    const s = (await call(shares.POST, { token: a.token, body: { entity: 'ACCOUNT', recordId: theirs.id, userId: rep.user.id, access: 'READ' } })).json;
    const d = await mk({ [f.key]: theirs.id });
    expect(d.status).toBe(201);
    expect((await call(lookup.GET, { token: rep.token, query: { entity: 'ACCOUNT', ids: theirs.id } })).json.names).toEqual({ [theirs.id]: '别人的客户' });
    await call(shareItem.DELETE, { token: a.token, params: { id: s.id }, method: 'DELETE' });
    expect((await call(lookup.GET, { token: rep.token, query: { entity: 'ACCOUNT', ids: theirs.id } })).json.names).toEqual({});

    // 字段权限：隐藏查找字段时详情不返回该值，也不能写入 / field permissions: hidden lookups are neither returned nor writable
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'DEAL', role: 'SALES', rules: { [`custom.${f.key}`]: 'HIDDEN' } }, method: 'PUT' });
    const seen = (await call(dealItem.GET, { token: rep.token, params: { id: d.json.id } })).json;
    expect(seen.custom).toEqual({});
    expect((await call(dealItem.PATCH, { token: rep.token, params: { id: d.json.id }, body: { custom: { [f.key]: mine.id } }, method: 'PATCH' })).status).toBe(403);
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'DEAL', role: 'SALES', rules: {} }, method: 'PUT' });

    // 布局规则：查找字段有值时描述必填 / layout rule: description required when the lookup is filled
    const rule = await call(layoutRules.POST, {
      token: a.token,
      body: { entity: 'DEAL', name: '有介绍客户写说明', conditions: [{ field: `custom.${f.key}`, op: 'NOT_EMPTY' }], requireFields: ['description'] },
    });
    expect(rule.status).toBe(201);
    expect(details(await call(deals.POST, { token: a.token, body: { name: '规则商机', accountId: mine.id, custom: { [f.key]: mine.id } } }))).toMatchObject({ description: expect.any(Array) });
    expect((await call(deals.POST, { token: a.token, body: { name: '规则商机', accountId: mine.id } })).status).toBe(201);

    // 导入：查找字段不在可选字段中 / import: lookups are not mappable
    const an = (await call(dealImportAnalyze.POST, { token: a.token, body: { csv: '商机名称,介绍客户\nx,y' } })).json;
    expect(an.fields.map((x: { key: string }) => x.key)).not.toContain(`custom.${f.key}`);
  });
});

describe('lookup fields R2 demo data', () => {
  it('演示查找值指向同一客户的联系人 / demo lookups point to contacts of the same account', async () => {
    await seedDemo({ reset: true });
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const def = await prisma.customField.findFirstOrThrow({ where: { organizationId: org.id, label: DEMO_LOOKUP_FIELD.label } });
    expect(def).toMatchObject({ type: 'LOOKUP', lookupEntity: 'CONTACT', entity: 'DEAL' });
    const list = await prisma.deal.findMany({ where: { organizationId: org.id }, select: { accountId: true, custom: true } });
    const linked = list.filter((d) => typeof (d.custom as Record<string, unknown>)[def.key] === 'string');
    expect(linked.length).toBeGreaterThan(0);
    for (const d of linked) {
      const c = await prisma.contact.findUniqueOrThrow({ where: { id: (d.custom as Record<string, string>)[def.key] } });
      expect(c.accountId).toBe(d.accountId);
    }
  });
});
