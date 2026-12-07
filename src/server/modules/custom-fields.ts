/**
 * 自定义字段（对标 Zoho Custom Fields）：管理员为线索、客户、联系人、商机添加字段，值保存在记录的 custom 列。
 * - 类型：单行文本（≤255）、多行文本（≤5000）、数字（最多 16 位整数、4 位小数，按字符串保存）、日期（YYYY-MM-DD）、
 *   下拉单选（1–50 个选项）、勾选、网址（http/https）、邮箱。每个对象最多 30 个字段；字段键由服务端生成且不变。
 * - 取值：新建、编辑时随记录提交 `custom: { 字段键: 值 }`；只接受启用字段，按类型校验与规范化；值为 null 或空字符串
 *   表示清除；编辑只改提交的键。必填字段在新建时必须有值；编辑时只要提交了 custom 就检查（批量、看板等不改自定义字段
 *   的操作不受影响）。勾选字段不能设为必填。
 * - 停用字段：不显示、不能填写，已有值保留；删除字段：同时清除各记录的值。修改选项不影响已有值。
 * - 维护需 customfield.manage（管理员）并写审计；所有用户可读取定义。记录审计中文本类的值脱敏。
 * - 公式字段（#81）：只读，不保存值，按表达式由 src/lib/formula.ts 计算（详情与导出）；保存时检查语法、引用与结果类型；
 *   不能引用其他公式字段；不能必填、没有选项；被公式引用的字段不能删除；自定义模块不支持公式字段。
 * - 查找字段（#85）：关联一条线索、客户、联系人或商机（对象创建后不可改），值为记录 ID；写入时检查记录属于本组织且
 *   当前用户可见（系统写入只检查组织）；显示时按可见范围解析名称（lookups.ts）；自定义模块不支持查找字段。
 * Custom fields (cf. Zoho Custom Fields): admins add fields to leads, accounts, contacts and deals; values live in the
 * record's custom column. Types: text (≤255), text area (≤5000), number (≤16 integer and 4 decimal digits, kept as a
 * string), date, picklist (1–50 options), checkbox, URL (http/https) and email; at most 30 fields per entity; keys are
 * server-generated and immutable. Values travel as `custom: { key: value }` on create and edit; only active fields are
 * accepted, validated and normalised per type; null or an empty string clears; edits change only the keys sent.
 * Required fields must be filled on create and whenever an edit sends custom (bulk and board edits are unaffected);
 * checkboxes cannot be required. Inactive fields are hidden and read-only with values kept; deleting a field removes
 * its values everywhere; changing options leaves existing values alone. Maintenance needs customfield.manage (admins)
 * and is audited; everyone can read definitions; text-like values are redacted in record audits.
 * Formula fields (#81) are read-only, store no values and are computed from their expression by src/lib/formula.ts
 * (details and exports); saving checks syntax, references and the result type; they cannot reference other formula
 * fields, be required or have options; fields used by a formula cannot be deleted; custom modules have no formulas.
 * Lookup fields (#85) link one lead, account, contact or deal (the entity is fixed after creation) and store its id;
 * writes check the record belongs to the organization and is visible to the user (system writes check the
 * organization only); display resolves names within visibility (lookups.ts); custom modules have no lookups.
 */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '@/generated/prisma/client';
import { CustomEntity, CustomFieldType } from '@/generated/prisma/enums';
import { audit, by, REDACTED } from '../audit';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import { assertCustomWrites, CUSTOM_PREFIX, lockedCustomKeys } from '../field-security';
import { requirePermission } from '../permissions';
import { requiredText } from '../validation';
import { compileFormula, FORMULA_MAX_LENGTH, formulaFieldTypes, FormulaError, type FormulaType } from '@/lib/formula';
import { LOOKUP_ENTITIES, lookupNames, type LookupEntity } from './lookups';

/** 每个对象最多字段数 / max fields per entity */
export const MAX_CUSTOM_FIELDS = 30;
/** 审计中脱敏的类型 / types redacted in audits */
const REDACTED_TYPES = new Set<CustomFieldType>([CustomFieldType.TEXT, CustomFieldType.TEXTAREA, CustomFieldType.URL, CustomFieldType.EMAIL]);

/** 请求中的自定义值 / custom values in a request */
export const customInput = z.record(z.string().max(30), z.unknown()).optional();

/** 下拉选项（自定义模块字段共用）/ picklist options (shared with custom module fields) */
export const fieldOptions = z
  .array(requiredText(50))
  .max(50)
  .refine((v) => new Set(v.map((x) => x.toLowerCase())).size === v.length, 'duplicate_options');

/**
 * 字段定义的组合校验：下拉必须有选项、其他类型不能有选项、勾选不能必填（自定义模块字段共用）。
 * Cross-field checks of a definition: picklists need options, others have none, checkboxes cannot be required (shared
 * with custom module fields).
 */
export function checkFieldDef(v: { type: CustomFieldType; options: string[]; required: boolean }, ctx: z.RefinementCtx): void {
  if (v.type === CustomFieldType.PICKLIST && !v.options.length) ctx.addIssue({ code: 'custom', path: ['options'], message: 'required' });
  if (v.type !== CustomFieldType.PICKLIST && v.options.length) ctx.addIssue({ code: 'custom', path: ['options'], message: 'not_allowed' });
  if ((v.type === CustomFieldType.CHECKBOX || v.type === CustomFieldType.FORMULA) && v.required) ctx.addIssue({ code: 'custom', path: ['required'], message: 'not_allowed' });
}

/** 公式表达式 / formula expression */
const formulaExpression = z.string().trim().min(1).max(FORMULA_MAX_LENGTH);
/** 公式结果类型 / formula result type */
const formulaResultType = z.enum(['NUMBER', 'TEXT', 'DATE', 'BOOLEAN']);
/** 数字结果的小数位数 / decimals of a number result */
const formulaDecimals = z.number().int().min(0).max(4);

/**
 * 公式部分的组合校验：只有公式字段有表达式与结果类型；小数位数只用于数字结果（不填为 2）。
 * Formula checks: only formula fields have an expression and a result type; decimals only for number results (default 2).
 */
function checkFormulaParts(v: { type: CustomFieldType; formulaExpression?: string; formulaResultType?: string; formulaDecimals?: number }, ctx: z.RefinementCtx): void {
  if (v.type === CustomFieldType.FORMULA) {
    if (!v.formulaExpression) ctx.addIssue({ code: 'custom', path: ['formulaExpression'], message: 'required' });
    if (!v.formulaResultType) ctx.addIssue({ code: 'custom', path: ['formulaResultType'], message: 'required' });
    if (v.formulaDecimals !== undefined && v.formulaResultType !== 'NUMBER') ctx.addIssue({ code: 'custom', path: ['formulaDecimals'], message: 'not_allowed' });
  } else {
    for (const k of ['formulaExpression', 'formulaResultType', 'formulaDecimals'] as const) if (v[k] !== undefined) ctx.addIssue({ code: 'custom', path: [k], message: 'not_allowed' });
  }
}

/** 新建字段 / create a field */
export const customFieldCreateSchema = z
  .strictObject({
    entity: z.enum(CustomEntity),
    label: requiredText(50),
    type: z.enum(CustomFieldType),
    options: fieldOptions.default([]),
    required: z.boolean().default(false),
    /** 公式（仅 FORMULA）/ formula (FORMULA only) */
    formulaExpression: formulaExpression.optional(),
    formulaResultType: formulaResultType.optional(),
    formulaDecimals: formulaDecimals.optional(),
    /** 查找字段关联的对象（仅 LOOKUP）/ linked entity (LOOKUP only) */
    lookupEntity: z.enum(LOOKUP_ENTITIES).optional(),
  })
  .superRefine(checkFieldDef)
  .superRefine(checkFormulaParts)
  .superRefine((v, ctx) => {
    if ((v.type === CustomFieldType.LOOKUP) !== (v.lookupEntity !== undefined)) ctx.addIssue({ code: 'custom', path: ['lookupEntity'], message: v.type === CustomFieldType.LOOKUP ? 'required' : 'not_allowed' });
  });
/** 修改字段（类型与对象不可改；自定义模块字段共用）/ update a field (type and entity are fixed; shared with module fields) */
export const customFieldUpdateSchema = z.strictObject({ label: requiredText(50), options: fieldOptions, required: z.boolean(), isActive: z.boolean() }).partial();
/** 修改公式字段（另可改表达式、结果类型与小数位数）/ update a formula field (expression, result type and decimals too) */
export const formulaFieldUpdateSchema = customFieldUpdateSchema.extend({ formulaExpression, formulaResultType, formulaDecimals }).partial();
/** 列表 / list */
export const customFieldListSchema = z.strictObject({ entity: z.enum(CustomEntity).optional() });

const select = {
  id: true,
  entity: true,
  key: true,
  label: true,
  type: true,
  options: true,
  required: true,
  isActive: true,
  position: true,
  formulaExpression: true,
  formulaResultType: true,
  formulaDecimals: true,
  lookupEntity: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.CustomFieldSelect;
type Field = Prisma.CustomFieldGetPayload<{ select: typeof select }>;

/**
 * 检查公式：引用的字段须为本对象的标准字段或非公式的自定义字段，结果类型须一致；错误为 400 formulaExpression。
 * Check a formula: references must be standard or non-formula custom fields of the entity and the result type must
 * match; errors are 400 on formulaExpression.
 */
async function assertFormula(client: Prisma.TransactionClient, organizationId: string, entity: CustomEntity, expression: string, resultType: FormulaType, selfKey?: string): Promise<void> {
  const defs = (await client.customField.findMany({ where: { organizationId, entity }, select: { key: true, type: true, isActive: true } })).filter((d) => d.key !== selfKey);
  const formulaKeys = new Set(defs.filter((d) => d.type === CustomFieldType.FORMULA).map((d) => d.key));
  if (selfKey) formulaKeys.add(selfKey);
  try {
    // 只能引用启用的字段 / only active fields can be referenced
    compileFormula(expression, formulaFieldTypes(entity, defs.filter((d) => d.isActive)), resultType, formulaKeys);
  } catch (err) {
    if (err instanceof FormulaError) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid formula', { formulaExpression: [err.message] });
    throw err;
  }
}

/** 标签重复 / duplicate label */
function labelTaken(err: unknown): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ApiError(409, 'CONFLICT', 'Field label already exists', { label: ['taken'] });
  throw err;
}

/**
 * 字段定义（按对象与顺序）。
 * Field definitions by entity and order.
 */
export async function listCustomFields(ctx: AuthContext, query: z.infer<typeof customFieldListSchema>) {
  return { items: await prisma.customField.findMany({ where: { organizationId: ctx.organizationId, entity: query.entity }, select, orderBy: [{ entity: 'asc' }, { position: 'asc' }] }) };
}

/**
 * 新建字段（同一对象串行判断上限与顺序）。
 * Create a field (cap and position are decided under a per-entity lock).
 */
export async function createCustomField(ctx: AuthContext, input: z.infer<typeof customFieldCreateSchema>) {
  requirePermission(ctx, 'customfield.manage');
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtextextended(${`customfield:${ctx.organizationId}:${input.entity}`}, 0))`;
      const count = await tx.customField.count({ where: { organizationId: ctx.organizationId, entity: input.entity } });
      if (count >= MAX_CUSTOM_FIELDS) throw new ApiError(409, 'CONFLICT', 'Too many custom fields', { label: ['limit_reached'] });
      const last = await tx.customField.aggregate({ where: { organizationId: ctx.organizationId, entity: input.entity }, _max: { position: true } });
      const key = `cf_${randomBytes(8).toString('hex').slice(0, 8)}`;
      // 公式在同一把锁内按当时的字段检查 / the formula is checked against the fields under the same lock
      const formula = input.type === CustomFieldType.FORMULA;
      if (formula) await assertFormula(tx, ctx.organizationId, input.entity, input.formulaExpression!, input.formulaResultType!, key);
      const data = { ...input, formulaDecimals: formula && input.formulaResultType === 'NUMBER' ? (input.formulaDecimals ?? 2) : null };
      const field = await tx.customField.create({ data: { ...data, organizationId: ctx.organizationId, key, position: (last._max.position ?? -1) + 1 }, select });
      await audit(tx, {
        ...by(ctx),
        action: 'customfield.create',
        entityType: 'customfield',
        entityId: field.id,
        changes: { after: { entity: field.entity, key, label: field.label, type: field.type, options: field.options, required: field.required, ...(formula ? { formulaExpression: field.formulaExpression, formulaResultType: field.formulaResultType, formulaDecimals: field.formulaDecimals } : {}) } },
      });
      return field;
    });
  } catch (err) {
    labelTaken(err);
  }
}

/**
 * 修改字段（标签、选项、必填、启停）。
 * Update a field (label, options, required, active).
 */
export async function updateCustomField(ctx: AuthContext, id: string, input: z.infer<typeof formulaFieldUpdateSchema>) {
  requirePermission(ctx, 'customfield.manage');
  const current = await prisma.customField.findFirst({ where: { id, organizationId: ctx.organizationId }, select });
  if (!current) throw notFound();
  const formula = current.type === CustomFieldType.FORMULA;
  // 公式部分只用于公式字段；公式字段不能必填 / formula parts are for formula fields only; formulas cannot be required
  for (const k of ['formulaExpression', 'formulaResultType', 'formulaDecimals'] as const) {
    if (input[k] !== undefined && !formula) throw new ApiError(400, 'VALIDATION_ERROR', 'Not a formula field', { [k]: ['not_allowed'] });
  }
  if (input.required && formula) throw new ApiError(400, 'VALIDATION_ERROR', 'Formula fields cannot be required', { required: ['not_allowed'] });
  const data: Prisma.CustomFieldUpdateInput = { ...input };
  if (formula) {
    const resultType = (input.formulaResultType ?? current.formulaResultType) as FormulaType;
    if (input.formulaDecimals !== undefined && resultType !== 'NUMBER') throw new ApiError(400, 'VALIDATION_ERROR', 'Decimals are for numbers', { formulaDecimals: ['not_allowed'] });
    data.formulaDecimals = resultType === 'NUMBER' ? (input.formulaDecimals ?? current.formulaDecimals ?? 2) : null;
  }
  if (input.options !== undefined && current.type !== CustomFieldType.PICKLIST) throw new ApiError(400, 'VALIDATION_ERROR', 'Only picklists have options', { options: ['not_allowed'] });
  if (input.options !== undefined && !input.options.length) throw new ApiError(400, 'VALIDATION_ERROR', 'Picklists need options', { options: ['required'] });
  if (input.required && current.type === CustomFieldType.CHECKBOX) throw new ApiError(400, 'VALIDATION_ERROR', 'Checkboxes cannot be required', { required: ['not_allowed'] });
  try {
    return await prisma.$transaction(async (tx) => {
      if (formula && (input.formulaExpression !== undefined || input.formulaResultType !== undefined)) {
        await assertFormula(tx, ctx.organizationId, current.entity, input.formulaExpression ?? current.formulaExpression!, (input.formulaResultType ?? current.formulaResultType) as FormulaType, current.key);
      }
      const field = await tx.customField.update({ where: { id }, data, select });
      const fields = Object.fromEntries(
        (['label', 'options', 'required', 'isActive', 'formulaExpression', 'formulaResultType', 'formulaDecimals'] as const)
          .filter((k) => JSON.stringify(current[k]) !== JSON.stringify(field[k]))
          .map((k) => [k, [current[k], field[k]]]),
      );
      if (Object.keys(fields).length) await audit(tx, { ...by(ctx), action: 'customfield.update', entityType: 'customfield', entityId: id, changes: { key: current.key, fields } });
      return field;
    });
  } catch (err) {
    labelTaken(err);
  }
}

/**
 * 删除字段：同时清除各记录中该字段的值与字段权限设置。
 * Delete a field and remove its values from every record and its field permission settings.
 */
export async function deleteCustomField(ctx: AuthContext, id: string): Promise<{ cleared: number }> {
  requirePermission(ctx, 'customfield.manage');
  const current = await prisma.customField.findFirst({ where: { id, organizationId: ctx.organizationId }, select });
  if (!current) throw notFound();
  return prisma.$transaction(async (tx) => {
    // 与新建字段同一把锁：被公式引用的字段不能删除 / same lock as creation: fields used by a formula cannot be deleted
    await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtextextended(${`customfield:${ctx.organizationId}:${current.entity}`}, 0))`;
    const formulas = await tx.customField.findMany({ where: { organizationId: ctx.organizationId, entity: current.entity, type: CustomFieldType.FORMULA, id: { not: id } }, select: { label: true, formulaExpression: true } });
    const users = formulas.filter((f) => new RegExp(`\\{\\s*${current.key}\\s*\\}`).test(f.formulaExpression ?? ''));
    if (users.length) throw new ApiError(409, 'CONFLICT', 'The field is used by formulas', { field: users.map((f) => `used_by_formula:${f.label}`) });
    await tx.customField.delete({ where: { id } });
    const org = ctx.organizationId;
    const key = current.key;
    // 字段权限设置随字段删除 / the field's permission settings go with it
    await tx.fieldPermission.deleteMany({ where: { organizationId: org, entity: current.entity, field: CUSTOM_PREFIX + key } });
    // 表名固定，不拼接用户输入；键格式已由约束限定 / fixed table names; the key format is constrained
    const cleared =
      current.entity === CustomEntity.LEAD
        ? await tx.$executeRaw`UPDATE leads SET custom = custom - ${key} WHERE organization_id = ${org}::uuid AND custom ? ${key}`
        : current.entity === CustomEntity.ACCOUNT
          ? await tx.$executeRaw`UPDATE accounts SET custom = custom - ${key} WHERE organization_id = ${org}::uuid AND custom ? ${key}`
          : current.entity === CustomEntity.CONTACT
            ? await tx.$executeRaw`UPDATE contacts SET custom = custom - ${key} WHERE organization_id = ${org}::uuid AND custom ? ${key}`
            : await tx.$executeRaw`UPDATE deals SET custom = custom - ${key} WHERE organization_id = ${org}::uuid AND custom ? ${key}`;
    await audit(tx, { ...by(ctx), action: 'customfield.delete', entityType: 'customfield', entityId: id, changes: { before: { entity: current.entity, key, label: current.label, type: current.type }, cleared } });
    return { cleared };
  });
}

/** 读取对象的全部字段定义 / all definitions of an entity */
export function fieldsOf(organizationId: string, entity: CustomEntity, client: Prisma.TransactionClient = prisma): Promise<Field[]> {
  return client.customField.findMany({ where: { organizationId, entity }, select, orderBy: { position: 'asc' } });
}

/**
 * 校验并规范化一个值；返回 undefined 表示清除，抛出代码表示不合法。
 * Validate and normalise one value; undefined clears it; a thrown code means invalid.
 */
export function normalize(field: Pick<Field, 'type' | 'options'>, raw: unknown): unknown {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) return undefined;
  const text = (max: number) => {
    if (typeof raw !== 'string') throw 'invalid';
    const v = raw.trim();
    if (v.length > max) throw 'too_long';
    return v;
  };
  switch (field.type) {
    case CustomFieldType.TEXT:
      return text(255);
    case CustomFieldType.TEXTAREA:
      return text(5000);
    case CustomFieldType.NUMBER: {
      const v = typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
      if (!/^-?\d{1,16}(\.\d{1,4})?$/.test(v)) throw 'invalid_number';
      return new Prisma.Decimal(v).toString();
    }
    case CustomFieldType.DATE: {
      const v = text(10);
      const d = new Date(`${v}T00:00:00Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw 'invalid_date';
      return v;
    }
    case CustomFieldType.PICKLIST: {
      const v = text(50);
      if (!(field.options as string[]).includes(v)) throw 'invalid_option';
      return v;
    }
    case CustomFieldType.CHECKBOX:
      if (typeof raw !== 'boolean') throw 'invalid';
      return raw;
    case CustomFieldType.URL: {
      const v = text(500);
      if (!/^https?:\/\/\S+$/i.test(v)) throw 'invalid_url';
      return v;
    }
    case CustomFieldType.EMAIL: {
      const v = text(254);
      if (!z.email().safeParse(v).success) throw 'invalid_email';
      return v.toLowerCase();
    }
    case CustomFieldType.FORMULA:
      // 公式字段的值由表达式计算，不能填写 / formula values are computed and cannot be written
      throw 'read_only';
    case CustomFieldType.LOOKUP: {
      // 记录 ID；是否存在与可见在 resolveCustom 中检查 / a record id; existence and visibility are checked in resolveCustom
      if (typeof raw !== 'string' || !z.uuid().safeParse(raw.trim()).success) throw 'invalid';
      return raw.trim().toLowerCase();
    }
  }
}

/**
 * 合并并校验记录的自定义值：只接受启用字段；必填在新建时、或编辑提交了 custom 时检查。传入身份时按字段权限检查写入
 * （隐藏字段不能提交、只读字段只能保持原值），且不可编辑的字段不要求必填。
 * Merge and validate a record's custom values: active fields only; required fields are checked on create or when an
 * edit sends custom. With an identity, field-level security applies (hidden fields cannot be sent, read-only ones keep
 * their value) and fields the user cannot edit are not required.
 * @returns 合并后的值与定义（用于审计）/ the merged values and definitions (for auditing)
 */
export async function resolveCustom(organizationId: string, entity: CustomEntity, input: Record<string, unknown> | undefined, current: Prisma.JsonValue | null, ctx?: AuthContext) {
  const defs = await fieldsOf(organizationId, entity);
  if (ctx?.fieldRules?.[entity] && input) {
    const normalized = new Map<string, unknown>();
    for (const [key, raw] of Object.entries(input)) {
      const def = defs.find((d) => d.key === key && d.isActive);
      if (!def) continue;
      try {
        normalized.set(key, normalize(def, raw));
      } catch {
        // 不合法的值视为修改（只读字段因此拒绝）/ an invalid value counts as a change (refused on read-only fields)
        normalized.set(key, { invalid: true });
      }
    }
    const cur = current && typeof current === 'object' && !Array.isArray(current) ? (current as Record<string, unknown>) : {};
    assertCustomWrites(ctx, entity, normalized, cur);
  }
  const merged = mergeCustom(defs, input, current, ctx ? lockedCustomKeys(ctx, entity) : undefined);
  await assertLookups(organizationId, defs, input, current, merged.values, ctx);
  return merged;
}

/**
 * 查找字段：新填或改变的值须为本组织中当前用户可见的记录（没有身份时只检查组织）；未改变的旧值不再检查。
 * Lookups: new or changed values must be records of the organization visible to the user (organization only without an
 * identity); unchanged old values are not re-checked.
 * @throws ApiError 400 custom.键 lookup_not_found / custom.<key> lookup_not_found
 */
async function assertLookups(organizationId: string, defs: Field[], input: Record<string, unknown> | undefined, current: Prisma.JsonValue | null, values: Record<string, unknown>, ctx?: AuthContext) {
  const cur = current && typeof current === 'object' && !Array.isArray(current) ? (current as Record<string, unknown>) : {};
  const errors: Record<string, string[]> = {};
  for (const d of defs) {
    if (d.type !== CustomFieldType.LOOKUP || !input || !(d.key in input)) continue;
    const v = values[d.key];
    if (typeof v !== 'string' || v === cur[d.key]) continue;
    const found = await lookupNames(ctx ?? { organizationId }, d.lookupEntity as LookupEntity, [v]);
    if (!found[v]) errors[`custom.${d.key}`] = ['lookup_not_found'];
  }
  if (Object.keys(errors).length) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid lookup', errors);
}

/**
 * 按给定定义合并并校验自定义值（自定义模块的记录共用）；错误键为 custom.字段键。
 * Merge and validate custom values against the given definitions (shared with custom module records); error keys are
 * custom.<key>.
 * @param current 现有值；null 表示新建 / existing values; null on create
 * @param exempt 不检查必填的字段键（当前用户不可编辑）/ keys exempt from the required check (not editable by the user)
 */
export function mergeCustom<D extends Pick<Field, 'key' | 'type' | 'options' | 'required' | 'isActive'>>(defs: D[], input: Record<string, unknown> | undefined, current: Prisma.JsonValue | null, exempt?: Set<string>) {
  const merged: Record<string, unknown> = current && typeof current === 'object' && !Array.isArray(current) ? { ...(current as Record<string, unknown>) } : {};
  const errors: Record<string, string[]> = {};
  for (const [key, raw] of Object.entries(input ?? {})) {
    const def = defs.find((d) => d.key === key && d.isActive);
    if (!def) {
      errors[`custom.${key}`] = ['unknown_field'];
      continue;
    }
    try {
      const v = normalize(def, raw);
      if (v === undefined) delete merged[key];
      else merged[key] = v;
    } catch (code) {
      errors[`custom.${key}`] = [String(code)];
    }
  }
  if (current === null || input !== undefined) {
    for (const d of defs) if (d.isActive && d.required && !exempt?.has(d.key) && (merged[d.key] === undefined || merged[d.key] === null)) errors[`custom.${d.key}`] ??= ['required'];
  }
  if (Object.keys(errors).length) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid custom fields', errors);
  return { values: merged, defs };
}

/**
 * 自定义值的审计差异（按字段名称；文本类脱敏）。
 * Audit differences of custom values (by label; text-like values redacted).
 */
export function customDiff(defs: Pick<Field, 'key' | 'label' | 'type'>[], before: Prisma.JsonValue | null, after: Record<string, unknown>) {
  const b = (before && typeof before === 'object' && !Array.isArray(before) ? before : {}) as Record<string, unknown>;
  const out: Record<string, [unknown, unknown]> = {};
  for (const d of defs) {
    const x = b[d.key] ?? null;
    const y = after[d.key] ?? null;
    if (JSON.stringify(x) === JSON.stringify(y)) continue;
    const show = (v: unknown) => (v !== null && REDACTED_TYPES.has(d.type) ? REDACTED : v);
    out[d.label] = [show(x), show(y)];
  }
  return out;
}
