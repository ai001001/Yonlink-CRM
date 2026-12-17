/**
 * 自定义按钮与链接（#103，参考 Zoho CRM Custom Buttons / Custom Links）。
 * - 管理员（customfield.manage）为线索、客户、商机定义按钮：名称、URL 模板、可见角色、启用状态与顺序；每个对象最多
 *   10 个，名称在同一对象内不区分大小写唯一；增删改写审计。
 * - URL 模板必须以 http:// 或 https:// 开头；合并字段写作 {{字段}}，只能用目录中的字段（标准字段与启用的自定义字段，
 *   写作 {{custom.键}}），且不能出现在协议与主机部分，避免把用户数据拼成其他网站地址。
 * - 生成链接在服务端进行：只对当前用户可见的记录生成；字段权限隐藏的字段与停用的自定义字段按空值处理；每个值单独 URL 编码；结果仍须是
 *   http/https 地址。只返回当前角色可见且启用的按钮。前端在新窗口打开（noopener、noreferrer）。
 * Custom buttons and links (#103, cf. Zoho CRM Custom Buttons / Custom Links).
 * - Admins (customfield.manage) define buttons for leads, accounts and deals: label, URL template, visible roles,
 *   active flag and order; at most 10 per entity, labels unique case-insensitively per entity; audited.
 * - URL templates start with http:// or https://; merge fields are {{field}} from the catalogue (standard fields and
 *   active custom fields as {{custom.key}}) and may not appear in the scheme or host, so user data cannot form another
 *   site's address.
 * - Links are built server-side for records visible to the user only; fields hidden by field security and deactivated custom fields count as empty;
 *   each value is URL-encoded on its own; the result must still be http/https. Only active buttons for the user's role
 *   are returned. The client opens them in a new window (noopener, noreferrer).
 */
import { z } from 'zod';
import { CustomEntity, Prisma, UserRole } from '@/generated/prisma/client';
import { audit, by } from '../audit';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import { maskRecord } from '../field-security';
import { requirePermission } from '../permissions';
import { requiredText } from '../validation';
import { getAccount } from './accounts';
import { getDeal } from './deals';
import { getLead } from './leads';

/** 每个对象最多按钮数 / max buttons per entity */
export const MAX_BUTTONS = 10;

const ENTITIES = ['LEAD', 'ACCOUNT', 'DEAL'] as const;
type ButtonEntity = (typeof ENTITIES)[number];

/** 可用的标准合并字段 / standard merge fields */
export const STANDARD_MERGE_FIELDS: Record<ButtonEntity, readonly string[]> = {
  LEAD: ['id', 'name', 'company', 'title', 'phone', 'mobile', 'email', 'source', 'status'],
  ACCOUNT: ['id', 'name', 'industry', 'phone', 'website', 'address'],
  DEAL: ['id', 'name', 'amount', 'currency', 'stage', 'expectedCloseDate'],
};

/** 合并字段写法 / merge-field syntax */
const PLACEHOLDER = /\{\{\s*([A-Za-z][\w.]*)\s*\}\}/g;

const entitySchema = z.enum(ENTITIES);
const fields = {
  label: requiredText(40),
  urlTemplate: z.string().trim().min(1).max(2000),
  roles: z
    .array(z.enum(UserRole))
    .max(4)
    .refine((v) => new Set(v).size === v.length, 'duplicate')
    .default([]),
  isActive: z.boolean().default(true),
  position: z.number().int().min(0).max(100).default(0),
};
/** 新建 / create */
export const buttonCreateSchema = z.strictObject({ entity: entitySchema, ...fields });
/** 修改（对象不可改）/ update (the entity is fixed) */
export const buttonUpdateSchema = z
  .strictObject({ label: fields.label, urlTemplate: fields.urlTemplate, roles: fields.roles.unwrap(), isActive: z.boolean(), position: fields.position.unwrap() })
  .partial();
/** 列表 / list */
export const buttonListSchema = z.strictObject({ entity: entitySchema.optional() });
/** 生成链接 / render links */
export const buttonRenderSchema = z.strictObject({ entity: entitySchema, recordId: z.uuid() });

const select = { id: true, entity: true, label: true, urlTemplate: true, roles: true, isActive: true, position: true, updatedAt: true } satisfies Prisma.CustomButtonSelect;
type Row = Prisma.CustomButtonGetPayload<{ select: typeof select }>;
const snap = (r: Row) => ({ entity: r.entity, label: r.label, urlTemplate: r.urlTemplate, roles: r.roles, isActive: r.isActive, position: r.position });

/**
 * 对象的合并字段目录（标准字段与启用的自定义字段）。
 * An entity's merge-field catalogue (standard and active custom fields).
 */
export async function mergeFieldCatalog(organizationId: string, entity: ButtonEntity) {
  const custom = await prisma.customField.findMany({ where: { organizationId, entity: entity as CustomEntity, isActive: true }, select: { key: true, label: true }, orderBy: { position: 'asc' } });
  return { standard: [...STANDARD_MERGE_FIELDS[entity]], custom: custom.map((c) => ({ field: `custom.${c.key}`, label: c.label })) };
}

/**
 * 校验 URL 模板。
 * Validate a URL template.
 * @throws ApiError 400 urlTemplate: scheme / host_placeholder / unknown_field / syntax
 */
async function assertTemplate(organizationId: string, entity: ButtonEntity, template: string) {
  const fail = (code: string): never => {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid URL template', { urlTemplate: [code] });
  };
  const m = /^(https?):\/\/([^/?#]*)/i.exec(template);
  if (!m) fail('scheme');
  if (m![2]!.includes('{') || m![2]!.includes('}') || !m![2]) fail('host_placeholder');
  // 去掉合法合并字段后不能再有花括号 / no braces may remain once valid merge fields are removed
  if (/[{}]/.test(template.replace(PLACEHOLDER, ''))) fail('syntax');
  const catalog = await mergeFieldCatalog(organizationId, entity);
  const known = new Set([...catalog.standard, ...catalog.custom.map((c) => c.field)]);
  for (const [, f] of template.matchAll(PLACEHOLDER)) if (!known.has(f!)) fail('unknown_field');
  // 合并字段全部为空时也必须是合法地址 / the URL must parse even with every field empty
  try {
    new URL(template.replace(PLACEHOLDER, ''));
  } catch {
    fail('syntax');
  }
}

/** 名称重复 / duplicate label */
function nameTaken(err: unknown): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ApiError(409, 'CONFLICT', 'Button label already exists', { label: ['taken'] });
  throw err;
}

/**
 * 按钮列表（管理员）及合并字段目录。
 * Buttons (admins) with the merge-field catalogue.
 */
export async function listButtons(ctx: AuthContext, query: z.infer<typeof buttonListSchema>) {
  requirePermission(ctx, 'customfield.manage');
  const items = await prisma.customButton.findMany({ where: { organizationId: ctx.organizationId, ...(query.entity ? { entity: query.entity } : {}) }, select, orderBy: [{ entity: 'asc' }, { position: 'asc' }, { createdAt: 'asc' }] });
  return { items, ...(query.entity ? { mergeFields: await mergeFieldCatalog(ctx.organizationId, query.entity) } : {}) };
}

/**
 * 新建按钮。
 * Create a button.
 */
export async function createButton(ctx: AuthContext, input: z.infer<typeof buttonCreateSchema>) {
  requirePermission(ctx, 'customfield.manage');
  await assertTemplate(ctx.organizationId, input.entity, input.urlTemplate);
  const org = ctx.organizationId;
  return prisma
    .$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('custom_buttons:' || ${org}::text || ':' || ${input.entity}::text))`;
      if ((await tx.customButton.count({ where: { organizationId: org, entity: input.entity } })) >= MAX_BUTTONS) throw new ApiError(409, 'CONFLICT', 'Too many buttons', { buttons: ['limit'] });
      const row = await tx.customButton.create({ data: { ...input, organizationId: org, createdById: ctx.userId }, select });
      await audit(tx, { ...by(ctx), action: 'custombutton.create', entityType: 'custombutton', entityId: row.id, changes: { after: snap(row) } });
      return row;
    })
    .catch(nameTaken);
}

/**
 * 修改按钮。
 * Update a button.
 */
export async function updateButton(ctx: AuthContext, id: string, input: z.infer<typeof buttonUpdateSchema>) {
  requirePermission(ctx, 'customfield.manage');
  const current = await prisma.customButton.findFirst({ where: { id, organizationId: ctx.organizationId }, select });
  if (!current) throw notFound();
  if (input.urlTemplate !== undefined) await assertTemplate(ctx.organizationId, current.entity as ButtonEntity, input.urlTemplate);
  return prisma
    .$transaction(async (tx) => {
      const row = await tx.customButton.update({ where: { id }, data: input, select });
      await audit(tx, { ...by(ctx), action: 'custombutton.update', entityType: 'custombutton', entityId: id, changes: { before: snap(current), after: snap(row) } });
      return row;
    })
    .catch(nameTaken);
}

/**
 * 删除按钮。
 * Delete a button.
 */
export async function deleteButton(ctx: AuthContext, id: string): Promise<void> {
  requirePermission(ctx, 'customfield.manage');
  const current = await prisma.customButton.findFirst({ where: { id, organizationId: ctx.organizationId }, select });
  if (!current) throw notFound();
  await prisma.$transaction(async (tx) => {
    await tx.customButton.delete({ where: { id } });
    await audit(tx, { ...by(ctx), action: 'custombutton.delete', entityType: 'custombutton', entityId: id, changes: { before: snap(current) } });
  });
}

/** 合并字段的文本值 / a merge field's text value */
function valueOf(record: Record<string, unknown>, field: string): string {
  const raw = field.startsWith('custom.') ? (record.custom as Record<string, unknown> | undefined)?.[field.slice(7)] : record[field];
  if (raw === null || raw === undefined) return '';
  if (raw instanceof Date) return field === 'expectedCloseDate' ? raw.toISOString().slice(0, 10) : raw.toISOString();
  if (Array.isArray(raw)) return raw.join(',');
  if (typeof raw === 'object') return String((raw as { toString(): string }).toString());
  return String(raw);
}

/**
 * 为一条可见记录生成当前用户可用的按钮链接。
 * Build the user's button links for a visible record.
 * @throws ApiError 404 记录不可见 / record not visible
 */
export async function renderButtons(ctx: AuthContext, query: z.infer<typeof buttonRenderSchema>) {
  const loaded = query.entity === 'LEAD' ? await getLead(ctx, query.recordId) : query.entity === 'ACCOUNT' ? await getAccount(ctx, query.recordId) : await getDeal(ctx, query.recordId);
  const record = maskRecord(ctx, query.entity, loaded) as unknown as Record<string, unknown>;
  const buttons = await prisma.customButton.findMany({
    where: { organizationId: ctx.organizationId, entity: query.entity, isActive: true, OR: [{ roles: { isEmpty: true } }, { roles: { has: ctx.role } }] },
    select: { id: true, label: true, urlTemplate: true },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
  });
  // 只取启用的自定义字段，停用的按空值处理 / active custom fields only; inactive ones count as empty
  const active = new Set((await prisma.customField.findMany({ where: { organizationId: ctx.organizationId, entity: query.entity, isActive: true }, select: { key: true } })).map((f) => `custom.${f.key}`));
  return buttons.flatMap((b) => {
    const url = b.urlTemplate.replace(PLACEHOLDER, (_, f: string) => encodeURIComponent(f.startsWith('custom.') && !active.has(f) ? '' : valueOf(record, f)));
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return [];
      return [{ id: b.id, label: b.label, url: parsed.toString() }];
    } catch {
      return [];
    }
  });
}
