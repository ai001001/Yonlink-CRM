/**
 * 查找字段的相关列表 第一轮：功能测试（按字段分组、计数与每组 20 条上限；只含可见记录；查找字段被隐藏或停用时不显示该组；
 * 被关联的记录看不到或属于其他组织时 404；没有关联时为空；关联记录删除后消失）。
 * Lookup related lists round 1: functional tests (grouping by field, counts and the 20-per-group cap; visible records
 * only; hidden or inactive lookups leave their group out; invisible or other-tenant records are 404; empty without
 * links; deleted linking records disappear).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accountContacts from '@/app/api/accounts/[id]/contacts/route';
import * as accounts from '@/app/api/accounts/route';
import * as fieldItem from '@/app/api/custom-fields/[id]/route';
import * as fields from '@/app/api/custom-fields/route';
import * as dealItem from '@/app/api/deals/[id]/route';
import * as deals from '@/app/api/deals/route';
import * as fieldPerms from '@/app/api/field-permissions/route';
import * as leads from '@/app/api/leads/route';
import * as related from '@/app/api/lookup/related/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const newLookup = (entity: string, label: string) => call(fields.POST, { token: a.token, body: { entity, label, type: 'LOOKUP', lookupEntity: 'ACCOUNT' } }).then((r) => r.json as { id: string; key: string });
const get = (id: string, token = a.token) => call(related.GET, { token, query: { entity: 'ACCOUNT', id } });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('lookup related R1', () => {
  it('分组、计数、上限、可见范围与字段状态 / groups, counts, cap, visibility and field state', async () => {
    const dealRef = await newLookup('DEAL', '介绍客户');
    const leadRef = await newLookup('LEAD', '来源客户');
    const contactRef = await newLookup('CONTACT', '原单位');
    const target = (await call(accounts.POST, { token: a.token, body: { name: '目标客户' } })).json;
    const other = (await call(accounts.POST, { token: a.token, body: { name: '其他客户' } })).json;
    expect((await get(target.id)).json).toEqual({ groups: [], limit: 20 });

    // 22 个商机、1 个线索、1 个联系人关联目标客户 / 22 deals, a lead and a contact link the target
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    for (let i = 0; i < 22; i++) {
      await call(deals.POST, { token: a.token, body: { name: `商机${String(i).padStart(2, '0')}`, accountId: other.id, ownerId: i === 0 ? rep.user.id : a.user.id, custom: { [dealRef.key]: target.id } } });
    }
    await call(deals.POST, { token: a.token, body: { name: '无关联商机', accountId: other.id } });
    await call(leads.POST, { token: a.token, body: { name: '关联线索', custom: { [leadRef.key]: target.id } } });
    const c = (await call(accountContacts.POST, { token: a.token, params: { id: other.id }, body: { name: '关联联系人', custom: { [contactRef.key]: target.id } } })).json;
    expect(c.custom).toEqual({ [contactRef.key]: target.id });

    const r = (await get(target.id)).json;
    expect(r.groups.map((g: { field: { label: string; entity: string }; total: number; items: unknown[] }) => [g.field.entity, g.field.label, g.total, g.items.length])).toEqual([
      ['LEAD', '来源客户', 1, 1],
      ['CONTACT', '原单位', 1, 1],
      ['DEAL', '介绍客户', 22, 20],
    ]);
    // 最新在前 / newest first
    expect(r.groups[2].items[0].name).toBe('商机21');

    // 销售：只看到自己的那条商机；客户本身须可见 / a rep sees only their deal; the target must be visible
    expect((await get(target.id, rep.token)).status).toBe(404);
    const repAcc = (await call(accounts.POST, { token: rep.token, body: { name: '销售的客户' } })).json;
    await call(deals.POST, { token: rep.token, body: { name: '销售商机', accountId: repAcc.id, custom: { [dealRef.key]: repAcc.id } } });
    await call(deals.POST, { token: a.token, body: { name: '管理员商机', accountId: other.id, custom: { [dealRef.key]: repAcc.id } } });
    const mine = (await get(repAcc.id, rep.token)).json;
    expect(mine.groups.map((g: { items: { name: string }[]; total: number }) => [g.total, g.items.map((x) => x.name)])).toEqual([[1, ['销售商机']]]);

    // 字段被隐藏或停用：该组不显示 / hidden or inactive lookups leave their group out
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'DEAL', role: 'SALES', rules: { [`custom.${dealRef.key}`]: 'HIDDEN' } }, method: 'PUT' });
    expect((await get(repAcc.id, rep.token)).json.groups).toEqual([]);
    await call(fieldItem.PATCH, { token: a.token, params: { id: leadRef.id }, body: { isActive: false }, method: 'PATCH' });
    expect((await get(target.id)).json.groups.map((g: { field: { label: string } }) => g.field.label)).toEqual(['原单位', '介绍客户']);

    // 关联记录删除后消失 / deleted linking records disappear
    const first = await prisma.deal.findFirstOrThrow({ where: { name: '商机21' } });
    await call(dealItem.DELETE, { token: a.token, params: { id: first.id }, method: 'DELETE' });
    expect((await get(target.id)).json.groups.find((g: { field: { label: string } }) => g.field.label === '介绍客户').total).toBe(21);

    // 其他组织 404；格式错误 400 / other tenants 404; bad input 400
    const b = await createTenant('B');
    expect((await get(target.id, b.token)).status).toBe(404);
    expect((await call(related.GET, { token: a.token, query: { entity: 'ACCOUNT', id: 'x' } })).status).toBe(400);
  });
});
