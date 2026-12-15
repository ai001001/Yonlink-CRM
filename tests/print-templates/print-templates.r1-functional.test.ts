/**
 * 打印模板 第一轮：功能测试（新建、修改、删除与审计；默认模板唯一且设新默认时取消旧默认；名称在同类文档内不区分大小写
 * 唯一、不同类文档可同名；输入校验：主题色格式、长度、多余字段、修改时不能改文档类型；每类最多 10 个；所有登录用户可读，
 * 只有 printtemplate.manage 可维护；组织隔离；未登录 401）。
 * Print templates round 1: functional tests (create, update, delete with audit; a single default, setting a new one
 * clears the old; names unique case-insensitively per type, the same name allowed across types; input checks: colour
 * format, lengths, extra fields, the type cannot change; at most 10 per type; everyone signed in may read, only
 * printtemplate.manage may maintain; tenant isolation; 401 when signed out).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as one from '@/app/api/print-templates/[id]/route';
import * as route from '@/app/api/print-templates/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const create = (body: object, token = a.token) => call(route.POST, { token, body: { docType: 'QUOTE', ...body } });
const list = (docType?: string, token = a.token) => call(route.GET, { token, query: docType ? { docType } : {} });
const patch = (id: string, body: object, token = a.token) => call(one.PATCH, { token, params: { id }, body, method: 'PATCH' });
const del = (id: string, token = a.token) => call(one.DELETE, { token, params: { id }, method: 'DELETE' });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('print templates R1', () => {
  it('增删改、默认与审计 / CRUD, default and audit', async () => {
    const r = await create({ name: '标准', title: '报价', header: '地址：某路 1 号\n电话：1', footer: '30 天付款', accentColor: '#0F766E', showSignature: true, isDefault: true });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ docType: 'QUOTE', name: '标准', isDefault: true, title: '报价', header: '地址：某路 1 号\n电话：1', accentColor: '#0F766E', showSignature: true, showNotes: true });
    // 默认值 / defaults
    const plain = (await create({ name: '简洁' })).json;
    expect(plain).toMatchObject({ isDefault: false, title: null, header: null, footer: null, accentColor: '#1677ff', showSignature: false, showNotes: true });
    // 设新默认：旧默认被取消 / a new default clears the old one
    expect((await patch(plain.id, { isDefault: true })).json.isDefault).toBe(true);
    const rows = (await list('QUOTE')).json as { name: string; isDefault: boolean }[];
    expect(rows.map((x) => [x.name, x.isDefault])).toEqual([['简洁', true], ['标准', false]]);
    // 发票不受影响 / invoices unaffected
    const inv = (await create({ docType: 'INVOICE', name: '标准', isDefault: true })).json;
    expect(inv.isDefault).toBe(true);
    expect((await list('QUOTE')).json.filter((x: { isDefault: boolean }) => x.isDefault)).toHaveLength(1);
    expect((await list()).json).toHaveLength(3);
    // 修改与清空 / update and clear
    expect((await patch(r.json.id, { title: null, footer: '' })).json).toMatchObject({ title: null, footer: null });
    // 删除 / delete
    expect((await del(plain.id)).status).toBe(204);
    expect((await list('QUOTE')).json.some((x: { isDefault: boolean }) => x.isDefault)).toBe(false);
    expect((await del(plain.id)).status).toBe(404);
    const actions = (await prisma.auditLog.findMany({ where: { entityType: 'printtemplate' }, orderBy: { createdAt: 'asc' } })).map((x) => x.action);
    expect(actions).toEqual(['printtemplate.create', 'printtemplate.create', 'printtemplate.update', 'printtemplate.create', 'printtemplate.update', 'printtemplate.delete']);
  });

  it('校验与限制 / validation and limits', async () => {
    const r = (await create({ name: 'Std' })).json;
    expect((await create({ name: 'std' })).json.error.details).toEqual({ name: ['taken'] });
    expect((await create({ name: ' 新 ' })).json.name).toBe('新');
    for (const body of [
      { name: '' },
      { name: '色', accentColor: 'red' },
      { name: '色', accentColor: '#12345' },
      { name: '色', accentColor: '#1234567' },
      { name: '长', title: 'x'.repeat(61) },
      { name: '长', header: 'x'.repeat(1001) },
      { name: '长', footer: 'x'.repeat(3001) },
      { name: 'x'.repeat(101) },
      { name: '多', html: '<b>' },
      { name: '类', docType: 'ORDER' },
    ]) expect((await create(body)).status).toBe(400);
    expect((await patch(r.id, { docType: 'INVOICE' })).status).toBe(400);
    expect((await patch(r.id, { name: '新' })).json.error.details).toEqual({ name: ['taken'] });
    // 每类最多 10 个 / at most 10 per type
    for (let i = 0; i < 8; i++) await create({ name: `T${i}` });
    expect((await create({ name: '第 11 个' })).json.error.details).toEqual({ templates: ['limit'] });
    expect((await create({ docType: 'INVOICE', name: '发票可以' })).status).toBe(201);
  });

  it('权限与隔离 / permissions and isolation', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const mgr = await addUser(a.org.id, 'MANAGER', 'mgr');
    const r = (await create({ name: '标准', isDefault: true })).json;
    expect((await list('QUOTE', rep.token)).json.map((x: { id: string }) => x.id)).toEqual([r.id]);
    expect((await create({ name: '销售的' }, rep.token)).status).toBe(403);
    expect((await patch(r.id, { name: '改' }, rep.token)).status).toBe(403);
    expect((await del(r.id, rep.token)).status).toBe(403);
    expect((await create({ name: '经理的' }, mgr.token)).status).toBe(201);
    const b = await createTenant('B');
    expect((await list(undefined, b.token)).json).toEqual([]);
    expect((await patch(r.id, { name: '跨' }, b.token)).status).toBe(404);
    expect((await del(r.id, b.token)).status).toBe(404);
    expect((await call(route.GET, {})).status).toBe(401);
  });
});
