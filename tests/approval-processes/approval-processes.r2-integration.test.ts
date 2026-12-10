/**
 * 通用审批流程 第二轮：集成测试（线索待审批时不能转化、批量修改逐条失败，撤回后恢复；客户待审批时不能合并；商机待审批时
 * 不能改产品明细；管理员不受锁定规则限制但同样受待审批限制；通知文案与链接；演示数据：王芳的商务谈判商机待经理审批）。
 * Approval processes round 2: integration tests (pending leads cannot be converted and bulk edits fail per record until
 * recalled; pending accounts cannot be merged; pending deals keep their line items; admins bypass lock rules but not
 * pending approvals; notification text and links; demo data: 王芳's negotiation deal awaits a manager).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as processes from '@/app/api/approval-processes/route';
import * as dealItems from '@/app/api/deals/[id]/items/route';
import * as dealItem from '@/app/api/deals/[id]/route';
import * as deals from '@/app/api/deals/route';
import * as merge from '@/app/api/duplicates/merge/route';
import * as leadBulk from '@/app/api/leads/bulk/route';
import * as convert from '@/app/api/leads/[id]/convert/route';
import * as leads from '@/app/api/leads/route';
import * as notifications from '@/app/api/notifications/route';
import * as products from '@/app/api/products/route';
import * as recallRoute from '@/app/api/record-approvals/[id]/recall/route';
import * as approvals from '@/app/api/record-approvals/route';
import * as locks from '@/app/api/record-locks/route';
import { hashToken } from '@/server/auth';
import { notificationHref, notificationText, type AppNotification } from '@/lib/notifications';
import { prisma } from '@/server/db';
import { seedDemo } from '../../prisma/seed-demo';
import { buildDemoData, DEMO_APPROVAL_PROCESS, demoApprovalDeal, DEMO_ORG_NAME } from '../../prisma/demo-data';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const newProcess = (body: object) => call(processes.POST, { token: a.token, body: { approverRole: 'MANAGER', ...body } });
const submit = (entity: string, recordId: string, token = a.token) => call(approvals.POST, { token, body: { entity, recordId } });

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('approval processes R2', () => {
  it('线索：转化、批量与撤回 / leads: conversion, bulk and recall', async () => {
    const mgr = await addUser(a.org.id, 'MANAGER', 'mgr');
    await newProcess({ name: '合格线索审批', entity: 'LEAD', conditions: [{ field: 'status', op: 'EQUALS', value: 'QUALIFIED' }] });
    const lead = (await call(leads.POST, { token: mgr.token, body: { name: '合格线索', status: 'QUALIFIED' } })).json;
    const other = (await call(leads.POST, { token: mgr.token, body: { name: '普通线索' } })).json;
    const req = (await submit('LEAD', lead.id, mgr.token)).json;
    expect((await call(convert.POST, { token: mgr.token, params: { id: lead.id }, body: { account: { mode: 'new' } } })).status).toBe(423);
    const bulk = (await call(leadBulk.POST, { token: a.token, body: { action: 'status', ids: [lead.id, other.id], status: 'CONTACTED' } })).json;
    expect(bulk.succeeded).toEqual([other.id]);
    expect(bulk.failed.map((x: { code: string }) => x.code)).toEqual(['APPROVAL_PENDING']);
    // 管理员（审批人）撤回后恢复 / an admin (approver) recalls and the lead is editable again
    expect((await call(recallRoute.POST, { token: a.token, params: { id: req.id } })).status).toBe(200);
    expect((await call(convert.POST, { token: mgr.token, params: { id: lead.id }, body: { account: { mode: 'new' } } })).status).toBe(200);
  });

  it('客户合并、商机明细与锁定规则 / account merges, deal items and lock rules', async () => {
    await newProcess({ name: '客户审批', entity: 'ACCOUNT', conditions: [{ field: 'name', op: 'NOT_EMPTY' }] });
    const master = (await call(accounts.POST, { token: a.token, body: { name: '星河集团' } })).json;
    const dup = (await call(accounts.POST, { token: a.token, body: { name: '星河集团有限公司' } })).json;
    await submit('ACCOUNT', dup.id);
    const r = await call(merge.POST, { token: a.token, body: { entity: 'accounts', masterId: master.id, duplicateIds: [dup.id], fields: {} } });
    expect(r.status).toBe(423);
    expect(r.json.error.code).toBe('APPROVAL_PENDING');

    // 商机：管理员不受锁定规则限制，但待审批时同样不能改 / deals: admins bypass lock rules but not pending approvals
    await call(locks.POST, { token: a.token, body: { name: '谈判锁定', entity: 'DEAL', conditions: [{ field: 'stage', op: 'EQUALS', value: 'NEGOTIATION' }] } });
    await newProcess({ name: '谈判审批', entity: 'DEAL', conditions: [{ field: 'stage', op: 'EQUALS', value: 'NEGOTIATION' }] });
    const deal = (await call(deals.POST, { token: a.token, body: { name: '谈判单', accountId: master.id, stage: 'NEGOTIATION' } })).json;
    expect((await call(dealItem.PATCH, { token: a.token, params: { id: deal.id }, body: { description: '管理员可改' }, method: 'PATCH' })).status).toBe(200);
    await submit('DEAL', deal.id);
    const product = (await call(products.POST, { token: a.token, body: { sku: 'P-1', name: '产品', unitPrice: '10' } })).json;
    expect((await call(dealItems.POST, { token: a.token, params: { id: deal.id }, body: { productId: product.id, quantity: '1' } })).status).toBe(423);
    expect((await call(dealItem.PATCH, { token: a.token, params: { id: deal.id }, body: { description: '待审批' }, method: 'PATCH' })).status).toBe(423);
  });

  it('通知文案 / notification text', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const mgr = await addUser(a.org.id, 'MANAGER', 'mgr');
    await newProcess({ name: '谈判审批', entity: 'DEAL', conditions: [{ field: 'stage', op: 'EQUALS', value: 'NEGOTIATION' }] });
    const acc = (await call(accounts.POST, { token: rep.token, body: { name: '客户' } })).json;
    const deal = (await call(deals.POST, { token: rep.token, body: { name: '谈判单', accountId: acc.id, stage: 'NEGOTIATION' } })).json;
    const req = (await submit('DEAL', deal.id, rep.token)).json;
    const n = ((await call(notifications.GET, { token: mgr.token })).json.items as AppNotification[])[0]!;
    expect(notificationText(n)).toBe(`${rep.user.name} 提交了商机“谈判单”的审批`);
    expect(notificationHref(n)).toBe(`/deals?id=${deal.id}`);
    const { POST } = await import('@/app/api/record-approvals/[id]/decide/route');
    await call(POST, { token: mgr.token, params: { id: req.id }, body: { decision: 'APPROVE' } });
    const d = ((await call(notifications.GET, { token: rep.token })).json.items as AppNotification[])[0]!;
    expect(notificationText(d)).toBe(`${mgr.user.name} 已审批你提交的商机“谈判单”`);
  });

  it('演示数据 / demo data', async () => {
    await seedDemo({ reset: true });
    const org = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
    const process = await prisma.approvalProcess.findFirstOrThrow({ where: { organizationId: org.id } });
    expect(process).toMatchObject({ name: DEMO_APPROVAL_PROCESS.name, entity: 'DEAL', approverRole: 'MANAGER', isActive: true });
    const expected = demoApprovalDeal(buildDemoData());
    const req = await prisma.recordApproval.findFirstOrThrow({ where: { organizationId: org.id }, include: { submittedBy: true } });
    const deal = await prisma.deal.findUniqueOrThrow({ where: { id: req.recordId } });
    expect(deal).toMatchObject({ name: expected.name, stage: 'NEGOTIATION', ownerId: req.submittedById });
    expect(req).toMatchObject({ status: 'PENDING', processId: process.id, comment: DEMO_APPROVAL_PROCESS.comment });
    expect(req.submittedBy.role).toBe('SALES');
    // 经理的待审批列表包含它并可审批 / the manager's pending list includes it, decidable
    const mgr = await prisma.user.findFirstOrThrow({ where: { organizationId: org.id, role: 'MANAGER' } });
    const token = `t-${mgr.id}-${Date.now()}`;
    await prisma.session.create({ data: { userId: mgr.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 3600_000) } });
    const list = (await call(approvals.GET, { token, query: { scope: 'pending' } })).json.items;
    expect(list.map((x: { recordName: string; canDecide: boolean }) => [x.recordName, x.canDecide])).toEqual([[expected.name, true]]);
    expect(await prisma.notification.count({ where: { organizationId: org.id, type: 'RECORD_APPROVAL_REQUEST', dealId: deal.id } })).toBe(2);
  });
});
