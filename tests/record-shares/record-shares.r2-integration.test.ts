/**
 * 单条记录共享 第二轮：集成测试（全局搜索、时间线、附件下载与上传按共享生效，只读不能上传；工作台统计不含共享的记录；
 * 字段权限对共享的记录照常生效；身份信息返回可编辑的共享记录；区域只读范围与单条共享同时生效；取消后立即失去访问；
 * 并发共享同一用户只成功一次；跨组织不能读取或修改共享；共享记录导入“更新”时按读写共享判断）。
 * Manual record sharing round 2: integration tests (global search, timeline and attachments follow shares, read-only
 * cannot upload; dashboard figures exclude shared records; field permissions still apply; /me lists editable shared
 * records; territory scope and manual shares combine; removal takes effect at once; concurrent shares to one user
 * succeed once; tenants cannot read or change shares; import "update" honours read/write shares).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as me from '@/app/api/auth/me/route';
import * as dashboard from '@/app/api/dashboard/route';
import * as dealItem from '@/app/api/deals/[id]/route';
import * as deals from '@/app/api/deals/route';
import * as accounts from '@/app/api/accounts/route';
import * as fieldPerms from '@/app/api/field-permissions/route';
import * as leadImport from '@/app/api/leads/import/route';
import * as leadItem from '@/app/api/leads/[id]/route';
import * as leads from '@/app/api/leads/route';
import * as shareItem from '@/app/api/record-shares/[id]/route';
import * as shares from '@/app/api/record-shares/route';
import * as search from '@/app/api/search/route';
import * as timeline from '@/app/api/timeline/route';
import { readableAccounts } from '@/server/modules/territory-rules';
import type { AuthContext } from '@/server/auth';
import { addUser, call, createTenant, resetDb } from '../helpers';
import { upload } from '../attachments/files';

let a: Awaited<ReturnType<typeof createTenant>>;
let rep1: Awaited<ReturnType<typeof addUser>>;
let rep2: Awaited<ReturnType<typeof addUser>>;
const share = (body: object, token = rep1.token) => call(shares.POST, { token, body: { entity: 'LEAD', access: 'READ', ...body } });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
  rep1 = await addUser(a.org.id, 'SALES', 'rep1');
  rep2 = await addUser(a.org.id, 'SALES', 'rep2');
});

describe('record shares R2 read paths, permissions and reports', () => {
  it('搜索、时间线、附件、统计、字段权限与身份信息 / search, timeline, attachments, figures, field permissions, /me', async () => {
    const lead = (await call(leads.POST, { token: rep1.token, body: { name: '星河共享线索', phone: '13800000000' } })).json;
    const acc = (await call(accounts.POST, { token: rep1.token, body: { name: '星河客户' } })).json;
    const deal = (await call(deals.POST, { token: rep1.token, body: { name: '星河商机', accountId: acc.id } })).json;
    await upload(rep1.token, { leadId: lead.id }, '纪要.txt', '内容');
    const find = async () => (await call(search.GET, { token: rep2.token, query: { q: '星河' } })).json;
    expect((await find()).leads).toEqual([]);

    const s = (await share({ recordId: lead.id, userId: rep2.user.id })).json;
    const sd = (await share({ entity: 'DEAL', recordId: deal.id, userId: rep2.user.id, access: 'READ_WRITE' })).json;
    // 全局搜索与时间线 / global search and timeline
    expect((await find()).leads.map((x: { id: string }) => x.id)).toEqual([lead.id]);
    expect((await find()).deals.map((x: { id: string }) => x.id)).toEqual([deal.id]);
    expect((await call(timeline.GET, { token: rep2.token, query: { entity: 'lead', id: lead.id } })).status).toBe(200);
    // 附件：只读可看，读写可上传 / attachments: read-only views, read/write uploads
    expect((await upload(rep2.token, { leadId: lead.id }, 'x.txt', 'x')).status).toBe(403);
    expect((await upload(rep2.token, { dealId: deal.id }, 'y.txt', 'y')).status).toBe(201);
    // 工作台统计不含共享的记录 / dashboard figures exclude shared records
    expect((await call(dashboard.GET, { token: rep2.token })).json.counts).toEqual({ accounts: 0, leads: 0, deals: 0 });
    // 字段权限照常：隐藏的电话不返回 / field permissions still apply
    await call(fieldPerms.PUT, { token: a.token, body: { entity: 'LEAD', role: 'SALES', rules: { phone: 'HIDDEN' } }, method: 'PUT' });
    const seen = (await call(leadItem.GET, { token: rep2.token, params: { id: lead.id } })).json;
    expect(seen.name).toBe('星河共享线索');
    expect('phone' in seen).toBe(false);
    // 身份信息：可编辑的共享记录 / /me lists editable shared records
    expect((await call(me.GET, { token: rep2.token })).json.access.writableRecords).toEqual({ LEAD: [], DEAL: [deal.id] });
    // 取消后立即失去访问 / removal takes effect at once
    await call(shareItem.DELETE, { token: rep1.token, params: { id: sd.id }, method: 'DELETE' });
    expect((await call(dealItem.PATCH, { token: rep2.token, params: { id: deal.id }, body: { name: '改' }, method: 'PATCH' })).status).toBe(404);
    expect((await call(me.GET, { token: rep2.token })).json.access.writableRecords).toEqual({ LEAD: [] });
    expect((await find()).deals).toEqual([]);
    expect(s.access).toBe('READ');
  });

  it('区域范围与单条共享同时生效 / territory scope and manual shares combine', () => {
    const ctx = {
      userId: 'u',
      organizationId: 'o',
      role: 'SALES',
      permissions: ['record.update.own'],
      access: { owners: ['u'], shared: {}, records: { ACCOUNT: { read: ['acc-1'], write: [] } } },
    } as unknown as AuthContext;
    expect(readableAccounts(ctx, ['t1'])).toEqual({ organizationId: 'o', OR: [{ ownerId: 'u' }, { id: { in: ['acc-1'] } }, { territoryId: { in: ['t1'] } }] });
    expect(readableAccounts(ctx, [])).toEqual({ organizationId: 'o', AND: [{ OR: [{ ownerId: 'u' }, { id: { in: ['acc-1'] } }] }] });
    const plain = { ...ctx, access: { owners: ['u'], shared: {} } } as unknown as AuthContext;
    expect(readableAccounts(plain, [])).toEqual({ organizationId: 'o', ownerId: 'u' });
  });
});

describe('record shares R2 concurrency, tenants and import', () => {
  it('并发、跨组织与导入更新 / concurrency, tenants and import updates', async () => {
    const lead = (await call(leads.POST, { token: rep1.token, body: { name: '导入线索', email: 'imp@example.com' } })).json;
    // 并发共享同一用户：只成功一次 / concurrent shares to one user succeed once
    const both = await Promise.all([share({ recordId: lead.id, userId: rep2.user.id }), share({ recordId: lead.id, userId: rep2.user.id })]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    const s = both.find((r) => r.status === 201)!.json;

    // 跨组织 / tenants
    const b = await createTenant('B');
    expect((await call(shares.GET, { token: b.token, query: { entity: 'LEAD', recordId: lead.id } })).status).toBe(404);
    expect((await call(shareItem.PATCH, { token: b.token, params: { id: s.id }, body: { access: 'READ_WRITE' }, method: 'PATCH' })).status).toBe(404);
    expect((await call(shareItem.DELETE, { token: b.token, params: { id: s.id }, method: 'DELETE' })).status).toBe(404);

    // 导入“更新”：只读共享不能更新，读写共享可以 / import "update": read-only cannot, read/write can
    const csv = '姓名,邮箱,公司\n导入线索,imp@example.com,新公司';
    const dry = (await call(leadImport.POST, { token: rep2.token, body: { csv, duplicates: 'update', dryRun: true } })).json;
    expect(dry.errors).toEqual([{ row: 2, field: 'email', reason: 'record_not_editable' }]);
    await call(shareItem.PATCH, { token: rep1.token, params: { id: s.id }, body: { access: 'READ_WRITE' }, method: 'PATCH' });
    const r = (await call(leadImport.POST, { token: rep2.token, body: { csv, duplicates: 'update', dryRun: false } })).json;
    expect(r).toMatchObject({ updated: 1, errors: [] });
    expect((await call(leadItem.GET, { token: rep1.token, params: { id: lead.id } })).json.company).toBe('新公司');
  });
});
