/**
 * 批量操作（参考 Zoho Mass Update / Mass Delete）：逐条调用单条记录的应用服务，
 * 因此权限、可见范围、业务规则与审计日志与单条操作完全一致；允许部分成功并逐条返回失败原因。
 * Bulk actions (cf. Zoho Mass Update / Mass Delete): each record goes through the single-record service,
 * so permissions, visibility, business rules and audit logs are identical; partial success is allowed
 * and every failure is reported with its reason.
 */
import { z } from 'zod';
import { type CustomEntity, DealStage, LeadStatus } from '@/generated/prisma/enums';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, type ErrorCode } from '../errors';
import { toApiError } from '../http';
import { assertOwnerAssignable, requirePermission } from '../permissions';
import { resolveOwner } from '../validation';
import { accountUpdateSchema, deleteAccount, updateAccount } from './accounts';
import { deleteActivity, updateActivity } from './activities';
import { reassignLead } from './assignment-rules';
import { dealUpdateSchema, deleteDeal, updateDeal } from './deals';
import { deleteLead, leadUpdateSchema, updateLead } from './leads';
import { fieldsOf } from './custom-fields';
import { changeRecordTags, type TaggableEntity } from './tags';

/** 单次最多处理的记录数 / Maximum records per request */
export const BULK_MAX = 200;

/** 记录 ID 列表（自动去重）/ Record ids (deduplicated) */
const ids = z
  .array(z.uuid())
  .min(1)
  .max(BULK_MAX)
  .transform((v) => [...new Set(v)]);

const assign = z.strictObject({ action: z.literal('assign'), ids, ownerId: z.uuid().nullable() });
const remove = z.strictObject({ action: z.literal('delete'), ids });
const tagAdd = z.strictObject({ action: z.literal('tag_add'), ids, tagId: z.uuid() });
const tagRemove = z.strictObject({ action: z.literal('tag_remove'), ids, tagId: z.uuid() });
/** 批量修改任意字段（#98）：标准字段白名单或 custom.<键>；值按单条修改的规则校验 / mass update (#98): whitelisted fields or custom.<key> */
const update = z.strictObject({ action: z.literal('update'), ids, field: z.string().min(1).max(60), value: z.unknown() });

/** 可批量修改的标准字段（名称与负责人不在其中：负责人用“指派”）/ standard fields for mass update (not name; owners use "assign") */
export const MASS_UPDATE_FIELDS: Record<CustomEntity, readonly string[]> = {
  LEAD: ['company', 'title', 'phone', 'mobile', 'email', 'source', 'status', 'description', 'emailOptOut', 'campaignId'],
  ACCOUNT: ['industry', 'phone', 'website', 'address', 'description'],
  DEAL: ['stage', 'amount', 'currency', 'expectedCloseDate', 'description', 'campaignId'],
  CONTACT: [],
};

/** 线索批量操作 / Lead bulk actions */
export const leadBulkSchema = z.discriminatedUnion('action', [
  assign,
  z.strictObject({ action: z.literal('status'), ids, status: z.enum(LeadStatus).exclude([LeadStatus.CONVERTED]) }),
  /** 按分配规则重新分配 / reassign by the assignment rules */
  z.strictObject({ action: z.literal('assign_rule'), ids }),
  remove,
  tagAdd,
  tagRemove,
  update,
]);
/** 客户批量操作 / Account bulk actions */
export const accountBulkSchema = z.discriminatedUnion('action', [assign, remove, tagAdd, tagRemove, update]);
/** 商机批量操作 / Deal bulk actions */
export const dealBulkSchema = z.discriminatedUnion('action', [
  assign,
  z.strictObject({ action: z.literal('stage'), ids, stage: z.enum(DealStage) }),
  remove,
  tagAdd,
  tagRemove,
  update,
]);
/** 跟进批量操作 / Activity bulk actions */
export const activityBulkSchema = z.discriminatedUnion('action', [assign, z.strictObject({ action: z.literal('complete'), ids, completed: z.boolean() }), remove]);

/** 批量结果 / Bulk result */
export interface BulkResult {
  succeeded: string[];
  failed: { id: string; code: ErrorCode; message: string }[];
}

/**
 * 逐条执行，收集成功与失败（每条记录独立事务，互不影响）。
 * Run per record and collect successes and failures (each record has its own transaction).
 */
export async function runBulk(list: string[], fn: (id: string) => Promise<unknown>): Promise<BulkResult> {
  const result: BulkResult = { succeeded: [], failed: [] };
  for (const id of list) {
    try {
      await fn(id);
      result.succeeded.push(id);
    } catch (err) {
      const e = toApiError(err);
      result.failed.push({ id, code: e.code, message: e.message });
    }
  }
  return result;
}

/**
 * 整批前置检查：删除需删除权限；指派需能指派给该负责人且负责人属于本组织（失败则整批拒绝）。
 * Whole-batch checks: delete permission; assignability and owner validity (fail the whole request).
 */
async function precheck(ctx: AuthContext, input: { action: string; ownerId?: string | null; tagId?: string }): Promise<void> {
  if (input.action === 'delete') requirePermission(ctx, 'record.delete');
  if (input.action === 'assign_rule') requirePermission(ctx, 'owner.assign');
  if (input.tagId) {
    // 标签必须属于本组织（失败则整批拒绝）/ the tag must belong to this organization
    if (!(await prisma.tag.count({ where: { id: input.tagId, organizationId: ctx.organizationId } }))) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid tag', { tagId: ['not_found'] });
    }
  }
  if (input.action === 'assign') {
    assertOwnerAssignable(ctx, input.ownerId ?? null);
    await resolveOwner(ctx.organizationId, input.ownerId ?? null, null);
  }
}

/**
 * 批量修改的请求体（整批先校验）：字段须在白名单内或为启用的自定义字段，值按单条修改的输入规则校验。
 * The mass-update body (validated for the whole batch first): the field must be whitelisted or an active custom
 * field, and the value must pass the single-record update rules.
 * @throws ApiError 400 field invalid_field / value 字段错误 / field invalid_field or value errors
 */
async function massBody(ctx: AuthContext, entity: CustomEntity, input: { field: string; value: unknown }, schema: z.ZodType<unknown>): Promise<Record<string, unknown>> {
  let body: Record<string, unknown>;
  if (input.field.startsWith('custom.')) {
    const key = input.field.slice(7);
    const def = (await fieldsOf(ctx.organizationId, entity)).find((d) => d.key === key && d.isActive);
    if (!def || def.type === 'FORMULA' || def.type === 'AUTO_NUMBER') throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid field', { field: ['invalid_field'] });
    body = { custom: { [key]: input.value } };
  } else {
    if (!MASS_UPDATE_FIELDS[entity].includes(input.field)) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid field', { field: ['invalid_field'] });
    body = { [input.field]: input.value };
  }
  const r = schema.safeParse(body);
  if (!r.success) {
    const details: Record<string, string[]> = {};
    for (const issue of r.error.issues) (details[issue.path.length ? `value.${issue.path.join('.')}` : 'value'] ??= []).push(issue.message);
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid value', details);
  }
  return r.data as Record<string, unknown>;
}

/**
 * 批量加/减标签（逐条按记录编辑权限）。
 * Bulk add/remove a tag (per-record edit rights).
 */
function bulkTag(ctx: AuthContext, entity: TaggableEntity, input: { action: 'tag_add' | 'tag_remove'; ids: string[]; tagId: string }) {
  return runBulk(input.ids, (id) =>
    changeRecordTags(ctx, entity, id, (current) => (input.action === 'tag_add' ? [...current, input.tagId] : current.filter((t) => t !== input.tagId))),
  );
}

/** 线索批量操作 / Bulk actions on leads */
export async function bulkLeads(ctx: AuthContext, input: z.infer<typeof leadBulkSchema>): Promise<BulkResult> {
  await precheck(ctx, input);
  switch (input.action) {
    case 'assign':
      return runBulk(input.ids, (id) => updateLead(ctx, id, { ownerId: input.ownerId }));
    case 'status':
      return runBulk(input.ids, (id) => updateLead(ctx, id, { status: input.status }));
    case 'assign_rule':
      return runBulk(input.ids, (id) => reassignLead(ctx, id));
    case 'delete':
      return runBulk(input.ids, (id) => deleteLead(ctx, id));
    case 'tag_add':
    case 'tag_remove':
      return bulkTag(ctx, 'lead', input);
    case 'update': {
      const body = (await massBody(ctx, 'LEAD', input, leadUpdateSchema)) as z.infer<typeof leadUpdateSchema>;
      return runBulk(input.ids, (id) => updateLead(ctx, id, body));
    }
  }
}

/** 客户批量操作 / Bulk actions on accounts */
export async function bulkAccounts(ctx: AuthContext, input: z.infer<typeof accountBulkSchema>): Promise<BulkResult> {
  await precheck(ctx, input);
  switch (input.action) {
    case 'assign':
      return runBulk(input.ids, (id) => updateAccount(ctx, id, { ownerId: input.ownerId }));
    case 'delete':
      return runBulk(input.ids, (id) => deleteAccount(ctx, id));
    case 'tag_add':
    case 'tag_remove':
      return bulkTag(ctx, 'account', input);
    case 'update': {
      const body = (await massBody(ctx, 'ACCOUNT', input, accountUpdateSchema)) as z.infer<typeof accountUpdateSchema>;
      return runBulk(input.ids, (id) => updateAccount(ctx, id, body));
    }
  }
}

/** 商机批量操作 / Bulk actions on deals */
export async function bulkDeals(ctx: AuthContext, input: z.infer<typeof dealBulkSchema>): Promise<BulkResult> {
  await precheck(ctx, input);
  switch (input.action) {
    case 'assign':
      return runBulk(input.ids, (id) => updateDeal(ctx, id, { ownerId: input.ownerId }));
    case 'stage':
      return runBulk(input.ids, (id) => updateDeal(ctx, id, { stage: input.stage }));
    case 'delete':
      return runBulk(input.ids, (id) => deleteDeal(ctx, id));
    case 'tag_add':
    case 'tag_remove':
      return bulkTag(ctx, 'deal', input);
    case 'update': {
      const body = (await massBody(ctx, 'DEAL', input, dealUpdateSchema)) as z.infer<typeof dealUpdateSchema>;
      return runBulk(input.ids, (id) => updateDeal(ctx, id, body));
    }
  }
}

/** 跟进批量操作 / Bulk actions on activities */
export async function bulkActivities(ctx: AuthContext, input: z.infer<typeof activityBulkSchema>): Promise<BulkResult> {
  await precheck(ctx, input);
  switch (input.action) {
    case 'assign':
      return runBulk(input.ids, (id) => updateActivity(ctx, id, { ownerId: input.ownerId }));
    case 'complete':
      return runBulk(input.ids, (id) => updateActivity(ctx, id, { completed: input.completed }));
    case 'delete':
      return runBulk(input.ids, (id) => deleteActivity(ctx, id));
  }
}
