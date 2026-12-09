/**
 * 布局规则（#78，对标 Zoho Layout Rules）：线索、客户、联系人、商机的表单在满足条件时显示某些字段、要求某些字段必填。
 * - 条件（1–5 个，全部满足）：下拉类字段（含自定义下拉、勾选）等于 / 不等于 / 为空 / 不为空；文本、数字、日期、负责人等
 *   只能为空 / 不为空。条件字段不能同时是目标字段。
 * - 目标：各对象的可选标准字段与启用的自定义字段（custom.<键>）。“显示”的字段平时隐藏，只在条件满足时显示（只影响
 *   界面）；“必填”的字段在条件满足时必须有值，由服务端在新建、修改时按写入后的值强制（与验证规则相同的入口：网页表单、
 *   导入、线索转化与工作流做出的系统改动不检查）。对当前用户隐藏或只读的字段不要求（用户无法填写）。
 * - 维护：所有用户可读启用的规则（表单需要）；新建、修改、启停、删除需 validation.manage（管理员、经理），写审计；
 *   每组织最多 50 条；名称组织内不区分大小写唯一。
 * Layout rules (#78, cf. Zoho Layout Rules): when conditions hold, lead, account, contact and deal forms show some
 * fields and require others. Conditions (1–5, all must hold): picklist-like fields (custom picklists and checkboxes
 * included) equal / not equal / empty / not empty; text, number, date and owner fields only empty / not empty. A
 * condition field cannot also be a target. Targets: each entity's optional standard fields and active custom fields
 * (custom.<key>). "Show" fields stay hidden until the conditions hold (UI only); "require" fields must have a value
 * then, enforced server-side on create and update against the written values (same entry points as validation rules:
 * web forms, imports, lead conversion and workflow changes are not checked). Fields hidden or read-only for the user
 * are not required (they cannot be filled). Everyone reads active rules (forms need them); maintenance needs
 * validation.manage (admins, managers) and is audited; at most 50 per organization; names unique case-insensitively.
 */
import { z } from 'zod';
import { CustomEntity, Prisma } from '@/generated/prisma/client';
import { audit, by } from '../audit';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import { hiddenCustomKeys, lockedCustomKeys, lockedFields } from '../field-security';
import { can, requirePermission } from '../permissions';
import { requiredText } from '../validation';
import { fieldsOf } from './custom-fields';
import { CONDITION_FIELDS, evaluate, type FieldDef } from './workflows';

/** 每组织最多规则数 / max rules per organization */
export const MAX_LAYOUT_RULES = 50;
/** 自定义字段前缀 / custom field prefix */
const CUSTOM = 'custom.';
/** 下拉类字段可用的比较 / operators for picklist-like fields */
const ENUM_OPS = ['EQUALS', 'NOT_EQUALS', 'IS_EMPTY', 'NOT_EMPTY'];
/** 其他字段可用的比较 / operators for other fields */
const EMPTY_OPS = ['IS_EMPTY', 'NOT_EMPTY'];

const omit = (f: Record<string, FieldDef>, keys: string[]) => Object.fromEntries(Object.entries(f).filter(([k]) => !keys.includes(k)));

/** 标准条件字段（不含写入后才计算的评分）/ standard condition fields (no score, computed after the write) */
const STANDARD_CONDITIONS: Record<CustomEntity, Record<string, FieldDef>> = {
  LEAD: { ...omit(CONDITION_FIELDS.LEAD, ['score']), mobile: { type: 'text' } },
  ACCOUNT: omit(CONDITION_FIELDS.ACCOUNT, ['score']),
  CONTACT: { name: { type: 'text' }, title: { type: 'text' }, phone: { type: 'text' }, email: { type: 'text' }, isPrimary: { type: 'enum', values: ['true', 'false'] } },
  DEAL: { ...omit(CONDITION_FIELDS.DEAL, ['score']), expectedCloseDate: { type: 'date' } },
};

/** 可作为目标的标准字段（可选字段）/ standard fields usable as targets (optional fields) */
export const STANDARD_TARGETS: Record<CustomEntity, readonly string[]> = {
  LEAD: ['company', 'title', 'phone', 'mobile', 'email', 'source', 'description', 'campaignId'],
  ACCOUNT: ['industry', 'phone', 'website', 'address', 'description'],
  CONTACT: ['title', 'phone', 'email'],
  DEAL: ['expectedCloseDate', 'description', 'campaignId'],
};

/** 字段目录 / field catalogue */
interface Catalog {
  conditions: Record<string, FieldDef>;
  targets: Set<string>;
}

/**
 * 某对象的字段目录：标准字段加启用的自定义字段。
 * An entity's catalogue: standard fields plus active custom fields.
 */
async function catalogOf(organizationId: string, entity: CustomEntity): Promise<Catalog> {
  const conditions: Record<string, FieldDef> = { ...STANDARD_CONDITIONS[entity] };
  const targets = new Set(STANDARD_TARGETS[entity]);
  for (const d of await fieldsOf(organizationId, entity)) {
    // 公式字段只读且不保存值，不能作条件或目标 / formula fields are read-only and unstored: neither conditions nor targets
    // 自动编号（#88）由系统生成，同样排除 / auto-numbers (#88) are system-generated: excluded too
    if (!d.isActive || d.type === 'FORMULA' || d.type === 'AUTO_NUMBER') continue;
    const key = CUSTOM + d.key;
    targets.add(key);
    // 多选与关联用户（#88）只能作目标，不作条件 / multi-selects and users (#88) are targets only, not conditions
    if (d.type === 'MULTI_PICKLIST' || d.type === 'USER') continue;
    conditions[key] =
      d.type === 'PICKLIST'
        ? { type: 'enum', values: d.options as string[] }
        : d.type === 'CHECKBOX'
          ? { type: 'enum', values: ['true', 'false'] }
          : d.type === 'NUMBER' || d.type === 'CURRENCY' || d.type === 'PERCENT'
            ? { type: 'number' }
            : d.type === 'DATE'
              ? { type: 'date' }
              : { type: 'text' };
  }
  return { conditions, targets };
}

/**
 * 某对象的字段目录（设置页使用）：条件字段（类型与取值）与目标字段；自定义字段带名称。
 * An entity's catalogue for the settings page: condition fields (type and values) and targets; custom fields carry
 * their labels.
 */
export async function layoutCatalog(ctx: AuthContext, entity: CustomEntity) {
  const cat = await catalogOf(ctx.organizationId, entity);
  const labels = new Map((await fieldsOf(ctx.organizationId, entity)).map((d) => [CUSTOM + d.key, d.label]));
  return {
    conditions: Object.fromEntries(Object.entries(cat.conditions).map(([k, d]) => [k, { type: d.type, values: d.values, extensible: d.extensible, label: labels.get(k) ?? null, ops: d.type === 'enum' ? ENUM_OPS : EMPTY_OPS }])),
    targets: [...cat.targets].map((k) => ({ key: k, label: labels.get(k) ?? null })),
  };
}

/** 单个条件（记录锁定规则 #90 共用）/ one condition (shared with record lock rules, #90) */
export const conditionSchema = z.strictObject({ field: z.string().max(40), op: z.enum(['EQUALS', 'NOT_EQUALS', 'IS_EMPTY', 'NOT_EMPTY']), value: z.string().trim().max(200).optional() });
export type Condition = z.infer<typeof conditionSchema>;

/**
 * 某对象可用作条件的字段（记录锁定规则共用）。
 * An entity's condition fields (shared with record lock rules).
 */
export async function conditionCatalog(organizationId: string, entity: CustomEntity): Promise<Record<string, FieldDef>> {
  return (await catalogOf(organizationId, entity)).conditions;
}

/**
 * 按目录校验条件，返回以 conditions.序号.属性 为键的错误（没有错误时为空）。
 * Validate conditions against the catalogue; errors keyed conditions.<index>.<part> (empty when valid).
 */
export function conditionErrors(conditions: Record<string, FieldDef>, list: readonly Condition[]): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const add = (k: string, m: string) => (errors[k] ??= []).push(m);
  list.forEach((c, i) => {
    const def = conditions[c.field];
    if (!def) return add(`conditions.${i}.field`, 'invalid_field');
    const ops = def.type === 'enum' ? ENUM_OPS : EMPTY_OPS;
    if (!ops.includes(c.op)) return add(`conditions.${i}.op`, 'invalid_op');
    const needs = c.op === 'EQUALS' || c.op === 'NOT_EQUALS';
    if (needs && !c.value) add(`conditions.${i}.value`, 'required');
    if (!needs && c.value) add(`conditions.${i}.value`, 'not_allowed');
    if (needs && c.value && !(def.values ?? []).includes(c.value) && !(def.extensible && /^C_[A-Z0-9_]{1,40}$/.test(c.value))) add(`conditions.${i}.value`, 'invalid_value');
  });
  return errors;
}

/**
 * 条件是否全部成立；保存的条件格式不对或引用的字段已停用、删除时不成立。
 * Whether all conditions hold; malformed stored conditions or conditions on removed fields do not hold.
 */
export function conditionsHold(conditions: Record<string, FieldDef>, stored: unknown, record: Record<string, unknown>, custom: unknown): boolean {
  const parsed = z.array(conditionSchema).min(1).safeParse(stored);
  if (!parsed.success) return false;
  const values = (custom && typeof custom === 'object' ? custom : {}) as Record<string, unknown>;
  return parsed.data.every((c) => conditions[c.field] && evaluate(conditions[c.field], c, valueOf(record, values, c.field)));
}
const fieldList = z.array(z.string().max(40)).max(20).default([]);

const ruleFields = {
  name: requiredText(100),
  entity: z.enum(CustomEntity),
  conditions: z.array(conditionSchema).min(1).max(5),
  showFields: fieldList,
  requireFields: fieldList,
  isActive: z.boolean().default(true),
};
/** 新建 / create */
export const layoutRuleCreateSchema = z.strictObject(ruleFields);
/** 修改（对象不可改）/ update (the entity is fixed) */
export const layoutRuleUpdateSchema = z.strictObject({ ...ruleFields, showFields: z.array(z.string().max(40)).max(20), requireFields: z.array(z.string().max(40)).max(20), isActive: z.boolean() }).partial();
/** 列表 / list */
export const layoutRuleListSchema = z.strictObject({ entity: z.enum(CustomEntity).optional() });

/**
 * 按目录校验条件与目标。
 * Validate conditions and targets against the catalogue.
 * @throws ApiError 400 字段级错误 / field errors
 */
async function assertRule(organizationId: string, v: { entity: CustomEntity; conditions: Condition[]; showFields: string[]; requireFields: string[] }): Promise<void> {
  const cat = await catalogOf(organizationId, v.entity);
  const errors = conditionErrors(cat.conditions, v.conditions);
  const add = (k: string, m: string) => (errors[k] ??= []).push(m);
  if (!v.showFields.length && !v.requireFields.length) add('showFields', 'required');
  const triggers = new Set(v.conditions.map((c) => c.field));
  for (const key of ['showFields', 'requireFields'] as const) {
    if (new Set(v[key]).size !== v[key].length) add(key, 'duplicate');
    v[key].forEach((f, i) => {
      if (!cat.targets.has(f)) add(`${key}.${i}`, 'invalid_field');
      else if (triggers.has(f)) add(`${key}.${i}`, 'is_condition');
    });
  }
  if (Object.keys(errors).length) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid layout rule', errors);
}

const select = { id: true, name: true, entity: true, conditions: true, showFields: true, requireFields: true, isActive: true, createdAt: true, updatedAt: true, createdBy: { select: { id: true, name: true } } } satisfies Prisma.LayoutRuleSelect;
const snap = (r: { name: string; entity: string; conditions: unknown; showFields: string[]; requireFields: string[]; isActive: boolean }) => ({ name: r.name, entity: r.entity, conditions: r.conditions, showFields: r.showFields, requireFields: r.requireFields, isActive: r.isActive });

/** 名称重复 / duplicate name */
function nameTaken(err: unknown): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ApiError(409, 'CONFLICT', 'Layout rule name already exists', { name: ['taken'] });
  throw err;
}

/**
 * 规则列表：维护者看全部，其他用户只看启用的（表单使用）。
 * Rules: maintainers see all, others only active ones (used by forms).
 */
export async function listLayoutRules(ctx: AuthContext, query: z.infer<typeof layoutRuleListSchema>) {
  const all = can(ctx, 'validation.manage');
  return { items: await prisma.layoutRule.findMany({ where: { organizationId: ctx.organizationId, entity: query.entity, ...(all ? {} : { isActive: true }) }, select, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }) };
}

/**
 * 新建规则。
 * Create a rule.
 */
export async function createLayoutRule(ctx: AuthContext, input: z.infer<typeof layoutRuleCreateSchema>) {
  requirePermission(ctx, 'validation.manage');
  await assertRule(ctx.organizationId, input);
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtextextended(${`layoutrule:${ctx.organizationId}`}, 0))`;
      if ((await tx.layoutRule.count({ where: { organizationId: ctx.organizationId } })) >= MAX_LAYOUT_RULES) throw new ApiError(409, 'CONFLICT', 'Too many layout rules', { name: ['limit_reached'] });
      const r = await tx.layoutRule.create({ data: { ...input, organizationId: ctx.organizationId, createdById: ctx.userId }, select });
      await audit(tx, { ...by(ctx), action: 'layoutrule.create', entityType: 'layoutrule', entityId: r.id, changes: { after: snap(r) } });
      return r;
    });
  } catch (err) {
    nameTaken(err);
  }
}

/**
 * 修改规则（含只启停）。
 * Update a rule (including toggling only).
 */
export async function updateLayoutRule(ctx: AuthContext, id: string, input: z.infer<typeof layoutRuleUpdateSchema>) {
  requirePermission(ctx, 'validation.manage');
  const current = await prisma.layoutRule.findFirst({ where: { id, organizationId: ctx.organizationId }, select });
  if (!current) throw notFound();
  if (input.entity && input.entity !== current.entity) throw new ApiError(400, 'VALIDATION_ERROR', 'Entity cannot change', { entity: ['immutable'] });
  const next = { entity: current.entity, conditions: input.conditions ?? (current.conditions as Condition[]), showFields: input.showFields ?? current.showFields, requireFields: input.requireFields ?? current.requireFields };
  if (input.conditions || input.showFields || input.requireFields) await assertRule(ctx.organizationId, next);
  const { entity: _e, ...data } = input;
  void _e;
  try {
    return await prisma.$transaction(async (tx) => {
      const r = await tx.layoutRule.update({ where: { id }, data, select });
      const before = snap(current);
      const after = snap(r);
      const fields = Object.fromEntries((Object.keys(after) as (keyof typeof after)[]).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k])).map((k) => [k, [before[k], after[k]]]));
      if (Object.keys(fields).length) await audit(tx, { ...by(ctx), action: 'layoutrule.update', entityType: 'layoutrule', entityId: id, changes: { name: r.name, fields } });
      return r;
    });
  } catch (err) {
    nameTaken(err);
  }
}

/**
 * 删除规则。
 * Delete a rule.
 */
export async function deleteLayoutRule(ctx: AuthContext, id: string): Promise<void> {
  requirePermission(ctx, 'validation.manage');
  const current = await prisma.layoutRule.findFirst({ where: { id, organizationId: ctx.organizationId }, select });
  if (!current) throw notFound();
  await prisma.$transaction(async (tx) => {
    await tx.layoutRule.delete({ where: { id } });
    await audit(tx, { ...by(ctx), action: 'layoutrule.delete', entityType: 'layoutrule', entityId: id, changes: { before: snap(current) } });
  });
}

/**
 * 记录中某字段的值（自定义字段从 custom 取）。
 * A field's value on a record (custom fields from `custom`).
 */
const valueOf = (record: Record<string, unknown>, custom: Record<string, unknown>, field: string) => (field.startsWith(CUSTOM) ? custom[field.slice(CUSTOM.length)] : record[field]);

/** 是否为空 / whether a value is empty */
const isEmpty = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && !v.length);

/**
 * 按启用的规则检查写入后的记录：满足条件的规则要求的字段必须有值；对用户隐藏或只读的字段不要求。
 * Check the record as written: fields required by rules whose conditions hold must have values; fields hidden or
 * read-only for the user are not required.
 * @throws ApiError 400 字段级错误 layout_required / field errors layout_required
 */
export async function assertLayoutRules(ctx: AuthContext, entity: CustomEntity, record: Record<string, unknown>, custom: unknown): Promise<void> {
  const rules = await prisma.layoutRule.findMany({ where: { organizationId: ctx.organizationId, entity, isActive: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  if (!rules.some((r) => r.requireFields.length)) return;
  const cat = await catalogOf(ctx.organizationId, entity);
  const values = (custom && typeof custom === 'object' ? custom : {}) as Record<string, unknown>;
  const locked = new Set([...lockedFields(ctx, entity), ...[...lockedCustomKeys(ctx, entity), ...hiddenCustomKeys(ctx, entity)].map((k) => CUSTOM + k)]);
  const errors: Record<string, string[]> = {};
  for (const r of rules) {
    const conditions = z.array(conditionSchema).safeParse(r.conditions);
    if (!conditions.success) continue; // 防御：保存时已校验 / defensive; validated on save
    // 条件引用的字段已停用或删除：条件不成立 / a condition on a removed field does not hold
    if (!conditions.data.every((c) => cat.conditions[c.field] && evaluate(cat.conditions[c.field], c, valueOf(record, values, c.field)))) continue;
    for (const f of r.requireFields) {
      if (!cat.targets.has(f) || locked.has(f)) continue;
      if (isEmpty(valueOf(record, values, f)) && !(errors[f] ?? []).length) errors[f] = ['layout_required'];
    }
  }
  if (Object.keys(errors).length) throw new ApiError(400, 'VALIDATION_ERROR', 'Required by layout rules', errors);
}
