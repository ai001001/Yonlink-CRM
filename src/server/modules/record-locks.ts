/**
 * 记录锁定规则（#90，对标 Zoho 的 Record Locking）：线索、客户、商机满足规则条件时被锁定。
 * - 锁定的记录不能修改（含行内编辑、批量修改、看板拖动、流程蓝图转换）、删除（含批量删除）、转化（线索）或参与合并；
 *   商机的产品明细也不能增删改（会改变金额）。备注、跟进、附件、关注等协作操作不受影响。
 * - 按修改前的记录判断：满足条件即锁定，因此锁定后不能通过修改条件字段自行解锁。
 * - 系统管理员总是可以修改；规则可另外豁免经理、销售等角色。工作流、导入等系统改动不检查。
 * - 条件与布局规则相同（1–5 个，全部满足）；每组织最多 20 条，名称组织内不区分大小写唯一。
 * - 维护需 validation.manage（管理员、经理），写审计；任何能看到记录的人都可以查询它是否锁定。
 * - 正在审批的记录（#91）同样锁定，且对所有人（含管理员）生效，需先撤回或完成审批。
 * Record lock rules (#90, cf. Zoho Record Locking): leads, accounts and deals matching a rule are locked.
 * - Locked records cannot be edited (inline, bulk, board drags and blueprint transitions included), deleted (bulk
 *   included), converted (leads) or merged; a deal's line items cannot change either (they change the amount). Notes,
 *   activities, attachments and follows are unaffected.
 * - Judged on the record before the change: matching means locked, so a lock cannot be lifted by editing the
 *   condition fields.
 * - Admins may always edit; a rule may exempt managers, sales reps and so on. System changes (workflows, imports) are
 *   not checked.
 * - Conditions as in layout rules (1–5, all must hold); at most 20 per organization; names unique case-insensitively.
 * - Maintenance needs validation.manage (admins, managers) and is audited; anyone who can see a record may ask
 *   whether it is locked.
 * - Records awaiting approval (#91) are locked as well, for everyone including admins, until recalled or decided.
 */
import { z } from 'zod';
import { CustomEntity, Prisma, UserRole } from '@/generated/prisma/client';
import { audit, by } from '../audit';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import { requirePermission } from '../permissions';
import type { SharedEntity } from '../record-access';
import { requiredText } from '../validation';
import { conditionCatalog, conditionErrors, conditionSchema, conditionsHold } from './layout-rules';
import { lookupNames } from './lookups';

/** 每组织最多规则数 / max rules per organization */
export const MAX_LOCK_RULES = 20;

const entitySchema = z.enum(['LEAD', 'ACCOUNT', 'DEAL']);
/** 可豁免的角色（管理员总是可以修改，不需列出）/ exemptible roles (admins always may edit) */
const exemptSchema = z
  .array(z.enum([UserRole.MANAGER, UserRole.SALES, UserRole.READONLY]))
  .max(3)
  .refine((v) => new Set(v).size === v.length, { message: 'duplicate' });

const ruleFields = {
  name: requiredText(100),
  entity: entitySchema,
  conditions: z.array(conditionSchema).min(1).max(5),
  exemptRoles: exemptSchema.default([]),
  isActive: z.boolean().default(true),
};
/** 新建 / create */
export const lockRuleCreateSchema = z.strictObject(ruleFields);
/** 修改（对象不可改）/ update (the entity is fixed) */
export const lockRuleUpdateSchema = z.strictObject({ name: ruleFields.name, conditions: ruleFields.conditions, exemptRoles: exemptSchema, isActive: z.boolean() }).partial();
/** 列表 / list */
export const lockRuleListSchema = z.strictObject({ entity: entitySchema.optional() });
/** 锁定状态 / lock status */
export const lockStatusSchema = z.strictObject({ entity: entitySchema, recordId: z.uuid() });

const select = { id: true, name: true, entity: true, conditions: true, exemptRoles: true, isActive: true, createdAt: true, updatedAt: true, createdBy: { select: { id: true, name: true } } } satisfies Prisma.RecordLockRuleSelect;
const snap = (r: { name: string; entity: string; conditions: unknown; exemptRoles: string[]; isActive: boolean }) => ({ name: r.name, entity: r.entity, conditions: r.conditions, exemptRoles: r.exemptRoles, isActive: r.isActive });

/** 名称重复 / duplicate name */
function nameTaken(err: unknown): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ApiError(409, 'CONFLICT', 'Lock rule name already exists', { name: ['taken'] });
  throw err;
}

/**
 * 按目录校验条件。
 * Validate the conditions against the catalogue.
 * @throws ApiError 400 字段级错误 / field errors
 */
async function assertConditions(organizationId: string, entity: CustomEntity, conditions: z.infer<typeof conditionSchema>[]): Promise<void> {
  const errors = conditionErrors(await conditionCatalog(organizationId, entity), conditions);
  if (Object.keys(errors).length) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid lock rule', errors);
}

/**
 * 规则列表（维护者）。
 * Rules (maintainers).
 */
export async function listLockRules(ctx: AuthContext, query: z.infer<typeof lockRuleListSchema>) {
  requirePermission(ctx, 'validation.manage');
  const items = await prisma.recordLockRule.findMany({ where: { organizationId: ctx.organizationId, ...(query.entity ? { entity: query.entity } : {}) }, select, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  return { items, max: MAX_LOCK_RULES };
}

/**
 * 新建规则。
 * Create a rule.
 * @throws ApiError 409 超过上限或名称重复 / over the limit or name taken
 */
export async function createLockRule(ctx: AuthContext, input: z.infer<typeof lockRuleCreateSchema>) {
  requirePermission(ctx, 'validation.manage');
  await assertConditions(ctx.organizationId, input.entity, input.conditions);
  if ((await prisma.recordLockRule.count({ where: { organizationId: ctx.organizationId } })) >= MAX_LOCK_RULES) {
    throw new ApiError(409, 'CONFLICT', 'Too many lock rules', { rules: ['limit'] });
  }
  return prisma
    .$transaction(async (tx) => {
      const rule = await tx.recordLockRule.create({ data: { organizationId: ctx.organizationId, createdById: ctx.userId, ...input, conditions: input.conditions as Prisma.InputJsonValue }, select });
      await audit(tx, { ...by(ctx), action: 'recordlock.create', entityType: 'recordlock', entityId: rule.id, changes: { after: snap(rule) } });
      return rule;
    })
    .catch(nameTaken);
}

/**
 * 修改规则。
 * Update a rule.
 */
export async function updateLockRule(ctx: AuthContext, id: string, input: z.infer<typeof lockRuleUpdateSchema>) {
  requirePermission(ctx, 'validation.manage');
  const current = await prisma.recordLockRule.findFirst({ where: { id, organizationId: ctx.organizationId }, select });
  if (!current) throw notFound();
  if (input.conditions) await assertConditions(ctx.organizationId, current.entity, input.conditions);
  return prisma
    .$transaction(async (tx) => {
      const rule = await tx.recordLockRule.update({ where: { id }, data: { ...input, ...(input.conditions ? { conditions: input.conditions as Prisma.InputJsonValue } : {}) }, select });
      await audit(tx, { ...by(ctx), action: 'recordlock.update', entityType: 'recordlock', entityId: id, changes: { before: snap(current), after: snap(rule) } });
      return rule;
    })
    .catch(nameTaken);
}

/**
 * 删除规则。
 * Delete a rule.
 */
export async function deleteLockRule(ctx: AuthContext, id: string): Promise<void> {
  requirePermission(ctx, 'validation.manage');
  const current = await prisma.recordLockRule.findFirst({ where: { id, organizationId: ctx.organizationId }, select });
  if (!current) throw notFound();
  await prisma.$transaction(async (tx) => {
    await tx.recordLockRule.delete({ where: { id } });
    await audit(tx, { ...by(ctx), action: 'recordlock.delete', entityType: 'recordlock', entityId: id, changes: { before: snap(current) } });
  });
}

/**
 * 记录的待审批请求（#91），没有时为 null。
 * The record's pending approval request (#91), or null.
 */
export async function pendingApproval(organizationId: string, entity: SharedEntity, recordId: string, db: Prisma.TransactionClient | typeof prisma = prisma) {
  return db.recordApproval.findFirst({ where: { organizationId, entity, recordId, status: 'PENDING' }, select: { id: true, processName: true } });
}

/**
 * 锁定这条记录的第一条启用规则（按创建顺序），没有时为 null。
 * The first active rule (in creation order) locking the record, or null.
 * @param record 记录当前的值（含 custom）/ the record's current values (custom included)
 */
export async function lockingRule(organizationId: string, entity: SharedEntity, record: Record<string, unknown>, db: Prisma.TransactionClient | typeof prisma = prisma) {
  const rules = await db.recordLockRule.findMany({ where: { organizationId, entity, isActive: true }, select: { id: true, name: true, conditions: true, exemptRoles: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  if (!rules.length) return null;
  const catalog = await conditionCatalog(organizationId, entity);
  return rules.find((r) => conditionsHold(catalog, r.conditions, record, record.custom)) ?? null;
}

/** 当前用户能否修改被该规则锁定的记录 / whether the user may edit records locked by the rule */
const exempt = (ctx: AuthContext, rule: { exemptRoles: UserRole[] }) => ctx.role === UserRole.ADMIN || rule.exemptRoles.includes(ctx.role);

/**
 * 记录被锁定且当前用户不能豁免时拒绝（在修改、删除、转化、合并前调用，按修改前的记录判断）。
 * Refuse when the record is locked and the user is not exempt (call before edits, deletes, conversions and merges, on
 * the record before the change).
 * @throws ApiError 423 RECORD_LOCKED（details.rule 为规则名称）/ RECORD_LOCKED (details.rule names the rule)
 */
export async function assertNotLocked(ctx: AuthContext, entity: SharedEntity, record: Record<string, unknown>, db: Prisma.TransactionClient | typeof prisma = prisma): Promise<void> {
  // 待审批（#91）对所有人生效 / pending approvals (#91) apply to everyone
  const pending = typeof record.id === 'string' ? await pendingApproval(ctx.organizationId, entity, record.id, db) : null;
  if (pending) throw new ApiError(423, 'APPROVAL_PENDING', 'The record awaits approval', { record: ['approval_pending'], process: [pending.processName] });
  if (ctx.role === UserRole.ADMIN) return;
  const rule = await lockingRule(ctx.organizationId, entity, record, db);
  if (rule && !exempt(ctx, rule)) throw new ApiError(423, 'RECORD_LOCKED', 'The record is locked', { record: ['locked'], rule: [rule.name] });
}

/**
 * 记录的锁定状态：是否锁定、规则名称、当前用户能否修改。记录须可见，否则 404。
 * A record's lock status: locked or not, the rule name, and whether the user may still edit it. 404 unless visible.
 */
export async function lockStatus(ctx: AuthContext, input: z.infer<typeof lockStatusSchema>) {
  if (!(await lookupNames(ctx, input.entity, [input.recordId]))[input.recordId]) throw notFound();
  const where = { id: input.recordId, organizationId: ctx.organizationId };
  const record = input.entity === 'LEAD' ? await prisma.lead.findFirst({ where }) : input.entity === 'ACCOUNT' ? await prisma.account.findFirst({ where }) : await prisma.deal.findFirst({ where });
  if (!record) throw notFound();
  const rule = await lockingRule(ctx.organizationId, input.entity, record as unknown as Record<string, unknown>);
  const pending = await pendingApproval(ctx.organizationId, input.entity, input.recordId);
  return { locked: !!rule, rule: rule ? { id: rule.id, name: rule.name } : null, approvalPending: !!pending, canEdit: !pending && (!rule || exempt(ctx, rule)) };
}

/**
 * 按 ID 读取记录后检查锁定（调用方已确认记录可见）。
 * Load the record by id and check its lock (the caller has checked visibility).
 */
export async function assertIdNotLocked(ctx: AuthContext, entity: SharedEntity, id: string): Promise<void> {
  const where = { id, organizationId: ctx.organizationId };
  const record = entity === 'LEAD' ? await prisma.lead.findFirst({ where }) : entity === 'ACCOUNT' ? await prisma.account.findFirst({ where }) : await prisma.deal.findFirst({ where });
  if (record) await assertNotLocked(ctx, entity, record as unknown as Record<string, unknown>);
}
