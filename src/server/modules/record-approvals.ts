/**
 * 通用审批流程（#91，对标 Zoho 的 Approval Processes）：线索、客户、商机的审批。
 * - 流程：按对象维护，条件与布局规则相同（1–5 个，全部满足）；审批角色为经理级（经理或管理员可批）或管理员级。
 *   每组织最多 10 个，名称组织内不区分大小写唯一；维护需 approval.manage（管理员、经理），写审计。
 * - 提交：能编辑记录的人在详情中提交；按创建顺序取第一个条件成立的启用流程，保存流程名称与审批角色的快照；
 *   没有适用流程时不能提交；每条记录同时只有一个待审批。
 * - 待审批期间记录锁定（见 record-locks）：任何人（含管理员）都不能修改、删除、转化、合并，需先撤回或审批。
 * - 审批：审批角色内的其他用户批准或驳回（驳回须填写意见）；不能审批自己的提交；并发审批只有一个成功。
 *   提交人或审批角色内的用户可以撤回。
 * - 通知：提交时通知审批角色内的其他启用用户；审批后通知提交人。提交、审批、撤回写入所属记录的审计。
 * Generic approval processes (#91, cf. Zoho Approval Processes) for leads, accounts and deals.
 * - Processes: per entity, conditions as in layout rules (1–5, all must hold); manager-level (managers or admins) or
 *   admin-level approvers. At most 10 per organization, names unique case-insensitively; maintenance needs
 *   approval.manage (admins, managers) and is audited.
 * - Submission: users who can edit the record submit it from the detail; the first active process (in creation order)
 *   whose conditions hold applies, and its name and approver role are snapshotted; no submission without one; one
 *   pending request per record.
 * - While pending the record is locked (see record-locks) for everyone, admins included, until recalled or decided.
 * - Decisions: other users with the approver role approve or reject (a comment is required to reject); nobody decides
 *   their own submission; concurrent decisions: one wins. The submitter or an approver may recall.
 * - Notifications: other active approvers on submission; the submitter on the decision. Submissions, decisions and
 *   recalls are audited on the record.
 */
import { z } from 'zod';
import { CustomEntity, NotificationType, Prisma, RecordApprovalStatus, UserRole } from '@/generated/prisma/client';
import { audit, by } from '../audit';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import { assertCanUpdate, requirePermission } from '../permissions';
import type { SharedEntity } from '../record-access';
import { optionalText, requiredText, type Page } from '../validation';
import { conditionCatalog, conditionErrors, conditionSchema, conditionsHold } from './layout-rules';
import { lookupNames } from './lookups';

/** 每组织最多流程数 / max processes per organization */
export const MAX_APPROVAL_PROCESSES = 10;

const entitySchema = z.enum(['LEAD', 'ACCOUNT', 'DEAL']);
const roleSchema = z.enum([UserRole.MANAGER, UserRole.ADMIN]);

/** 新建流程 / create a process */
export const processCreateSchema = z.strictObject({
  name: requiredText(100),
  entity: entitySchema,
  conditions: z.array(conditionSchema).min(1).max(5),
  approverRole: roleSchema,
  isActive: z.boolean().default(true),
});
/** 修改流程（对象不可改）/ update a process (the entity is fixed) */
export const processUpdateSchema = z.strictObject({ name: requiredText(100), conditions: z.array(conditionSchema).min(1).max(5), approverRole: roleSchema, isActive: z.boolean() }).partial();
/** 流程列表 / process list */
export const processListSchema = z.strictObject({ entity: entitySchema.optional() });
/** 记录的审批状态 / a record's approval state */
export const approvalStateSchema = z.strictObject({ entity: entitySchema, recordId: z.uuid() });
/** 提交审批 / submit */
export const recordApprovalSubmitSchema = z.strictObject({ entity: entitySchema, recordId: z.uuid(), comment: optionalText(500) });
/** 审批：驳回须填写意见 / decide: rejections need a comment */
export const recordApprovalDecideSchema = z
  .strictObject({ decision: z.enum(['APPROVE', 'REJECT']), comment: optionalText(500) })
  .refine((v) => v.decision === 'APPROVE' || !!v.comment, { message: 'required', path: ['comment'] });
/** 审批列表：待我审批或我提交的 / list: pending for me or submitted by me */
export const recordApprovalListSchema = z.strictObject({
  scope: z.enum(['pending', 'mine']).default('pending'),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

const processSelect = { id: true, name: true, entity: true, conditions: true, approverRole: true, isActive: true, createdAt: true, updatedAt: true, createdBy: { select: { id: true, name: true } } } satisfies Prisma.ApprovalProcessSelect;
const snap = (p: { name: string; entity: string; conditions: unknown; approverRole: string; isActive: boolean }) => ({ name: p.name, entity: p.entity, conditions: p.conditions, approverRole: p.approverRole, isActive: p.isActive });
const requestSelect = {
  id: true,
  entity: true,
  recordId: true,
  processName: true,
  approverRole: true,
  status: true,
  comment: true,
  submittedAt: true,
  decisionComment: true,
  decidedAt: true,
  submittedBy: { select: { id: true, name: true } },
  decidedBy: { select: { id: true, name: true } },
} satisfies Prisma.RecordApprovalSelect;

/** 对象 → 审计与通知中的名称 / entity → audit and notification names */
const NAME: Record<SharedEntity, 'lead' | 'account' | 'deal'> = { LEAD: 'lead', ACCOUNT: 'account', DEAL: 'deal' };
const NOTIFY_FIELD: Record<SharedEntity, 'leadId' | 'accountId' | 'dealId'> = { LEAD: 'leadId', ACCOUNT: 'accountId', DEAL: 'dealId' };

/** 能审批该级别的角色 / roles that may decide at the level */
const rolesFor = (role: UserRole): UserRole[] => (role === UserRole.ADMIN ? [UserRole.ADMIN] : [UserRole.MANAGER, UserRole.ADMIN]);
/** 当前用户是否属于审批角色 / whether the user has the approver role */
const isApprover = (ctx: AuthContext, role: UserRole) => rolesFor(role).includes(ctx.role);

/** 名称重复 / duplicate name */
function nameTaken(err: unknown): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ApiError(409, 'CONFLICT', 'Approval process name already exists', { name: ['taken'] });
  throw err;
}

/**
 * 按目录校验条件。
 * Validate the conditions against the catalogue.
 */
async function assertConditions(organizationId: string, entity: CustomEntity, conditions: z.infer<typeof conditionSchema>[]): Promise<void> {
  const errors = conditionErrors(await conditionCatalog(organizationId, entity), conditions);
  if (Object.keys(errors).length) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid approval process', errors);
}

/** 流程列表（维护者）/ processes (maintainers) */
export async function listProcesses(ctx: AuthContext, query: z.infer<typeof processListSchema>) {
  requirePermission(ctx, 'approval.manage');
  const items = await prisma.approvalProcess.findMany({ where: { organizationId: ctx.organizationId, ...(query.entity ? { entity: query.entity } : {}) }, select: processSelect, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  return { items, max: MAX_APPROVAL_PROCESSES };
}

/**
 * 新建流程。
 * Create a process.
 * @throws ApiError 409 超过上限或名称重复 / over the limit or name taken
 */
export async function createProcess(ctx: AuthContext, input: z.infer<typeof processCreateSchema>) {
  requirePermission(ctx, 'approval.manage');
  await assertConditions(ctx.organizationId, input.entity, input.conditions);
  if ((await prisma.approvalProcess.count({ where: { organizationId: ctx.organizationId } })) >= MAX_APPROVAL_PROCESSES) {
    throw new ApiError(409, 'CONFLICT', 'Too many approval processes', { processes: ['limit'] });
  }
  return prisma
    .$transaction(async (tx) => {
      const p = await tx.approvalProcess.create({ data: { organizationId: ctx.organizationId, createdById: ctx.userId, ...input, conditions: input.conditions as Prisma.InputJsonValue }, select: processSelect });
      await audit(tx, { ...by(ctx), action: 'approvalprocess.create', entityType: 'approvalprocess', entityId: p.id, changes: { after: snap(p) } });
      return p;
    })
    .catch(nameTaken);
}

/**
 * 修改流程（不影响已提交的请求：名称与审批角色已在提交时保存）。
 * Update a process (submitted requests keep their snapshot of the name and approver role).
 */
export async function updateProcess(ctx: AuthContext, id: string, input: z.infer<typeof processUpdateSchema>) {
  requirePermission(ctx, 'approval.manage');
  const current = await prisma.approvalProcess.findFirst({ where: { id, organizationId: ctx.organizationId }, select: processSelect });
  if (!current) throw notFound();
  if (input.conditions) await assertConditions(ctx.organizationId, current.entity, input.conditions);
  return prisma
    .$transaction(async (tx) => {
      const p = await tx.approvalProcess.update({ where: { id }, data: { ...input, ...(input.conditions ? { conditions: input.conditions as Prisma.InputJsonValue } : {}) }, select: processSelect });
      await audit(tx, { ...by(ctx), action: 'approvalprocess.update', entityType: 'approvalprocess', entityId: id, changes: { before: snap(current), after: snap(p) } });
      return p;
    })
    .catch(nameTaken);
}

/**
 * 删除流程（已提交的请求保留快照，待审批的照常处理）。
 * Delete a process (submitted requests keep their snapshot; pending ones are still decided).
 */
export async function deleteProcess(ctx: AuthContext, id: string): Promise<void> {
  requirePermission(ctx, 'approval.manage');
  const current = await prisma.approvalProcess.findFirst({ where: { id, organizationId: ctx.organizationId }, select: processSelect });
  if (!current) throw notFound();
  await prisma.$transaction(async (tx) => {
    await tx.approvalProcess.delete({ where: { id } });
    await audit(tx, { ...by(ctx), action: 'approvalprocess.delete', entityType: 'approvalprocess', entityId: id, changes: { before: snap(current) } });
  });
}

/**
 * 读取当前用户可见的记录（名称与原始字段）；不可见时 404。
 * Load a record visible to the user (its name and raw fields); 404 otherwise.
 */
async function visibleRecord(ctx: AuthContext, entity: SharedEntity, recordId: string) {
  const name = (await lookupNames(ctx, entity, [recordId]))[recordId];
  if (!name) throw notFound();
  const where = { id: recordId, organizationId: ctx.organizationId };
  const row = entity === 'LEAD' ? await prisma.lead.findFirst({ where }) : entity === 'ACCOUNT' ? await prisma.account.findFirst({ where }) : await prisma.deal.findFirst({ where });
  if (!row) throw notFound();
  return { name, row: row as unknown as Record<string, unknown> & { id: string; ownerId: string | null } };
}

/**
 * 适用于记录的流程：按创建顺序第一个条件成立的启用流程。
 * The process that applies: the first active one (in creation order) whose conditions hold.
 */
async function matchingProcess(organizationId: string, entity: SharedEntity, record: Record<string, unknown>) {
  const processes = await prisma.approvalProcess.findMany({ where: { organizationId, entity, isActive: true }, select: { id: true, name: true, approverRole: true, conditions: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  if (!processes.length) return null;
  const catalog = await conditionCatalog(organizationId, entity);
  return processes.find((p) => conditionsHold(catalog, p.conditions, record, record.custom)) ?? null;
}

/** 能否编辑记录 / whether the user may edit the record */
function canEdit(ctx: AuthContext, entity: SharedEntity, row: { ownerId: string | null; id: string }): boolean {
  try {
    assertCanUpdate(ctx, row, entity);
    return true;
  } catch {
    return false;
  }
}

/**
 * 记录的审批状态：适用的流程、当前（最近一次）请求、历史（最近 20 次）与当前用户可做的操作。记录须可见，否则 404。
 * A record's approval state: the applicable process, the current (latest) request, history (last 20) and what the
 * user may do. 404 unless the record is visible.
 */
export async function approvalState(ctx: AuthContext, input: z.infer<typeof approvalStateSchema>) {
  const { row } = await visibleRecord(ctx, input.entity, input.recordId);
  const [process, history] = await Promise.all([
    matchingProcess(ctx.organizationId, input.entity, row),
    prisma.recordApproval.findMany({ where: { organizationId: ctx.organizationId, entity: input.entity, recordId: input.recordId }, select: requestSelect, orderBy: [{ submittedAt: 'desc' }, { id: 'asc' }], take: 20 }),
  ]);
  const current = history[0] ?? null;
  const pending = current?.status === RecordApprovalStatus.PENDING ? current : null;
  return {
    process: process ? { id: process.id, name: process.name, approverRole: process.approverRole } : null,
    current,
    history,
    canSubmit: !pending && !!process && canEdit(ctx, input.entity, row),
    canDecide: !!pending && pending.submittedBy.id !== ctx.userId && isApprover(ctx, pending.approverRole),
    canRecall: !!pending && (pending.submittedBy.id === ctx.userId || isApprover(ctx, pending.approverRole)),
  };
}

/**
 * 提交审批。
 * Submit a record for approval.
 * @throws ApiError 404 不可见 / not visible；403 不能编辑 / cannot edit；409 没有适用流程或已在审批中 / no process or already pending
 */
export async function submitRecordApproval(ctx: AuthContext, input: z.infer<typeof recordApprovalSubmitSchema>) {
  const { name, row } = await visibleRecord(ctx, input.entity, input.recordId);
  assertCanUpdate(ctx, row, input.entity);
  const process = await matchingProcess(ctx.organizationId, input.entity, row);
  if (!process) throw new ApiError(409, 'CONFLICT', 'No approval process applies', { approval: ['no_process'] });
  const roles = rolesFor(process.approverRole);
  return prisma
    .$transaction(async (tx) => {
      const request = await tx.recordApproval.create({
        data: { organizationId: ctx.organizationId, entity: input.entity, recordId: input.recordId, processId: process.id, processName: process.name, approverRole: process.approverRole, submittedById: ctx.userId, comment: input.comment },
        select: requestSelect,
      });
      await audit(tx, { ...by(ctx), action: `${NAME[input.entity]}.approval_submit`, entityType: NAME[input.entity], entityId: input.recordId, changes: { process: process.name, approverRole: process.approverRole, comment: input.comment ? '[redacted]' : null } });
      const approvers = await tx.user.findMany({ where: { organizationId: ctx.organizationId, isActive: true, role: { in: roles }, id: { not: ctx.userId } }, select: { id: true } });
      if (approvers.length) {
        await tx.notification.createMany({ data: approvers.map((u) => ({ organizationId: ctx.organizationId, userId: u.id, type: NotificationType.RECORD_APPROVAL_REQUEST, actorId: ctx.userId, [NOTIFY_FIELD[input.entity]]: input.recordId, title: name.slice(0, 200) })) });
      }
      return request;
    })
    .catch((err: unknown) => {
      // 部分唯一索引：已有待审批 / the partial unique index: already pending
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ApiError(409, 'CONFLICT', 'Already pending approval', { approval: ['already_pending'] });
      throw err;
    });
}

/**
 * 读取本组织的请求，所属记录须对当前用户可见；不存在或不可见时 404。
 * Load a request of the organization whose record is visible to the user; 404 otherwise.
 */
async function requireRequest(ctx: AuthContext, id: string) {
  const request = await prisma.recordApproval.findFirst({ where: { id, organizationId: ctx.organizationId }, select: requestSelect });
  if (!request) throw notFound();
  const name = (await lookupNames(ctx, request.entity as SharedEntity, [request.recordId]))[request.recordId];
  if (!name) throw notFound();
  return { request, name, entity: request.entity as SharedEntity };
}

/** 已不在待审批 / no longer pending */
const notPending = () => new ApiError(409, 'CONFLICT', 'Not pending approval', { approval: ['not_pending'] });

/**
 * 批准或驳回。
 * Approve or reject.
 * @throws ApiError 403 不是审批人或审批自己的提交 / not an approver or own submission；409 已不在待审批 / no longer pending
 */
export async function decideRecordApproval(ctx: AuthContext, id: string, input: z.infer<typeof recordApprovalDecideSchema>) {
  const { request, name, entity } = await requireRequest(ctx, id);
  if (request.status !== RecordApprovalStatus.PENDING) throw notPending();
  if (request.submittedBy.id === ctx.userId) throw new ApiError(403, 'FORBIDDEN', 'Cannot approve your own submission', { approval: ['self_approval'] });
  if (!isApprover(ctx, request.approverRole)) throw new ApiError(403, 'FORBIDDEN', 'Not an approver', { approval: ['not_approver'] });
  const status = input.decision === 'APPROVE' ? RecordApprovalStatus.APPROVED : RecordApprovalStatus.REJECTED;
  await prisma.$transaction(async (tx) => {
    // 条件更新：并发审批只有一个成功 / conditional update: concurrent decisions, one wins
    const n = await tx.recordApproval.updateMany({ where: { id, status: RecordApprovalStatus.PENDING }, data: { status, decidedById: ctx.userId, decidedAt: new Date(), decisionComment: input.comment } });
    if (n.count !== 1) throw notPending();
    await audit(tx, { ...by(ctx), action: `${NAME[entity]}.${input.decision === 'APPROVE' ? 'approval_approve' : 'approval_reject'}`, entityType: NAME[entity], entityId: request.recordId, changes: { process: request.processName, comment: input.comment ? '[redacted]' : null } });
    const submitter = await tx.user.findFirst({ where: { id: request.submittedBy.id, organizationId: ctx.organizationId, isActive: true }, select: { id: true } });
    if (submitter) {
      await tx.notification.create({ data: { organizationId: ctx.organizationId, userId: submitter.id, type: NotificationType.RECORD_APPROVAL_DECIDED, actorId: ctx.userId, [NOTIFY_FIELD[entity]]: request.recordId, title: name.slice(0, 200) } });
    }
  });
  return prisma.recordApproval.findUniqueOrThrow({ where: { id }, select: requestSelect });
}

/**
 * 撤回：提交人或审批角色内的用户。
 * Recall: the submitter or a user with the approver role.
 */
export async function recallRecordApproval(ctx: AuthContext, id: string) {
  const { request, entity } = await requireRequest(ctx, id);
  if (request.status !== RecordApprovalStatus.PENDING) throw notPending();
  if (request.submittedBy.id !== ctx.userId && !isApprover(ctx, request.approverRole)) throw new ApiError(403, 'FORBIDDEN', 'Cannot recall this request', { approval: ['not_allowed'] });
  await prisma.$transaction(async (tx) => {
    const n = await tx.recordApproval.updateMany({ where: { id, status: RecordApprovalStatus.PENDING }, data: { status: RecordApprovalStatus.RECALLED, decidedById: ctx.userId, decidedAt: new Date() } });
    if (n.count !== 1) throw notPending();
    await audit(tx, { ...by(ctx), action: `${NAME[entity]}.approval_recall`, entityType: NAME[entity], entityId: request.recordId, changes: { process: request.processName } });
  });
  return prisma.recordApproval.findUniqueOrThrow({ where: { id }, select: requestSelect });
}

/**
 * 审批列表：待我审批（我的角色可审批的待审批请求）或我提交的；只列出当前可见的记录，附记录名称与能否审批。
 * List: pending requests my role may decide, or my submissions; visible records only, with names and canDecide.
 */
export async function listRecordApprovals(ctx: AuthContext, query: z.infer<typeof recordApprovalListSchema>): Promise<Page<unknown>> {
  const approverRoles = ([UserRole.MANAGER, UserRole.ADMIN] as UserRole[]).filter((r) => isApprover(ctx, r));
  if (query.scope === 'pending' && !approverRoles.length) return { items: [], total: 0, page: query.page, pageSize: query.pageSize };
  const where: Prisma.RecordApprovalWhereInput =
    query.scope === 'pending' ? { organizationId: ctx.organizationId, status: RecordApprovalStatus.PENDING, approverRole: { in: approverRoles } } : { organizationId: ctx.organizationId, submittedById: ctx.userId };
  const [rows, total] = await Promise.all([
    prisma.recordApproval.findMany({ where, select: requestSelect, orderBy: [{ submittedAt: 'desc' }, { id: 'asc' }], skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
    prisma.recordApproval.count({ where }),
  ]);
  const names: Record<string, string> = {};
  for (const entity of ['LEAD', 'ACCOUNT', 'DEAL'] as const) Object.assign(names, await lookupNames(ctx, entity, rows.filter((r) => r.entity === entity).map((r) => r.recordId)));
  const items = rows
    .filter((r) => names[r.recordId])
    .map((r) => ({ ...r, recordName: names[r.recordId]!, canDecide: r.status === RecordApprovalStatus.PENDING && r.submittedBy.id !== ctx.userId && isApprover(ctx, r.approverRole) }));
  return { items, total, page: query.page, pageSize: query.pageSize };
}
