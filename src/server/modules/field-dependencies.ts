/**
 * 字段依赖（#79，对标 Zoho Field Dependency，下拉联动）：父字段取某值时，子字段只能选指定的选项。
 * - 父字段：标准下拉（线索来源、线索状态、客户行业、商机阶段、商机币种）或启用的自定义下拉；子字段：启用的自定义下拉。
 *   同一对象中每个子字段只能有一个父字段；父子不能相同。
 * - 映射：父值 → 子字段可选项（至少一个父值；父值须为父字段的取值，含已停用的选项；可选项须为子字段的选项）。
 * - 生效：父字段为空、或父值没有设置可选项时不限制；否则子字段的值必须在可选项中。服务端在线索、客户、联系人、商机的
 *   新建与修改时按写入后的值检查（与布局规则相同的入口；系统写入不检查），不合法时 400 custom.<键>: dependency_invalid。
 *   子字段对用户隐藏或只读时不检查（用户无法修改）；父或子字段停用、删除后该依赖不生效。
 * - 维护：所有用户可读启用的依赖（表单需要）；新建、修改、启停、删除需 customfield.manage（管理员），写审计；
 *   每组织最多 50 条。
 * Field dependencies (#79, cf. Zoho Field Dependency): for a parent value the child may only take listed options.
 * Parent: a standard picklist (lead source, lead status, account industry, deal stage, deal currency) or an active
 * custom picklist; child: an active custom picklist; one parent per child per entity; parent ≠ child. Mapping: parent
 * value → allowed child options (at least one; parent values from the parent's values, inactive options included;
 * options from the child's). An empty parent or an unmapped value means no restriction; otherwise the child must be
 * listed. Checked server-side on lead, account, contact and deal create and update against the written values (same
 * entry points as layout rules; system writes are not checked); failures give 400 custom.<key>: dependency_invalid.
 * Children hidden or read-only for the user are not checked; a dependency whose parent or child is inactive or deleted
 * does not apply. Everyone reads active dependencies (forms need them); maintenance needs customfield.manage (admins),
 * is audited; at most 50 per organization.
 */
import { z } from 'zod';
import { CustomEntity, PicklistField, Prisma } from '@/generated/prisma/client';
import { audit, by } from '../audit';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import { hiddenCustomKeys, lockedCustomKeys } from '../field-security';
import { can, requirePermission } from '../permissions';
import { fieldsOf } from './custom-fields';
import { CURRENCIES } from './dictionaries';
import { getPicklist } from './picklists';

/** 每组织最多依赖数 / max dependencies per organization */
export const MAX_DEPENDENCIES = 50;
const CUSTOM = 'custom.';

/** 可作父字段的标准下拉 / standard picklists usable as parents */
const STANDARD_PARENTS: Record<CustomEntity, Record<string, PicklistField | 'CURRENCY'>> = {
  LEAD: { source: PicklistField.LEAD_SOURCE, status: PicklistField.LEAD_STATUS },
  ACCOUNT: { industry: PicklistField.INDUSTRY },
  CONTACT: {},
  DEAL: { stage: PicklistField.DEAL_STAGE, currency: 'CURRENCY' },
};

/** 字段目录 / catalogue */
interface Catalog {
  parents: Record<string, { values: string[]; label: string | null }>;
  children: Record<string, { options: string[]; label: string }>;
}

/**
 * 某对象可用的父字段与子字段。
 * The parents and children usable for an entity.
 */
async function catalogOf(organizationId: string, entity: CustomEntity): Promise<Catalog> {
  const parents: Catalog['parents'] = {};
  for (const [key, list] of Object.entries(STANDARD_PARENTS[entity])) {
    parents[key] = { values: list === 'CURRENCY' ? [...CURRENCIES] : (await getPicklist(organizationId, list)).map((o) => o.value), label: null };
  }
  const children: Catalog['children'] = {};
  for (const d of await fieldsOf(organizationId, entity)) {
    if (!d.isActive || d.type !== 'PICKLIST') continue;
    const options = d.options as string[];
    parents[CUSTOM + d.key] = { values: options, label: d.label };
    children[CUSTOM + d.key] = { options, label: d.label };
  }
  return { parents, children };
}

/**
 * 字段目录（设置页使用）。
 * The catalogue for the settings page.
 */
export async function dependencyCatalog(ctx: AuthContext, entity: CustomEntity): Promise<Catalog> {
  return catalogOf(ctx.organizationId, entity);
}

const mappingSchema = z.record(z.string().min(1).max(100), z.array(z.string().min(1).max(100)).max(100));
const fields = {
  entity: z.enum(CustomEntity),
  parentField: z.string().min(1).max(40),
  childField: z.string().min(1).max(40),
  mapping: mappingSchema,
  isActive: z.boolean().default(true),
};
/** 新建 / create */
export const dependencyCreateSchema = z.strictObject(fields);
/** 修改（对象与字段不可改）/ update (entity and fields are fixed) */
export const dependencyUpdateSchema = z.strictObject({ mapping: mappingSchema, isActive: z.boolean() }).partial();
/** 列表 / list */
export const dependencyListSchema = z.strictObject({ entity: z.enum(CustomEntity).optional() });

type Mapping = z.infer<typeof mappingSchema>;

/**
 * 校验父、子字段与映射。
 * Validate parent, child and mapping.
 * @throws ApiError 400 字段级错误 / field errors
 */
async function assertDependency(organizationId: string, v: { entity: CustomEntity; parentField: string; childField: string; mapping: Mapping }): Promise<void> {
  const cat = await catalogOf(organizationId, v.entity);
  const errors: Record<string, string[]> = {};
  const add = (k: string, m: string) => (errors[k] ??= []).push(m);
  const parent = cat.parents[v.parentField];
  const child = cat.children[v.childField];
  if (!parent) add('parentField', 'invalid_field');
  if (!child) add('childField', 'invalid_field');
  if (v.parentField === v.childField) add('childField', 'same_as_parent');
  if (!Object.keys(v.mapping).length) add('mapping', 'required');
  if (parent && child) {
    for (const [pv, opts] of Object.entries(v.mapping)) {
      if (!parent.values.includes(pv)) add(`mapping.${pv}`, 'invalid_parent_value');
      if (new Set(opts).size !== opts.length) add(`mapping.${pv}`, 'duplicate');
      if (opts.some((o) => !child.options.includes(o))) add(`mapping.${pv}`, 'invalid_option');
    }
  }
  if (Object.keys(errors).length) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid field dependency', errors);
}

const select = { id: true, entity: true, parentField: true, childField: true, mapping: true, isActive: true, createdAt: true, updatedAt: true, createdBy: { select: { id: true, name: true } } } satisfies Prisma.FieldDependencySelect;
const snap = (d: { entity: string; parentField: string; childField: string; mapping: unknown; isActive: boolean }) => ({ entity: d.entity, parentField: d.parentField, childField: d.childField, mapping: d.mapping, isActive: d.isActive });

/** 子字段已有依赖 / the child already has a dependency */
function childTaken(err: unknown): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ApiError(409, 'CONFLICT', 'The child field already has a dependency', { childField: ['taken'] });
  throw err;
}

/**
 * 依赖列表：维护者看全部，其他用户只看启用的。
 * Dependencies: maintainers see all, others only active ones.
 */
export async function listDependencies(ctx: AuthContext, query: z.infer<typeof dependencyListSchema>) {
  const all = can(ctx, 'customfield.manage');
  return { items: await prisma.fieldDependency.findMany({ where: { organizationId: ctx.organizationId, entity: query.entity, ...(all ? {} : { isActive: true }) }, select, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }) };
}

/**
 * 新建依赖。
 * Create a dependency.
 */
export async function createDependency(ctx: AuthContext, input: z.infer<typeof dependencyCreateSchema>) {
  requirePermission(ctx, 'customfield.manage');
  await assertDependency(ctx.organizationId, input);
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtextextended(${`fielddependency:${ctx.organizationId}`}, 0))`;
      if ((await tx.fieldDependency.count({ where: { organizationId: ctx.organizationId } })) >= MAX_DEPENDENCIES) throw new ApiError(409, 'CONFLICT', 'Too many dependencies', { childField: ['limit_reached'] });
      const d = await tx.fieldDependency.create({ data: { ...input, organizationId: ctx.organizationId, createdById: ctx.userId }, select });
      await audit(tx, { ...by(ctx), action: 'fielddependency.create', entityType: 'fielddependency', entityId: d.id, changes: { after: snap(d) } });
      return d;
    });
  } catch (err) {
    childTaken(err);
  }
}

/**
 * 修改映射或启停。
 * Update the mapping or toggle.
 */
export async function updateDependency(ctx: AuthContext, id: string, input: z.infer<typeof dependencyUpdateSchema>) {
  requirePermission(ctx, 'customfield.manage');
  const current = await prisma.fieldDependency.findFirst({ where: { id, organizationId: ctx.organizationId }, select });
  if (!current) throw notFound();
  if (input.mapping) await assertDependency(ctx.organizationId, { entity: current.entity, parentField: current.parentField, childField: current.childField, mapping: input.mapping });
  return prisma.$transaction(async (tx) => {
    const d = await tx.fieldDependency.update({ where: { id }, data: { ...input, mapping: input.mapping as Prisma.InputJsonValue | undefined }, select });
    const fieldsChanged = Object.fromEntries((['mapping', 'isActive'] as const).filter((k) => JSON.stringify(current[k]) !== JSON.stringify(d[k])).map((k) => [k, [current[k], d[k]]]));
    if (Object.keys(fieldsChanged).length) await audit(tx, { ...by(ctx), action: 'fielddependency.update', entityType: 'fielddependency', entityId: id, changes: { childField: d.childField, fields: fieldsChanged } });
    return d;
  });
}

/**
 * 删除依赖。
 * Delete a dependency.
 */
export async function deleteDependency(ctx: AuthContext, id: string): Promise<void> {
  requirePermission(ctx, 'customfield.manage');
  const current = await prisma.fieldDependency.findFirst({ where: { id, organizationId: ctx.organizationId }, select });
  if (!current) throw notFound();
  await prisma.$transaction(async (tx) => {
    await tx.fieldDependency.delete({ where: { id } });
    await audit(tx, { ...by(ctx), action: 'fielddependency.delete', entityType: 'fielddependency', entityId: id, changes: { before: snap(current) } });
  });
}

/** 字段的值（自定义字段从 custom 取）/ a field's value (custom fields from `custom`) */
const valueOf = (record: Record<string, unknown>, custom: Record<string, unknown>, field: string) => (field.startsWith(CUSTOM) ? custom[field.slice(CUSTOM.length)] : record[field]);
const empty = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

/**
 * 按启用的依赖检查写入后的记录。
 * Check the record as written against the active dependencies.
 * @throws ApiError 400 custom.<键>: dependency_invalid
 */
export async function assertDependencies(ctx: AuthContext, entity: CustomEntity, record: Record<string, unknown>, custom: unknown): Promise<void> {
  const deps = await prisma.fieldDependency.findMany({ where: { organizationId: ctx.organizationId, entity, isActive: true } });
  if (!deps.length) return;
  const cat = await catalogOf(ctx.organizationId, entity);
  const values = (custom && typeof custom === 'object' ? custom : {}) as Record<string, unknown>;
  const locked = new Set([...lockedCustomKeys(ctx, entity), ...hiddenCustomKeys(ctx, entity)].map((k) => CUSTOM + k));
  const errors: Record<string, string[]> = {};
  for (const d of deps) {
    // 父或子字段已停用、删除：不生效 / an inactive or deleted parent or child: not applied
    if (!cat.parents[d.parentField] || !cat.children[d.childField] || locked.has(d.childField)) continue;
    const parent = valueOf(record, values, d.parentField);
    const child = valueOf(record, values, d.childField);
    if (empty(parent) || empty(child)) continue;
    const allowed = (d.mapping as Mapping)[String(parent)];
    if (allowed && !allowed.includes(String(child))) errors[d.childField] = ['dependency_invalid'];
  }
  if (Object.keys(errors).length) throw new ApiError(400, 'VALIDATION_ERROR', 'Not allowed by field dependencies', errors);
}
