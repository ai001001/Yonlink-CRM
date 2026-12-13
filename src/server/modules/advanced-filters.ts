/**
 * 高级筛选（#96，对标 Zoho 的 Advanced Filters）：线索、客户、商机列表按多个字段组合筛选（全部满足），可存入视图。
 * - 条件最多 10 个，以 JSON 字符串放在列表查询参数 adv 中（视图同样保存为字符串）。
 * - 标准字段：文本（包含、等于、开头是、为空、不为空，不区分大小写）；下拉（等于、不等于、为空、不为空）；数字（等于、
 *   大于、小于、介于、为空）；日期（早于、晚于、介于、最近 N 天、为空）；负责人（等于某人、等于我、为空）。
 * - 自定义字段（启用的）：等于、包含、为空、不为空（数字、日期等按保存的文本比较）。
 * - 对当前用户隐藏的字段不能作为条件（返回 400），避免借筛选推测隐藏的值。
 * Advanced filters (#96, cf. Zoho Advanced Filters): lead, account and deal lists filtered by several fields (all must
 * hold), savable in views.
 * - Up to 10 conditions as a JSON string in the list query parameter adv (views store the same string).
 * - Standard fields: text (contains, equals, starts with, empty, not empty; case-insensitive); picklists (equals, not
 *   equals, empty, not empty); numbers (equals, greater, less, between, empty); dates (before, after, between, last N
 *   days, empty); owner (a user, me, empty).
 * - Active custom fields: equals, contains, empty, not empty (numbers and dates compare as stored text).
 * - Fields hidden from the user cannot be used (400), so filters cannot probe hidden values.
 */
import { z } from 'zod';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError } from '../errors';
import { hiddenCustomKeys, hiddenFields } from '../field-security';
import { fieldsOf } from './custom-fields';

/** 支持高级筛选的对象 / entities with advanced filters */
export type AdvEntity = 'LEAD' | 'ACCOUNT' | 'DEAL';
/** 对象 → 表名（白名单）/ entity → table (whitelist) */
const TABLE: Record<AdvEntity, string> = { LEAD: 'leads', ACCOUNT: 'accounts', DEAL: 'deals' };
/** 最多条件数 / max conditions */
export const MAX_ADV = 10;

type Kind = 'text' | 'enum' | 'number' | 'date' | 'owner';
/** 各类型可用的比较 / operators per kind */
export const ADV_OPS: Record<Kind | 'custom', readonly string[]> = {
  text: ['CONTAINS', 'EQUALS', 'STARTS_WITH', 'IS_EMPTY', 'NOT_EMPTY'],
  enum: ['EQUALS', 'NOT_EQUALS', 'IS_EMPTY', 'NOT_EMPTY'],
  number: ['EQUALS', 'GT', 'LT', 'BETWEEN', 'IS_EMPTY'],
  date: ['BEFORE', 'AFTER', 'BETWEEN', 'LAST_DAYS', 'IS_EMPTY'],
  owner: ['EQUALS', 'ME', 'IS_EMPTY'],
  custom: ['EQUALS', 'CONTAINS', 'IS_EMPTY', 'NOT_EMPTY'],
};

/** 标准字段目录 / standard field catalogue */
export const ADV_FIELDS: Record<AdvEntity, Record<string, Kind>> = {
  LEAD: { name: 'text', company: 'text', title: 'text', phone: 'text', mobile: 'text', email: 'text', description: 'text', source: 'enum', status: 'enum', score: 'number', createdAt: 'date', updatedAt: 'date', ownerId: 'owner' },
  ACCOUNT: { name: 'text', phone: 'text', website: 'text', address: 'text', description: 'text', industry: 'enum', score: 'number', createdAt: 'date', updatedAt: 'date', ownerId: 'owner' },
  DEAL: { name: 'text', description: 'text', stage: 'enum', currency: 'enum', amount: 'number', score: 'number', expectedCloseDate: 'date', createdAt: 'date', updatedAt: 'date', ownerId: 'owner' },
};
/** 必填（不会为空）的标准字段 / required standard fields (never empty) */
const REQUIRED = new Set(['name', 'status', 'stage', 'currency', 'amount', 'score', 'createdAt', 'updatedAt']);

const conditionSchema = z.strictObject({
  field: z.string().min(1).max(60),
  op: z.string().min(1).max(20),
  value: z.string().trim().max(200).optional(),
  value2: z.string().trim().max(200).optional(),
});
export type AdvCondition = z.infer<typeof conditionSchema>;

/** 列表查询参数 adv（JSON 字符串）/ the adv list query parameter (a JSON string) */
export const advParam = z.string().max(6000).optional();

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const NUMBER = /^-?\d{1,16}(\.\d{1,4})?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 字段级错误 / a field error */
const invalid = (i: number, part: string, code: string) => new ApiError(400, 'VALIDATION_ERROR', 'Invalid advanced filter', { [`adv.${i}.${part}`]: [code] });

/**
 * 解析并校验 adv，返回 Prisma 条件（没有条件时为空对象）。
 * Parse and validate adv into a Prisma condition (an empty object without conditions).
 * @throws ApiError 400 adv.序号.部分 / adv.<index>.<part>
 */
export async function advancedWhere(ctx: AuthContext, entity: AdvEntity, adv: string | undefined): Promise<Record<string, unknown>> {
  if (!adv) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(adv);
  } catch {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid advanced filter', { adv: ['invalid_json'] });
  }
  const parsed = z.array(conditionSchema).max(MAX_ADV).safeParse(raw);
  if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid advanced filter', { adv: ['invalid'] });
  if (!parsed.data.length) return {};
  const hidden = new Set(hiddenFields(ctx, entity));
  const hiddenCustom = hiddenCustomKeys(ctx, entity);
  const custom = new Map((await fieldsOf(ctx.organizationId, entity)).filter((d) => d.isActive && d.type !== 'FORMULA').map((d) => [d.key, d]));
  // 自定义字段“为空”的记录 ID（参数化查询；表名来自白名单，键已核对存在）/ ids with an empty custom field (parameterised; whitelisted table, verified key)
  const emptyIds = new Map<string, string[]>();
  for (const c of parsed.data) {
    const key = c.field.startsWith('custom.') ? c.field.slice(7) : null;
    if (!key || !custom.has(key) || emptyIds.has(key) || (c.op !== 'IS_EMPTY' && c.op !== 'NOT_EMPTY')) continue;
    const rows = await prisma.$queryRawUnsafe<{ id: string }[]>(
      `SELECT id FROM "${TABLE[entity]}" WHERE organization_id = $1::uuid AND (custom IS NULL OR custom -> $2 IS NULL OR custom -> $2 IN ('null'::jsonb, '""'::jsonb, '[]'::jsonb))`,
      ctx.organizationId,
      key,
    );
    emptyIds.set(key, rows.map((r) => r.id));
  }
  const and = parsed.data.map((c, i) => {
    if (c.field.startsWith('custom.')) {
      const key = c.field.slice(7);
      if (!custom.has(key)) throw invalid(i, 'field', 'invalid_field');
      if (hiddenCustom.has(key)) throw invalid(i, 'field', 'hidden_field');
      return customCondition(i, key, c, emptyIds);
    }
    const kind = ADV_FIELDS[entity][c.field];
    if (!kind) throw invalid(i, 'field', 'invalid_field');
    if (hidden.has(c.field)) throw invalid(i, 'field', 'hidden_field');
    if (!ADV_OPS[kind].includes(c.op)) throw invalid(i, 'op', 'invalid_op');
    return standardCondition(ctx, i, c.field, kind, c);
  });
  return { AND: and };
}

/** 需要值的比较缺值或多余值时报错 / required or unexpected values */
function need(i: number, c: AdvCondition, count: 0 | 1 | 2): void {
  if (count >= 1 && !c.value) throw invalid(i, 'value', 'required');
  if (count >= 2 && !c.value2) throw invalid(i, 'value2', 'required');
  if (count < 1 && c.value) throw invalid(i, 'value', 'not_allowed');
  if (count < 2 && c.value2) throw invalid(i, 'value2', 'not_allowed');
}

/** 标准字段条件 / a standard-field condition */
function standardCondition(ctx: AuthContext, i: number, field: string, kind: Kind, c: AdvCondition): Record<string, unknown> {
  const empty = REQUIRED.has(field) ? { id: { in: [] as string[] } } : kind === 'text' ? { OR: [{ [field]: null }, { [field]: '' }] } : { [field]: null };
  const notEmpty = REQUIRED.has(field) ? {} : kind === 'text' ? { AND: [{ [field]: { not: null } }, { [field]: { not: '' } }] } : { [field]: { not: null } };
  if (c.op === 'IS_EMPTY') return need(i, c, 0), empty;
  if (c.op === 'NOT_EMPTY') return need(i, c, 0), notEmpty;
  switch (kind) {
    case 'text': {
      need(i, c, 1);
      const mode = 'insensitive' as const;
      return c.op === 'CONTAINS' ? { [field]: { contains: c.value, mode } } : c.op === 'STARTS_WITH' ? { [field]: { startsWith: c.value, mode } } : { [field]: { equals: c.value, mode } };
    }
    case 'enum':
      need(i, c, 1);
      return c.op === 'EQUALS' ? { [field]: c.value } : { OR: [{ [field]: { not: c.value } }, ...(REQUIRED.has(field) ? [] : [{ [field]: null }])] };
    case 'number': {
      need(i, c, c.op === 'BETWEEN' ? 2 : 1);
      for (const [part, v] of [['value', c.value], ['value2', c.value2]] as const) if (v !== undefined && !NUMBER.test(v)) throw invalid(i, part, 'invalid_number');
      const n = (v: string) => (field === 'score' ? Math.round(Number(v)) : v);
      if (c.op === 'EQUALS') return { [field]: n(c.value!) };
      if (c.op === 'GT') return { [field]: { gt: n(c.value!) } };
      if (c.op === 'LT') return { [field]: { lt: n(c.value!) } };
      return { [field]: { gte: n(c.value!), lte: n(c.value2!) } };
    }
    case 'date': {
      if (c.op === 'LAST_DAYS') {
        need(i, c, 1);
        if (!/^\d{1,4}$/.test(c.value!) || Number(c.value) < 1) throw invalid(i, 'value', 'invalid_number');
        return { [field]: { gte: new Date(Date.now() - Number(c.value) * 86_400_000) } };
      }
      need(i, c, c.op === 'BETWEEN' ? 2 : 1);
      for (const [part, v] of [['value', c.value], ['value2', c.value2]] as const) if (v !== undefined && (!DATE.test(v) || Number.isNaN(Date.parse(v)))) throw invalid(i, part, 'invalid_date');
      // 按 UTC 日期：早于当天 0 点、晚于当天结束 / by UTC date: before the day starts, after the day ends
      const start = (v: string) => new Date(`${v}T00:00:00Z`);
      const end = (v: string) => new Date(Date.parse(`${v}T00:00:00Z`) + 86_400_000);
      if (c.op === 'BEFORE') return { [field]: { lt: start(c.value!) } };
      if (c.op === 'AFTER') return { [field]: { gte: end(c.value!) } };
      return { [field]: { gte: start(c.value!), lt: end(c.value2!) } };
    }
    case 'owner':
      if (c.op === 'ME') return need(i, c, 0), { ownerId: ctx.userId };
      need(i, c, 1);
      if (!UUID.test(c.value!)) throw invalid(i, 'value', 'invalid_user');
      return { ownerId: c.value!.toLowerCase() };
  }
}

/** 自定义字段条件（JSON 路径）/ a custom-field condition (JSON path) */
function customCondition(i: number, key: string, c: AdvCondition, emptyIds: Map<string, string[]>): Record<string, unknown> {
  if (!ADV_OPS.custom.includes(c.op)) throw invalid(i, 'op', 'invalid_op');
  const path = [key];
  // 为空 / 不为空：键不存在时 JSON 路径为 NULL，Prisma 的条件对其不成立，改为先查出“为空”的记录 ID
  // empty / not empty: a missing key yields NULL on the path, which Prisma filters never match, so empty record ids are queried first
  if (c.op === 'IS_EMPTY' || c.op === 'NOT_EMPTY') {
    need(i, c, 0);
    const ids = emptyIds.get(key) ?? [];
    return c.op === 'IS_EMPTY' ? { id: { in: ids } } : { id: { notIn: ids } };
  }
  need(i, c, 1);
  if (c.op === 'CONTAINS') return { custom: { path, string_contains: c.value } };
  // 等于：文本、下拉与数字按文本；勾选为 true/false；多选包含该项 / equals: text, picklists and numbers as text; checkboxes true/false; multi-selects contain it
  const v = c.value!;
  const asBool = v === 'true' ? true : v === 'false' ? false : null;
  return { OR: [{ custom: { path, equals: v } }, ...(asBool === null ? [] : [{ custom: { path, equals: asBool } }]), { custom: { path, array_contains: [v] } }] };
}

/**
 * 可作条件的字段（界面使用）：标准字段（类型与比较）与启用的自定义字段（名称、类型、选项）；对当前用户隐藏的不列出。
 * Fields usable as conditions (for the UI): standard fields (kind and operators) and active custom fields (label,
 * type, options); fields hidden from the user are left out.
 */
export async function advancedFields(ctx: AuthContext, entity: AdvEntity) {
  const hidden = new Set(hiddenFields(ctx, entity));
  const hiddenCustom = hiddenCustomKeys(ctx, entity);
  const standard = Object.entries(ADV_FIELDS[entity])
    .filter(([f]) => !hidden.has(f))
    .map(([field, kind]) => ({ field, kind, ops: ADV_OPS[kind] }));
  const custom = (await fieldsOf(ctx.organizationId, entity))
    .filter((d) => d.isActive && d.type !== 'FORMULA' && !hiddenCustom.has(d.key))
    .map((d) => ({ field: `custom.${d.key}`, label: d.label, type: d.type, options: d.options as string[], ops: ADV_OPS.custom }));
  return { standard, custom };
}

/** 字段目录查询 / field catalogue query */
export const advancedFieldsSchema = z.strictObject({ entity: z.enum(['LEAD', 'ACCOUNT', 'DEAL']) });
