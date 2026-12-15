/**
 * 打印模板（#100，参考 Zoho CRM Inventory Templates）：报价单与发票打印页的抬头、文档标题、条款页脚、主题色、签字栏
 * 与是否显示备注。
 * - 每类文档最多 10 个模板，名称在同类文档内不区分大小写唯一；最多一个默认模板，设为默认时自动取消原默认模板。
 *   没有默认模板时打印页使用内置样式。
 * - 抬头与页脚为纯文本（前端按文本显示，不解析 HTML）；主题色只接受 #RRGGBB。
 * - 维护需 printtemplate.manage（管理员、经理，可授予自定义角色），写审计；所有登录用户可读取模板以便打印。
 * Print templates (#100, cf. Zoho CRM Inventory Templates): header, document title, terms footer, accent colour,
 * signature lines and whether notes show on printed quotes and invoices.
 * - At most 10 per document type; names unique case-insensitively per type; at most one default, setting a new
 *   default clears the old one. Without a default the print page uses the built-in look.
 * - Header and footer are plain text (rendered as text, never as HTML); the accent colour must be #RRGGBB.
 * - Maintenance needs printtemplate.manage (admins, managers, grantable to custom roles) and is audited; every
 *   signed-in user may read templates to print.
 */
import { z } from 'zod';
import { Prisma, PrintDocType } from '@/generated/prisma/client';
import { audit, by } from '../audit';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import { requirePermission } from '../permissions';
import { optionalText, requiredText } from '../validation';

/** 每类文档最多模板数 / max templates per document type */
export const MAX_PRINT_TEMPLATES = 10;

const docTypeSchema = z.enum(PrintDocType);
const fields = {
  name: requiredText(100),
  isDefault: z.boolean().default(false),
  title: optionalText(60),
  header: optionalText(1000),
  footer: optionalText(3000),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#1677ff'),
  showSignature: z.boolean().default(false),
  showNotes: z.boolean().default(true),
};
/** 新建 / create */
export const printTemplateCreateSchema = z.strictObject({ docType: docTypeSchema, ...fields });
/** 修改（文档类型不可改）/ update (the document type is fixed) */
export const printTemplateUpdateSchema = z
  .strictObject({ ...fields, isDefault: z.boolean(), accentColor: fields.accentColor.unwrap(), showSignature: z.boolean(), showNotes: z.boolean() })
  .partial();
/** 列表 / list */
export const printTemplateListSchema = z.strictObject({ docType: docTypeSchema.optional() });

const select = {
  id: true,
  docType: true,
  name: true,
  isDefault: true,
  title: true,
  header: true,
  footer: true,
  accentColor: true,
  showSignature: true,
  showNotes: true,
  updatedAt: true,
} satisfies Prisma.PrintTemplateSelect;
type Row = Prisma.PrintTemplateGetPayload<{ select: typeof select }>;
const snap = (r: Row) => ({ docType: r.docType, name: r.name, isDefault: r.isDefault, title: r.title, header: r.header, footer: r.footer, accentColor: r.accentColor, showSignature: r.showSignature, showNotes: r.showNotes });

/** 名称重复 / duplicate name */
function nameTaken(err: unknown): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ApiError(409, 'CONFLICT', 'Print template name already exists', { name: ['taken'] });
  throw err;
}

/**
 * 模板列表（所有登录用户，用于打印时选择）。默认模板在前，其余按名称。
 * Templates (any signed-in user, for picking when printing); the default first, then by name.
 */
export async function listPrintTemplates(ctx: AuthContext, query: z.infer<typeof printTemplateListSchema>) {
  return prisma.printTemplate.findMany({
    where: { organizationId: ctx.organizationId, ...(query.docType ? { docType: query.docType } : {}) },
    select,
    orderBy: [{ docType: 'asc' }, { isDefault: 'desc' }, { name: 'asc' }],
  });
}

/** 按组织与文档类型串行（数量上限与默认模板）/ serialise per organization and type (limit and default) */
async function lockType(tx: Prisma.TransactionClient, org: string, docType: PrintDocType) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('print_templates:' || ${org}::text || ':' || ${docType}::text))`;
}

/** 设为默认时取消同类其他默认模板 / clear other defaults of the type when setting one */
async function clearDefault(tx: Prisma.TransactionClient, org: string, docType: PrintDocType, exceptId?: string) {
  await tx.printTemplate.updateMany({ where: { organizationId: org, docType, isDefault: true, ...(exceptId ? { id: { not: exceptId } } : {}) }, data: { isDefault: false } });
}

/**
 * 新建模板。
 * Create a template.
 * @throws ApiError 409 名称重复或超过数量上限 / duplicate name or over the limit
 */
export async function createPrintTemplate(ctx: AuthContext, input: z.infer<typeof printTemplateCreateSchema>) {
  requirePermission(ctx, 'printtemplate.manage');
  const org = ctx.organizationId;
  return prisma
    .$transaction(async (tx) => {
      await lockType(tx, org, input.docType);
      if ((await tx.printTemplate.count({ where: { organizationId: org, docType: input.docType } })) >= MAX_PRINT_TEMPLATES) {
        throw new ApiError(409, 'CONFLICT', 'Too many print templates', { templates: ['limit'] });
      }
      if (input.isDefault) await clearDefault(tx, org, input.docType);
      const row = await tx.printTemplate.create({ data: { ...input, organizationId: org, createdById: ctx.userId }, select });
      await audit(tx, { ...by(ctx), action: 'printtemplate.create', entityType: 'printtemplate', entityId: row.id, changes: { after: snap(row) } });
      return row;
    })
    .catch(nameTaken);
}

/**
 * 修改模板。
 * Update a template.
 */
export async function updatePrintTemplate(ctx: AuthContext, id: string, input: z.infer<typeof printTemplateUpdateSchema>) {
  requirePermission(ctx, 'printtemplate.manage');
  const current = await prisma.printTemplate.findFirst({ where: { id, organizationId: ctx.organizationId }, select });
  if (!current) throw notFound();
  return prisma
    .$transaction(async (tx) => {
      if (input.isDefault) {
        await lockType(tx, ctx.organizationId, current.docType);
        await clearDefault(tx, ctx.organizationId, current.docType, id);
      }
      const row = await tx.printTemplate.update({ where: { id }, data: input, select });
      await audit(tx, { ...by(ctx), action: 'printtemplate.update', entityType: 'printtemplate', entityId: id, changes: { before: snap(current), after: snap(row) } });
      return row;
    })
    .catch(nameTaken);
}

/**
 * 删除模板（删除默认模板后，打印页使用内置样式）。
 * Delete a template (after deleting the default, printing uses the built-in look).
 */
export async function deletePrintTemplate(ctx: AuthContext, id: string): Promise<void> {
  requirePermission(ctx, 'printtemplate.manage');
  const current = await prisma.printTemplate.findFirst({ where: { id, organizationId: ctx.organizationId }, select });
  if (!current) throw notFound();
  await prisma.$transaction(async (tx) => {
    await tx.printTemplate.delete({ where: { id } });
    await audit(tx, { ...by(ctx), action: 'printtemplate.delete', entityType: 'printtemplate', entityId: id, changes: { before: snap(current) } });
  });
}
