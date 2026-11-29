/**
 * 销售管道 第一轮：功能测试（默认管道：首次读取时建立、新建商机自动进入；维护：校验、名称不区分大小写唯一、阶段去重与赢单输单
 * 排在最后、权限、上限、审计；商机：阶段须属于管道、不填阶段取管道第一个进行中阶段、停用管道不能新建、换管道时阶段须兼容、
 * 列表筛选、看板按管道；修改管道：去掉使用中的阶段 409、默认管道不能停用或删除、设为默认、有商机不能删除；数据库兜底）。
 * Sales pipelines round 1: functional tests.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as board from '@/app/api/deals/board/route';
import * as dealItem from '@/app/api/deals/[id]/route';
import * as deals from '@/app/api/deals/route';
import * as pipelineItem from '@/app/api/pipelines/[id]/route';
import * as pipelines from '@/app/api/pipelines/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
let acc: { id: string };
const ALL = ['QUALIFICATION', 'NEEDS_ANALYSIS', 'PROPOSAL', 'NEGOTIATION', 'CLOSED_WON', 'CLOSED_LOST'];
const RENEWAL = ['QUALIFICATION', 'NEGOTIATION', 'CLOSED_WON', 'CLOSED_LOST'];

const list = async (token = a.token) => (await call(pipelines.GET, { token })).json.items as { id: string; name: string; stages: string[]; isDefault: boolean; isActive: boolean; _count: { deals: number } }[];
const newPipeline = (body: object, token = a.token) => call(pipelines.POST, { token, body: { name: '续约', stages: RENEWAL, ...body } });
const patch = (id: string, body: object, token = a.token) => call(pipelineItem.PATCH, { token, params: { id }, body, method: 'PATCH' });
const newDeal = (body: object = {}) => call(deals.POST, { token: a.token, body: { name: '商机', accountId: acc.id, ...body } });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
  acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
});

describe('pipelines R1 maintenance', () => {
  it('默认管道、校验、排序、权限、上限、审计 / default, validation, ordering, permission, cap, audit', async () => {
    const first = await list();
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ name: '标准管道', stages: ALL, isDefault: true, isActive: true });
    expect(await list()).toHaveLength(1);
    // 赢单、输单排在最后 / won and lost go last
    const r = await newPipeline({ stages: ['CLOSED_LOST', 'NEGOTIATION', 'CLOSED_WON', 'QUALIFICATION'] });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ name: '续约', stages: ['NEGOTIATION', 'QUALIFICATION', 'CLOSED_WON', 'CLOSED_LOST'], isDefault: false, isActive: true });
    const bad: [object, string][] = [
      [{ name: ' ' }, 'name'],
      [{ name: '缺输单', stages: ['QUALIFICATION', 'PROPOSAL', 'CLOSED_WON'] }, 'stages'],
      [{ name: '太少', stages: ['CLOSED_WON', 'CLOSED_LOST'] }, 'stages'],
      [{ name: '重复', stages: ['QUALIFICATION', 'QUALIFICATION', 'CLOSED_WON', 'CLOSED_LOST'] }, 'stages'],
      [{ name: '未知', stages: ['QUALIFICATION', 'DREAMING', 'CLOSED_WON', 'CLOSED_LOST'] }, 'stages'],
      [{ name: '多余', isDefault: true }, '_'],
    ];
    for (const [body, key] of bad) {
      const res = await newPipeline(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(Object.keys(res.json.error.details).some((k) => k.startsWith(key)), JSON.stringify(res.json)).toBe(true);
    }
    expect((await newPipeline({ name: ' 续约 ' })).json.error.details).toEqual({ name: ['taken'] });
    expect((await newPipeline({ name: '标准管道' })).json.error.details).toEqual({ name: ['taken'] });
    // 销售、经理不能维护（经理没有自定义字段权限）；所有人可读取 / reps and managers cannot maintain; everyone can read
    for (const role of ['SALES', 'MANAGER'] as const) {
      const u = await addUser(a.org.id, role);
      expect((await newPipeline({ name: '不行' }, u.token)).status).toBe(403);
      expect((await patch(r.json.id, { name: '不行' }, u.token)).status).toBe(403);
      expect(await list(u.token)).toHaveLength(2);
    }
    // 上限 20 / cap of 20
    for (let i = 0; i < 18; i++) expect((await newPipeline({ name: `管道${i}` })).status).toBe(201);
    expect((await newPipeline({ name: '第二十一' })).json.error.details).toEqual({ name: ['limit_reached'] });
    const logs = await prisma.auditLog.findMany({ where: { organizationId: a.org.id, entityType: 'pipeline' } });
    expect(logs).toHaveLength(19);
    expect(logs.every((l) => l.action === 'pipeline.create')).toBe(true);
  });
});

describe('pipelines R1 deals', () => {
  it('商机与管道：阶段、默认值、停用、换管道、筛选、看板 / deals and pipelines: stages, defaults, inactive, moves, filters, board', async () => {
    const std = (await list())[0]!;
    const ren = (await newPipeline({})).json;
    // 不指定管道进入默认管道 / no pipeline → the default
    const d1 = (await newDeal({ name: '默认的' })).json;
    expect(d1).toMatchObject({ pipelineId: std.id, stage: 'QUALIFICATION', pipeline: { id: std.id, name: '标准管道' } });
    // 阶段须属于管道；不填阶段取第一个进行中阶段 / the stage must belong; no stage → the first open stage
    expect((await newDeal({ pipelineId: ren.id, stage: 'PROPOSAL' })).json.error.details).toEqual({ stage: ['not_in_pipeline'] });
    const d2 = (await newDeal({ name: '续约的', pipelineId: ren.id })).json;
    expect(d2).toMatchObject({ pipelineId: ren.id, stage: 'QUALIFICATION' });
    await patch(ren.id, { stages: ['NEGOTIATION', 'QUALIFICATION', 'CLOSED_WON', 'CLOSED_LOST'] });
    expect((await newDeal({ name: '谈判', pipelineId: ren.id })).json.stage).toBe('NEGOTIATION');
    // 修改：阶段须属于当前管道；换管道时阶段须兼容 / edits: stage within the pipeline; moving needs a compatible stage
    expect((await call(dealItem.PATCH, { token: a.token, params: { id: d2.id }, body: { stage: 'PROPOSAL' }, method: 'PATCH' })).json.error.details).toEqual({ stage: ['not_in_pipeline'] });
    await call(dealItem.PATCH, { token: a.token, params: { id: d1.id }, body: { stage: 'PROPOSAL' }, method: 'PATCH' });
    expect((await call(dealItem.PATCH, { token: a.token, params: { id: d1.id }, body: { pipelineId: ren.id }, method: 'PATCH' })).json.error.details).toEqual({ stage: ['not_in_pipeline'] });
    const moved = await call(dealItem.PATCH, { token: a.token, params: { id: d1.id }, body: { pipelineId: ren.id, stage: 'NEGOTIATION' }, method: 'PATCH' });
    expect(moved.json).toMatchObject({ pipelineId: ren.id, stage: 'NEGOTIATION' });
    expect((await call(dealItem.PATCH, { token: a.token, params: { id: d1.id }, body: { pipelineId: '00000000-0000-4000-8000-000000000000' }, method: 'PATCH' })).json.error.details).toEqual({ pipelineId: ['not_found'] });
    // 列表筛选、看板 / list filter and board
    expect((await call(deals.GET, { token: a.token, query: { pipelineId: ren.id } })).json.total).toBe(3);
    expect((await call(deals.GET, { token: a.token, query: { pipelineId: std.id } })).json.total).toBe(0);
    const b = (await call(board.GET, { token: a.token, query: { pipelineId: ren.id } })).json;
    expect(b.pipeline).toEqual({ id: ren.id, name: '续约' });
    expect(b.columns.map((c: { stage: string }) => c.stage)).toEqual(['NEGOTIATION', 'QUALIFICATION', 'CLOSED_WON', 'CLOSED_LOST']);
    expect(b.columns.reduce((n: number, c: { count: number }) => n + c.count, 0)).toBe(3);
    expect((await call(board.GET, { token: a.token })).json.pipeline.id).toBe(std.id);
    // 停用的管道不能新建或转入 / inactive pipelines accept no new or moved deals
    await patch(ren.id, { isActive: false });
    expect((await newDeal({ pipelineId: ren.id })).json.error.details).toEqual({ pipelineId: ['inactive'] });
    const d3 = (await newDeal({ name: '标准' })).json;
    expect((await call(dealItem.PATCH, { token: a.token, params: { id: d3.id }, body: { pipelineId: ren.id }, method: 'PATCH' })).json.error.details).toEqual({ pipelineId: ['inactive'] });
    // 停用管道中的商机仍可修改其他字段 / deals in an inactive pipeline still edit other fields
    expect((await call(dealItem.PATCH, { token: a.token, params: { id: d2.id }, body: { description: '仍可编辑' }, method: 'PATCH' })).status).toBe(200);
  });

  it('修改管道：使用中的阶段、默认管道、删除 / pipeline edits: used stages, the default, deletion', async () => {
    const std = (await list())[0]!;
    const ren = (await newPipeline({ stages: ['QUALIFICATION', 'PROPOSAL', 'NEGOTIATION', 'CLOSED_WON', 'CLOSED_LOST'] })).json;
    await newDeal({ pipelineId: ren.id, stage: 'PROPOSAL' });
    const r = await patch(ren.id, { stages: ['QUALIFICATION', 'CLOSED_WON', 'CLOSED_LOST'] });
    expect(r.status).toBe(409);
    expect(r.json.error.details).toEqual({ stages: ['in_use:PROPOSAL'] });
    expect((await patch(ren.id, { stages: ['QUALIFICATION', 'PROPOSAL', 'CLOSED_WON', 'CLOSED_LOST'], name: '续约二' })).json).toMatchObject({ name: '续约二', stages: ['QUALIFICATION', 'PROPOSAL', 'CLOSED_WON', 'CLOSED_LOST'] });
    // 默认管道：不能停用、不能删除；设为默认后原默认解除 / the default can be neither deactivated nor deleted; making another default switches
    expect((await patch(std.id, { isActive: false })).json.error.details).toEqual({ isActive: ['default'] });
    expect((await call(pipelineItem.DELETE, { token: a.token, params: { id: std.id }, method: 'DELETE' })).json.error.details).toEqual({ pipeline: ['default'] });
    expect((await patch(ren.id, { isDefault: true })).json.isDefault).toBe(true);
    const after = await list();
    expect(after.filter((p) => p.isDefault).map((p) => p.id)).toEqual([ren.id]);
    expect((await newDeal({ name: '新默认' })).json.pipelineId).toBe(ren.id);
    // 有商机不能删除；没有商机可以 / with deals no deletion; without deals it works
    expect((await call(pipelineItem.DELETE, { token: a.token, params: { id: ren.id }, method: 'DELETE' })).status).toBe(409);
    const empty = (await newPipeline({ name: '空的' })).json;
    expect((await call(pipelineItem.DELETE, { token: a.token, params: { id: empty.id }, method: 'DELETE' })).status).toBe(204);
    expect((await call(pipelineItem.DELETE, { token: a.token, params: { id: empty.id }, method: 'DELETE' })).status).toBe(404);
    const actions = (await prisma.auditLog.findMany({ where: { organizationId: a.org.id, entityType: 'pipeline' }, orderBy: { createdAt: 'asc' } })).map((l) => l.action);
    expect(actions).toEqual(['pipeline.create', 'pipeline.update', 'pipeline.update', 'pipeline.create', 'pipeline.delete']);
  });

  it('数据库兜底 / database guards', async () => {
    const ren = (await newPipeline({})).json;
    const d = (await newDeal({ pipelineId: ren.id })).json;
    await expect(prisma.deal.update({ where: { id: d.id }, data: { stage: 'PROPOSAL' } })).rejects.toThrow(/deal stage not in pipeline/);
    await expect(prisma.pipeline.update({ where: { id: ren.id }, data: { stages: ['NEGOTIATION', 'CLOSED_WON', 'CLOSED_LOST'] } })).rejects.toThrow(/pipeline stage in use/);
    await expect(prisma.pipeline.update({ where: { id: ren.id }, data: { isDefault: true } })).rejects.toThrow();
    await expect(prisma.pipeline.update({ where: { id: ren.id }, data: { stages: ['QUALIFICATION', 'NEGOTIATION', 'CLOSED_WON'] } })).rejects.toThrow(/pipelines_check/);
    await expect(prisma.pipeline.delete({ where: { id: ren.id } })).rejects.toThrow();
    // 没有管道的组织：直接写入的商机由触发器建立默认管道 / an organization without pipelines: the trigger creates the default
    const b = await createTenant('B');
    const bAcc = await prisma.account.create({ data: { organizationId: b.org.id, name: 'B 客户' } });
    const raw = await prisma.deal.create({ data: { organizationId: b.org.id, accountId: bAcc.id, name: '直接写入' } });
    const p = await prisma.pipeline.findFirstOrThrow({ where: { organizationId: b.org.id } });
    expect(p).toMatchObject({ id: raw.pipelineId, isDefault: true, name: '标准管道' });
  });
});
