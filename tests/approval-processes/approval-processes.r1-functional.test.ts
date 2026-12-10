/**
 * 通用审批流程 第一轮：功能测试（流程校验、名称唯一、上限、权限、审计与租户隔离；商机提交审批：没有适用流程不能提交、
 * 通知审批人、不能重复提交、待审批时所有人都不能修改或删除；审批：不能审批自己、非审批角色与看不到记录的人不能审批、
 * 驳回须填意见、并发只有一个成功、结果通知提交人；撤回；管理员级流程经理不能审批；审批列表；删除流程保留快照；
 * 记录删除后请求随之删除）。
 * Approval processes round 1: functional tests (process validation, unique names, limit, permissions, audit and
 * tenant isolation; deal submission: none without a process, approvers notified, no double submission, the pending
 * record is locked for everyone; decisions: not one's own, not without the role or visibility, rejection needs a
 * comment, one concurrent winner, the submitter is notified; recall; admin-level processes exclude managers; lists;
 * deleting a process keeps the snapshot; requests go with deleted records).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as accounts from '@/app/api/accounts/route';
import * as processItem from '@/app/api/approval-processes/[id]/route';
import * as processes from '@/app/api/approval-processes/route';
import * as dealItem from '@/app/api/deals/[id]/route';
import * as deals from '@/app/api/deals/route';
import * as notifications from '@/app/api/notifications/route';
import * as decideRoute from '@/app/api/record-approvals/[id]/decide/route';
import * as recallRoute from '@/app/api/record-approvals/[id]/recall/route';
import * as approvals from '@/app/api/record-approvals/route';
import * as stateRoute from '@/app/api/record-approvals/state/route';
import * as lockStatus from '@/app/api/record-locks/status/route';
import { prisma } from '@/server/db';
import { addUser, call, createTenant, resetDb } from '../helpers';

let a: Awaited<ReturnType<typeof createTenant>>;
const details = (r: { json: { error?: { details?: unknown } } }) => r.json.error?.details;
const NEGOTIATION = [{ field: 'stage', op: 'EQUALS', value: 'NEGOTIATION' }];
const newProcess = (body: object, token = a.token) => call(processes.POST, { token, body: { name: '谈判审批', entity: 'DEAL', conditions: NEGOTIATION, approverRole: 'MANAGER', ...body } });
const submit = (recordId: string, token: string, comment?: string) => call(approvals.POST, { token, body: { entity: 'DEAL', recordId, ...(comment ? { comment } : {}) } });
const decide = (id: string, token: string, decision: 'APPROVE' | 'REJECT', comment?: string) => call(decideRoute.POST, { token, params: { id }, body: { decision, ...(comment ? { comment } : {}) } });
const state = (recordId: string, token: string) => call(stateRoute.GET, { token, query: { entity: 'DEAL', recordId } });
const inbox = async (token: string) => (await call(notifications.GET, { token })).json.items as { type: string; title: string; dealId: string | null }[];

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('approval processes R1', () => {
  it('流程维护 / process maintenance', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const mgr = await addUser(a.org.id, 'MANAGER', 'mgr');
    expect(details(await newProcess({ conditions: [{ field: 'nope', op: 'EQUALS', value: 'x' }] }))).toEqual({ 'conditions.0.field': ['invalid_field'] });
    expect((await newProcess({ approverRole: 'SALES' })).status).toBe(400);
    expect((await newProcess({ entity: 'CONTACT' })).status).toBe(400);
    expect((await newProcess({ conditions: [] })).status).toBe(400);
    expect((await newProcess({}, rep.token)).status).toBe(403);
    expect((await call(processes.GET, { token: rep.token })).status).toBe(403);
    const p = await newProcess({}, mgr.token);
    expect(p.status).toBe(201);
    expect(p.json).toMatchObject({ name: '谈判审批', entity: 'DEAL', approverRole: 'MANAGER', isActive: true, createdBy: { id: mgr.user.id } });
    expect(details(await newProcess({ name: '谈判审批' }))).toEqual({ name: ['taken'] });
    const patched = await call(processItem.PATCH, { token: a.token, params: { id: p.json.id }, body: { approverRole: 'ADMIN', isActive: false }, method: 'PATCH' });
    expect(patched.json).toMatchObject({ approverRole: 'ADMIN', isActive: false });
    expect((await call(processItem.PATCH, { token: a.token, params: { id: p.json.id }, body: { entity: 'LEAD' }, method: 'PATCH' })).status).toBe(400);
    const b = await createTenant('B');
    expect((await call(processItem.DELETE, { token: b.token, params: { id: p.json.id }, method: 'DELETE' })).status).toBe(404);
    expect((await call(processItem.DELETE, { token: a.token, params: { id: p.json.id }, method: 'DELETE' })).status).toBe(204);
    expect((await prisma.auditLog.findMany({ where: { entityType: 'approvalprocess' }, orderBy: { createdAt: 'asc' } })).map((l) => l.action)).toEqual(['approvalprocess.create', 'approvalprocess.update', 'approvalprocess.delete']);
    for (let i = 0; i < 10; i++) await newProcess({ name: `流程${i}` });
    expect(details(await newProcess({ name: '多余' }))).toEqual({ processes: ['limit'] });
  });

  it('提交、锁定、审批与撤回 / submit, lock, decide and recall', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const rep2 = await addUser(a.org.id, 'SALES', 'rep2');
    const mgr = await addUser(a.org.id, 'MANAGER', 'mgr');
    const acc = (await call(accounts.POST, { token: rep.token, body: { name: '客户' } })).json;
    const deal = (await call(deals.POST, { token: rep.token, body: { name: '大单', accountId: acc.id } })).json;
    const process = (await newProcess({})).json;

    // 没有适用流程：不能提交 / no applicable process: no submission
    expect((await state(deal.id, rep.token)).json).toMatchObject({ process: null, current: null, canSubmit: false });
    expect(details(await submit(deal.id, rep.token))).toEqual({ approval: ['no_process'] });
    await call(dealItem.PATCH, { token: rep.token, params: { id: deal.id }, body: { stage: 'NEGOTIATION' }, method: 'PATCH' });
    expect((await state(deal.id, rep.token)).json).toMatchObject({ process: { id: process.id, name: '谈判审批', approverRole: 'MANAGER' }, canSubmit: true });
    // 看不到记录的销售不能提交 / reps who cannot see the deal cannot submit
    expect((await submit(deal.id, rep2.token)).status).toBe(404);

    // 提交：通知经理与管理员，不通知提交人 / submit: managers and admins are notified, not the submitter
    const req = await submit(deal.id, rep.token, '请批准折扣');
    expect(req.status).toBe(201);
    expect(req.json).toMatchObject({ status: 'PENDING', processName: '谈判审批', approverRole: 'MANAGER', comment: '请批准折扣', submittedBy: { id: rep.user.id } });
    for (const token of [mgr.token, a.token]) expect((await inbox(token)).filter((n) => n.type === 'RECORD_APPROVAL_REQUEST').map((n) => [n.title, n.dealId])).toEqual([['大单', deal.id]]);
    expect(await inbox(rep.token)).toEqual([]);
    expect(details(await submit(deal.id, rep.token))).toEqual({ approval: ['already_pending'] });

    // 待审批：所有人（含管理员）都不能修改或删除 / pending: nobody, admins included, edits or deletes
    for (const token of [rep.token, mgr.token, a.token]) {
      const r = await call(dealItem.PATCH, { token, params: { id: deal.id }, body: { description: '改' }, method: 'PATCH' });
      expect(r.status).toBe(423);
      expect(r.json.error).toMatchObject({ code: 'APPROVAL_PENDING', details: { record: ['approval_pending'], process: ['谈判审批'] } });
    }
    expect((await call(dealItem.DELETE, { token: a.token, params: { id: deal.id }, method: 'DELETE' })).status).toBe(423);
    expect((await call(lockStatus.GET, { token: mgr.token, query: { entity: 'DEAL', recordId: deal.id } })).json).toMatchObject({ approvalPending: true, canEdit: false });
    expect((await state(deal.id, mgr.token)).json).toMatchObject({ canSubmit: false, canDecide: true, canRecall: true });
    expect((await state(deal.id, rep.token)).json).toMatchObject({ canDecide: false, canRecall: true });

    // 审批限制 / decision limits
    expect(details(await decide(req.json.id, rep.token, 'APPROVE'))).toEqual({ approval: ['self_approval'] });
    expect((await decide(req.json.id, rep2.token, 'APPROVE')).status).toBe(404);
    expect((await decide(req.json.id, mgr.token, 'REJECT')).status).toBe(400);
    const b = await createTenant('B');
    expect((await decide(req.json.id, b.token, 'APPROVE')).status).toBe(404);

    // 驳回：通知提交人，记录解锁 / reject: the submitter is notified and the record unlocks
    const rejected = await decide(req.json.id, mgr.token, 'REJECT', '折扣过高');
    expect(rejected.json).toMatchObject({ status: 'REJECTED', decisionComment: '折扣过高', decidedBy: { id: mgr.user.id } });
    expect((await inbox(rep.token)).map((n) => [n.type, n.title])).toEqual([['RECORD_APPROVAL_DECIDED', '大单']]);
    expect((await decide(req.json.id, a.token, 'APPROVE')).json.error.details).toEqual({ approval: ['not_pending'] });
    expect((await call(dealItem.PATCH, { token: rep.token, params: { id: deal.id }, body: { description: '调整折扣' }, method: 'PATCH' })).status).toBe(200);

    // 再次提交后撤回 / resubmit and recall
    const again = (await submit(deal.id, rep.token)).json;
    expect((await call(recallRoute.POST, { token: rep2.token, params: { id: again.id } })).status).toBe(404);
    const recalled = await call(recallRoute.POST, { token: rep.token, params: { id: again.id } });
    expect(recalled.json).toMatchObject({ status: 'RECALLED', decidedBy: { id: rep.user.id } });
    expect((await call(recallRoute.POST, { token: rep.token, params: { id: again.id } })).status).toBe(409);

    // 并发批准：只有一个成功 / concurrent approvals: one wins
    const third = (await submit(deal.id, rep.token)).json;
    const results = await Promise.all([decide(third.id, mgr.token, 'APPROVE'), decide(third.id, a.token, 'APPROVE')]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await state(deal.id, rep.token)).json.current).toMatchObject({ status: 'APPROVED' });
    expect((await state(deal.id, rep.token)).json.history.map((h: { status: string }) => h.status)).toEqual(['APPROVED', 'RECALLED', 'REJECTED']);

    // 审计 / audit
    const actions = (await prisma.auditLog.findMany({ where: { entityType: 'deal', entityId: deal.id, action: { contains: 'approval' } }, orderBy: { createdAt: 'asc' } })).map((l) => l.action);
    expect(actions).toEqual(['deal.approval_submit', 'deal.approval_reject', 'deal.approval_submit', 'deal.approval_recall', 'deal.approval_submit', 'deal.approval_approve']);
    const logged = await prisma.auditLog.findFirstOrThrow({ where: { action: 'deal.approval_reject' } });
    expect(JSON.stringify(logged.changes)).not.toContain('折扣过高');

    // 删除流程保留快照；删除记录后请求随之删除 / deleting the process keeps snapshots; requests go with the record
    await call(processItem.DELETE, { token: a.token, params: { id: process.id }, method: 'DELETE' });
    expect(await prisma.recordApproval.count({ where: { recordId: deal.id, processId: null, processName: '谈判审批' } })).toBe(3);
    await call(dealItem.DELETE, { token: a.token, params: { id: deal.id }, method: 'DELETE' });
    expect(await prisma.recordApproval.count({ where: { recordId: deal.id } })).toBe(0);
  });

  it('管理员级流程与审批列表 / admin-level processes and lists', async () => {
    const rep = await addUser(a.org.id, 'SALES', 'rep');
    const mgr = await addUser(a.org.id, 'MANAGER', 'mgr');
    await newProcess({ name: '管理员审批', approverRole: 'ADMIN' });
    const acc = (await call(accounts.POST, { token: rep.token, body: { name: '客户' } })).json;
    const deal = (await call(deals.POST, { token: rep.token, body: { name: '谈判单', accountId: acc.id, stage: 'NEGOTIATION' } })).json;
    const req = (await submit(deal.id, rep.token)).json;
    // 只通知管理员；经理不能审批但可以看到记录 / only admins are notified; managers cannot decide
    expect(await inbox(mgr.token)).toEqual([]);
    expect(details(await decide(req.id, mgr.token, 'APPROVE'))).toEqual({ approval: ['not_approver'] });
    expect((await call(recallRoute.POST, { token: mgr.token, params: { id: req.id } })).status).toBe(403);

    // 列表 / lists
    const list = (token: string, scope: string) => call(approvals.GET, { token, query: { scope } }).then((r) => r.json);
    expect((await list(a.token, 'pending')).items.map((x: { recordName: string; canDecide: boolean }) => [x.recordName, x.canDecide])).toEqual([['谈判单', true]]);
    expect((await list(mgr.token, 'pending')).items).toEqual([]);
    expect((await list(rep.token, 'pending')).items).toEqual([]);
    expect((await list(rep.token, 'mine')).items.map((x: { recordName: string; status: string; canDecide: boolean }) => [x.recordName, x.status, x.canDecide])).toEqual([['谈判单', 'PENDING', false]]);
    expect((await call(approvals.GET, { token: rep.token, query: { scope: 'all' } })).status).toBe(400);
  });
});
