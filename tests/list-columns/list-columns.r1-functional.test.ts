/**
 * 列表列设置 第一轮：功能测试（接口：默认为空、保存与覆盖、恢复默认、按人与按组织隔离、输入校验、未登录 401；
 * 应用规则：按设置排序与隐藏、名称列在前与操作列在后固定、设置中没有的新列追加并显示、字段权限隐藏的列保持隐藏）。
 * List column settings round 1: functional tests (API: empty by default, save and overwrite, reset, per-user and
 * per-tenant isolation, input checks, 401 when signed out; applying: order and hide by the settings, name first and
 * actions last, new columns appended and shown, field-security hidden columns stay hidden).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as route from '@/app/api/list-columns/route';
import { applyColumnPrefs } from '@/components/ColumnSettings';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const get = (list: string, token = a.token) => call(route.GET, { token, query: { list } });
const put = (body: object, token = a.token) => call(route.PUT, { token, body, method: 'PUT' });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('list columns R1', () => {
  it('接口 / API', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    expect((await get('leads')).json).toEqual({ list: 'leads', columns: null });
    const cols = [{ key: 'common.owner', visible: true }, { key: 'leads.company', visible: false }];
    expect((await put({ list: 'leads', columns: cols })).json).toEqual({ list: 'leads', columns: cols });
    // 覆盖保存 / overwrite
    const next = [{ key: 'leads.company', visible: true }];
    expect((await put({ list: 'leads', columns: next })).json.columns).toEqual(next);
    // 按人、按列表、按组织隔离 / per user, per list, per tenant
    expect((await get('leads', rep.token)).json.columns).toBeNull();
    expect((await get('deals')).json.columns).toBeNull();
    const b = await createTenant('B');
    expect((await get('leads', b.token)).json.columns).toBeNull();
    // 恢复默认 / reset
    expect((await call(route.DELETE, { token: a.token, query: { list: 'leads' }, method: 'DELETE' })).status).toBe(204);
    expect((await get('leads')).json.columns).toBeNull();
    // 校验 / validation
    for (const body of [
      { list: 'contacts', columns: next },
      { list: 'leads', columns: [] },
      { list: 'leads', columns: [{ key: 'a', visible: true }, { key: 'a', visible: false }] },
      { list: 'leads', columns: [{ key: '1bad', visible: true }] },
      { list: 'leads', columns: [{ key: 'x'.repeat(61), visible: true }] },
      { list: 'leads', columns: Array.from({ length: 31 }, (_, i) => ({ key: `k${i}`, visible: true })) },
      { list: 'leads', columns: next, userId: rep.user.id },
    ]) expect((await put(body)).status).toBe(400);
    expect((await call(route.GET, { query: { list: 'leads' } })).status).toBe(401);
  });

  it('应用规则 / applying the settings', () => {
    const cols = [{ key: 'leads.name' }, { key: 'leads.company' }, { key: 'leads.source' }, { key: 'common.owner' }, { key: 'leads.phone', hidden: true }, { key: 'common.actions' }];
    expect(applyColumnPrefs(cols, null)).toEqual(cols);
    const out = applyColumnPrefs(cols, [{ key: 'common.owner', visible: true }, { key: 'leads.company', visible: false }, { key: 'leads.name', visible: false }, { key: 'common.actions', visible: false }]);
    // 名称在前、操作在后且固定显示；按设置排序；未出现在设置中的列（来源、电话）追加在后；电话仍被字段权限隐藏
    // name first, actions last and always shown; ordered by the settings; source and phone appended; phone stays hidden
    expect(out.map((c) => [c.key, !!(c as { hidden?: boolean }).hidden])).toEqual([
      ['leads.name', false],
      ['common.owner', false],
      ['leads.company', true],
      ['leads.source', false],
      ['leads.phone', true],
      ['common.actions', false],
    ]);
  });
});
