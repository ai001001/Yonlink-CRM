/**
 * 数据导入导出（CSV，参考 Zoho Import / Export）。
 * - 导出：与列表共用查询条件（可见范围 + 筛选 + 搜索），需 data.export 权限，写审计。
 * - 导入：线索、客户；逐行复用新建校验规则，先预检后写入；有效行在一个事务内写入并逐条审计。
 *   线索可选“按分配规则”分配负责人（需 owner.assign）：未指定负责人的行按规则轮流分配，没有规则命中时归导入人。
 * Data import / export (CSV, cf. Zoho Import / Export).
 * - Export shares the list's query conditions, requires data.export and is audited.
 * - Import (leads, accounts) validates each row with the create rules, supports a dry run, and writes
 *   valid rows in one transaction with per-record audit entries. Lead imports may assign owners by the assignment
 *   rules (needs owner.assign): rows without an owner are assigned round-robin; with no matching rule the importer owns them.
 */
import { z } from 'zod';
import type { Prisma } from '@/generated/prisma/client';
import type { CustomEntity } from '@/generated/prisma/enums';
import { allTranslations, DEFAULT_LOCALE, enumCodes, isLocale, LOCALES, tEnumIn, translate, type Locale, type MessageKey } from '@/i18n';
import { audit, by, diff, snapshot } from '../audit';
import type { AuthContext } from '../auth';
import { parseCsv, toCsv, uncsvCell } from '../csv';
import { excelSerialToDate, readXlsx } from '../xlsx-read';
import type { PicklistField } from '@/generated/prisma/enums';
import { prisma } from '../db';
import { formulaFieldTypes, formulaValue, isCustomKey } from '@/lib/formula';
import { advancedWhere } from './advanced-filters';
import { lookupNames, type LookupEntity } from './lookups';
import { hiddenCustomKeys, hiddenFields, lockedCustomKeys, lockedFields, type FieldEntity } from '../field-security';
import { ApiError } from '../errors';
import { assertCanUpdate, can, requirePermission } from '../permissions';
import { toXlsx, type Cell, type NumberFormat } from '../xlsx';
import { getPicklist, lockCustomOption, withOptionLabels, type PicklistOption } from './picklists';
import { accountCreateSchema, accountListSchema, accountWhere, contactCreateSchema, contactListSchema, contactWhere } from './accounts';
import { activityListSchema, activityWhere } from './activities';
import { fieldsOf, normalize } from './custom-fields';
import { assignByRules } from './assignment-rules';
import { dealListSchema, dealWhere } from './deals';
import { territoryIdsFor, territoryMatcher } from './territory-rules';
import { leadCreateSchema, leadListSchema, leadWhere } from './leads';
import { gradeRange } from './scoring-grades';
import { OPEN_STATUSES, ticketListSchema, ticketWhere } from './tickets';

/** 单次导出上限 / Export row cap */
export const EXPORT_MAX = 10_000;
/** 单次导入行数上限 / Import row cap */
export const IMPORT_MAX_ROWS = 2_000;
/** 导入文本长度上限（与 HTTPS 入口 1MB 请求体上限一致）/ Import text cap (matches the 1 MB request limit) */
export const IMPORT_MAX_CHARS = 1_000_000;
/** Excel 文件（Base64）字符上限：约 700KB 的文件，使请求体低于反向代理的 1MB 限制 / max Base64 characters of an Excel file: about 700 KB, keeping requests under the reverse proxy's 1 MB limit */
export const IMPORT_MAX_XLSX_BASE64 = 950_000;

/** 北京时间 YYYY-MM-DD HH:mm / Beijing time YYYY-MM-DD HH:mm */
const timeFmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
const fmtTime = (d: Date | null) => (d ? timeFmt.format(d) : '');
const fmtDate = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : '');
/**
 * 解析导出/模板的语言参数（缺省为默认语言，非法值 400）。
 * Parse the locale parameter of exports and templates (default when absent; invalid → 400).
 */
export function parseLang(value: string | null | undefined): Locale {
  if (value === undefined || value === null || value === '') return DEFAULT_LOCALE;
  if (!isLocale(value)) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid language', { lang: ['invalid'] });
  return value;
}

export type ExportEntity = 'leads' | 'accounts' | 'contacts' | 'deals' | 'activities' | 'tickets';

/** 导出结果 / Export result */
export interface ExportResult {
  filename: string;
  csv: string;
  count: number;
  truncated: boolean;
}

/**
 * 记录导出审计（只记筛选条件的键值与是否搜索，不记搜索词）。
 * Audit an export (filters and whether a search was used; never the search text).
 */
async function auditExport(ctx: AuthContext, entityType: 'lead' | 'account' | 'contact' | 'deal' | 'activity' | 'ticket', query: Record<string, unknown>, count: number, truncated: boolean) {
  const filters = Object.fromEntries(Object.entries(query).filter(([k, v]) => v !== undefined && !['q', 'page', 'pageSize'].includes(k)));
  await prisma.$transaction((tx) =>
    audit(tx, { ...by(ctx), action: `${entityType}.export`, entityType, changes: { count, truncated, searched: !!query.q, filters } }),
  );
}

/** 列表导出格式 / list export format */
export type ListExportFormat = 'csv' | 'xlsx';

/** Excel 列表导出结果 / Excel list export result */
export interface ListXlsxResult {
  filename: string;
  data: Buffer;
  count: number;
  truncated: boolean;
}

/**
 * 导出 CSV。查询参数与对应列表相同。
 * Export CSV; query parameters are the same as the corresponding list.
 */
export async function exportCsv(ctx: AuthContext, entity: ExportEntity, input: Record<string, string>): Promise<ExportResult> {
  return (await exportList(ctx, entity, input, 'csv')) as ExportResult;
}

/**
 * 导出 Excel（.xlsx）：与 CSV 同样的列与筛选；金额、数量为数字单元格，表头加粗冻结，审计记录格式。
 * Export Excel (.xlsx): the same columns and filters as CSV; amounts and counts are numeric cells, the header is bold and
 * frozen, and the audit records the format.
 */
export async function exportXlsx(ctx: AuthContext, entity: ExportEntity, input: Record<string, string>): Promise<ListXlsxResult> {
  return (await exportList(ctx, entity, input, 'xlsx')) as ListXlsxResult;
}

/**
 * 按格式生成文件并写审计。CSV 内容与原有导出完全一致；Excel 按列格式把金额、数量写为数字。
 * Render the file in the requested format and audit it. CSV output is unchanged; Excel writes amounts and counts as
 * numbers according to the column formats.
 * @param formats 列序号 → 数字格式 / column index → number format
 * @param hide 按字段权限隐藏的列序号（自定义字段另按权限过滤）/ column indexes hidden by field-level security (custom fields are filtered too)
 */
async function finish(
  ctx: AuthContext,
  format: ListExportFormat,
  locale: Locale,
  auditEntity: Parameters<typeof auditExport>[1],
  query: Record<string, unknown>,
  base: string,
  header: string[],
  rows: unknown[][],
  truncated: boolean,
  formats: Record<number, NumberFormat> = {},
  custom?: { entity: CustomEntity; records: { custom: Prisma.JsonValue }[] },
  hide: number[] = [],
): Promise<ExportResult | ListXlsxResult> {
  // 去掉隐藏的列，数字格式随列序号前移 / drop hidden columns; number formats follow the shifted indexes
  if (hide.length) {
    const keep = (_: unknown, i: number) => !hide.includes(i);
    header = header.filter(keep);
    rows = rows.map((r) => r.filter(keep));
    formats = Object.fromEntries(Object.entries(formats).filter(([i]) => !hide.includes(Number(i))).map(([i, f]) => [Number(i) - hide.filter((h) => h < Number(i)).length, f]));
  }
  // 自定义字段（启用且未隐藏的）追加在最后几列 / active, visible custom fields are appended as the last columns
  if (custom) {
    const hiddenKeys = hiddenCustomKeys(ctx, custom.entity);
    const all = await fieldsOf(ctx.organizationId, custom.entity);
    const defs = all.filter((d) => d.isActive && !hiddenKeys.has(d.key));
    // 公式字段按记录计算（#81）；引用了隐藏字段的公式不输出 / formula fields are computed per record (#81); none when they use hidden fields
    const fieldTypes = formulaFieldTypes(custom.entity, all.filter((d) => d.isActive));
    const hiddenStd = new Set(hiddenFields(ctx, custom.entity));
    const hidden = (name: string) => (isCustomKey(name) ? hiddenKeys.has(name) : hiddenStd.has(name));
    const today = new Date().toISOString().slice(0, 10);
    // 查找字段（#85）导出为可见记录的名称 / lookups (#85) export the names of visible records
    const lookupName: Record<string, Record<string, string>> = {};
    for (const d of defs.filter((x) => x.type === 'LOOKUP')) {
      const ids = custom.records.map((r) => ((r.custom ?? {}) as Record<string, unknown>)[d.key]).filter((v): v is string => typeof v === 'string');
      lookupName[d.key] = await lookupNames(ctx, d.lookupEntity as LookupEntity, [...new Set(ids)]);
    }
    // 关联用户（#88）导出为用户名称 / users (#88) export as names
    const userName = defs.some((d) => d.type === 'USER')
      ? new Map((await prisma.user.findMany({ where: { organizationId: ctx.organizationId }, select: { id: true, name: true } })).map((u) => [u.id, u.name]))
      : new Map<string, string>();
    header = [...header, ...defs.map((d) => d.label)];
    rows = rows.map((r, i) => {
      const rec = (custom.records[i] ?? { custom: {} }) as Record<string, unknown>;
      const v = (rec.custom ?? {}) as Record<string, unknown>;
      return [
        ...r,
        ...defs.map((d) => {
          const raw = v[d.key];
          const x =
            d.type === 'FORMULA'
              ? formulaValue(d, rec, fieldTypes, { today, hidden })
              : d.type === 'LOOKUP'
                ? typeof raw === 'string'
                  ? (lookupName[d.key]?.[raw] ?? null)
                  : null
                : d.type === 'USER'
                  ? typeof raw === 'string'
                    ? (userName.get(raw) ?? null)
                    : null
                  : Array.isArray(raw)
                    ? raw.join('; ')
                    : raw;
          return typeof x === 'boolean' ? translate(locale, x ? 'common.yes' : 'common.no') : (x ?? null);
        }),
      ];
    });
  }
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  if (format === 'csv') {
    await auditExport(ctx, auditEntity, query, rows.length, truncated);
    return { filename: `${base}-${stamp}.csv`, csv: toCsv(header, rows), count: rows.length, truncated };
  }
  const cells: Cell[][] = rows.map((r) =>
    r.map((v, i) => {
      const f = formats[i];
      if (v === null || v === undefined || v === '') return null;
      if (f) return { value: Number(v), format: f };
      return typeof v === 'number' ? v : String(v);
    }),
  );
  await auditExport(ctx, auditEntity, { ...query, format: 'xlsx' }, rows.length, truncated);
  // 工作表名用列表名称（随语言）/ the sheet is named after the list, in the export language
  const sheet = translate(locale, `nav.${base}` as MessageKey);
  return { filename: `${base}-${stamp}.xlsx`, data: toXlsx([{ name: sheet, rows: [header, ...cells], boldRows: [0], freezeRows: 1 }]), count: rows.length, truncated };
}

/**
 * 列表导出（CSV 或 Excel）。查询参数与对应列表相同。
 * List export (CSV or Excel); query parameters are the same as the corresponding list.
 */
async function exportList(ctx: AuthContext, entity: ExportEntity, input: Record<string, string>, format: ListExportFormat): Promise<ExportResult | ListXlsxResult> {
  requirePermission(ctx, 'data.export');
  // 语言参数只决定表头与枚举文字，不参与筛选 / the locale only affects headers and enum labels, not filtering
  const { lang, ...params } = input;
  const locale = parseLang(lang);
  const t = (key: MessageKey) => translate(locale, key);
  // 组织自定义的下拉选项名称优先 / the organization's custom option labels take precedence
  const tEnum = await withOptionLabels(ctx.organizationId, (prefix, value) => tEnumIn(locale, prefix, value));
  const TIME_HEADER = (label: string) => translate(locale, 'export.timeHeader', { label });
  const take = EXPORT_MAX + 1;
  const orderBy = [{ createdAt: 'desc' as const }, { id: 'asc' as const }];
  // 按字段权限隐藏的列（列序号 → 字段）/ columns hidden by field-level security (index → field)
  const hideCols = (e: FieldEntity, cols: Record<number, string>) => {
    const hidden = hiddenFields(ctx, e);
    return Object.entries(cols).filter(([, f]) => hidden.includes(f)).map(([i]) => Number(i));
  };

  if (entity === 'leads') {
    const query = leadListSchema.parse(params);
    const rows = await prisma.lead.findMany({ where: { AND: [leadWhere(ctx, query, await gradeRange(ctx.organizationId, 'LEAD', query.grade)), await advancedWhere(ctx, 'LEAD', query.adv)] }, include: { owner: { select: { name: true, email: true } } }, orderBy, take });
    const truncated = rows.length > EXPORT_MAX;
    const data = rows.slice(0, EXPORT_MAX);
    return finish(
      ctx,
      format,
      locale,
      'lead',
      query,
      'leads',
      [t('leads.name'), t('leads.company'), t('leads.jobTitle'), t('leads.phone'), t('leads.mobile'), t('leads.email'), t('leads.source'), t('leads.status'), t('common.owner'), t('import.ownerEmail'), TIME_HEADER(t('common.createdAt')), t('common.description')],
      data.map((l) => [l.name, l.company, l.title, l.phone, l.mobile, l.email, tEnum('leadSource', l.source), tEnum('leadStatus', l.status), l.owner?.name, l.owner?.email, fmtTime(l.createdAt), l.description]),
      truncated,
      {},
      { entity: 'LEAD', records: data },
      hideCols('LEAD', { 2: 'title', 3: 'phone', 4: 'mobile', 5: 'email', 11: 'description' }),
    );
  }

  if (entity === 'tickets') {
    const query = ticketListSchema.parse(params);
    const rows = await prisma.ticket.findMany({
      where: ticketWhere(ctx, query),
      include: {
        account: { select: { name: true } },
        contact: { select: { name: true, phone: true, email: true } },
        owner: { select: { name: true } },
        _count: { select: { comments: true } },
      },
      orderBy,
      take,
    });
    const truncated = rows.length > EXPORT_MAX;
    const data = rows.slice(0, EXPORT_MAX);
    const now = new Date();
    return finish(
      ctx,
      format,
      locale,
      'ticket',
      query,
      'tickets',
      [
        t('tickets.number'),
        t('tickets.subject'),
        t('tickets.account'),
        t('tickets.contact'),
        t('contacts.phone'),
        t('contacts.email'),
        t('tickets.type'),
        t('tickets.channel'),
        t('tickets.priority'),
        t('tickets.status'),
        t('tickets.overdue'),
        t('common.owner'),
        TIME_HEADER(t('tickets.dueAt')),
        TIME_HEADER(t('tickets.resolvedAt')),
        TIME_HEADER(t('common.createdAt')),
        t('tickets.commentCount'),
        t('common.description'),
        t('tickets.resolution'),
      ],
      data.map((tk) => [
        tk.ticketNumber,
        tk.subject,
        tk.account.name,
        tk.contact?.name,
        tk.contact?.phone,
        tk.contact?.email,
        tEnum('ticketType', tk.type),
        tEnum('ticketChannel', tk.channel),
        tEnum('ticketPriority', tk.priority),
        tEnum('ticketStatus', tk.status),
        // 逾期按导出时刻计算 / overdue as of the export time
        tk.dueAt && tk.dueAt < now && OPEN_STATUSES.includes(tk.status) ? t('common.yes') : t('common.no'),
        tk.owner?.name,
        fmtTime(tk.dueAt),
        fmtTime(tk.resolvedAt),
        fmtTime(tk.createdAt),
        tk._count.comments,
        tk.description,
        tk.resolution,
      ]),
      truncated,
      { 15: 'int' },
      undefined,
      hideCols('CONTACT', { 4: 'phone', 5: 'email' }),
    );
  }

  if (entity === 'contacts') {
    const query = contactListSchema.parse(params);
    const rows = await prisma.contact.findMany({ where: contactWhere(ctx, query, await gradeRange(ctx.organizationId, 'CONTACT', query.grade)), include: { account: { select: { name: true, owner: { select: { name: true } } } } }, orderBy, take });
    const truncated = rows.length > EXPORT_MAX;
    const data = rows.slice(0, EXPORT_MAX);
    return finish(
      ctx,
      format,
      locale,
      'contact',
      query,
      'contacts',
      [t('contacts.name'), t('contacts.title'), t('contacts.phone'), t('contacts.email'), t('contacts.isPrimary'), t('contacts.account'), t('common.owner'), TIME_HEADER(t('common.createdAt'))],
      data.map((c) => [c.name, c.title, c.phone, c.email, c.isPrimary ? t('common.yes') : t('common.no'), c.account.name, c.account.owner?.name, fmtTime(c.createdAt)]),
      truncated,
      {},
      { entity: 'CONTACT', records: data },
      hideCols('CONTACT', { 1: 'title', 2: 'phone', 3: 'email' }),
    );
  }

  if (entity === 'accounts') {
    const query = accountListSchema.parse(params);
    const rows = await prisma.account.findMany({
      where: { AND: [accountWhere(ctx, query, await gradeRange(ctx.organizationId, 'ACCOUNT', query.grade), await territoryIdsFor(ctx, query.territoryId)), await advancedWhere(ctx, 'ACCOUNT', query.adv)] },
      include: { owner: { select: { name: true, email: true } }, territory: { select: { name: true } }, contacts: { where: { isPrimary: true }, take: 1 }, _count: { select: { contacts: true } } },
      orderBy,
      take,
    });
    const truncated = rows.length > EXPORT_MAX;
    const data = rows.slice(0, EXPORT_MAX);
    return finish(
      ctx,
      format,
      locale,
      'account',
      query,
      'accounts',
      [t('accounts.name'), t('accounts.industry'), t('accounts.phone'), t('accounts.website'), t('accounts.address'), t('common.owner'), t('import.ownerEmail'), t('contacts.isPrimary'), t('accounts.contactCount'), TIME_HEADER(t('common.createdAt')), t('common.description'), t('territories.territory')],
      data.map((a) => [a.name, tEnum('industry', a.industry), a.phone, a.website, a.address, a.owner?.name, a.owner?.email, a.contacts[0]?.name, a._count.contacts, fmtTime(a.createdAt), a.description, a.territory?.name]),
      truncated,
      { 8: 'int' },
      { entity: 'ACCOUNT', records: data },
      hideCols('ACCOUNT', { 2: 'phone', 3: 'website', 4: 'address', 10: 'description' }),
    );
  }

  if (entity === 'deals') {
    const query = dealListSchema.parse(params);
    const rows = await prisma.deal.findMany({
      where: { AND: [dealWhere(ctx, query, await gradeRange(ctx.organizationId, 'DEAL', query.grade), await territoryIdsFor(ctx, query.territoryId)), await advancedWhere(ctx, 'DEAL', query.adv)] },
      include: { owner: { select: { name: true, email: true } }, account: { select: { name: true } }, pipeline: { select: { name: true } } },
      orderBy,
      take,
    });
    const truncated = rows.length > EXPORT_MAX;
    const data = rows.slice(0, EXPORT_MAX);
    return finish(
      ctx,
      format,
      locale,
      'deal',
      query,
      'deals',
      [t('deals.name'), t('deals.account'), t('deals.amount'), t('deals.currency'), t('deals.stage'), t('deals.expectedCloseDate'), t('common.owner'), t('import.ownerEmail'), TIME_HEADER(t('common.createdAt')), t('common.description'), t('pipelines.pipeline')],
      data.map((d) => [d.name, d.account.name, d.amount.toFixed(2), d.currency, tEnum('dealStage', d.stage), fmtDate(d.expectedCloseDate), d.owner?.name, d.owner?.email, fmtTime(d.createdAt), d.description, d.pipeline.name]),
      truncated,
      { 2: 'money' },
      { entity: 'DEAL', records: data },
      hideCols('DEAL', { 9: 'description' }),
    );
  }

  const query = activityListSchema.parse(params);
  const rows = await prisma.activity.findMany({
    where: activityWhere(ctx, query),
    include: { owner: { select: { name: true } }, account: { select: { name: true } }, lead: { select: { name: true } }, deal: { select: { name: true } } },
    orderBy,
    take,
  });
  const truncated = rows.length > EXPORT_MAX;
  const data = rows.slice(0, EXPORT_MAX);
  return finish(
    ctx,
    format,
    locale,
    'activity',
    query,
    'activities',
    [t('activities.type'), t('activities.subject'), t('activities.content'), TIME_HEADER(t('activities.dueAt')), t('activities.status'), t('activities.account'), t('activities.lead'), t('activities.deal'), t('common.owner'), TIME_HEADER(t('common.createdAt'))],
    data.map((a) => [
      tEnum('activityType', a.type),
      a.subject,
      a.content,
      fmtTime(a.dueAt),
      a.completed ? t('activities.completed') : t('activities.pending'),
      a.account?.name,
      a.lead?.name,
      a.deal?.name,
      a.owner?.name,
      fmtTime(a.createdAt),
    ]),
    truncated,
  );
}

// ---------------------------------------------------------------------------
// 导入 / Import
// ---------------------------------------------------------------------------

export type ImportEntity = 'leads' | 'accounts' | 'contacts' | 'deals';
/** 由 importCsv 处理的对象（联系人与商机见 import-related.ts）/ entities handled by importCsv (contacts and deals: import-related.ts) */
export type BaseImportEntity = 'leads' | 'accounts';

/** 行错误原因（前端用 i18n 显示）/ Row error reasons (displayed via i18n) */
export type ImportReason =
  | 'required'
  | 'too_long'
  | 'invalid_email'
  | 'invalid_value'
  | 'owner_not_found'
  | 'owner_forbidden'
  | 'inactive_option'
  | 'not_editable'
  | 'record_not_editable'
  | 'invalid'
  | 'account_not_found'
  | 'account_ambiguous'
  | 'account_not_editable'
  | 'pipeline_not_found'
  | 'not_in_pipeline';

/** 导入请求 / Import request */
export const importSchema = z
  .strictObject({
  /** CSV 文本（与 xlsx 二选一）/ CSV text (exclusive with xlsx) */
  csv: z.string().min(1).max(IMPORT_MAX_CHARS).optional(),
  /** Excel（.xlsx）文件内容，Base64（与 csv 二选一）/ Excel (.xlsx) content in Base64 (exclusive with csv) */
  xlsx: z.string().min(1).max(IMPORT_MAX_XLSX_BASE64).optional(),
  /** 原文件名（导入记录中显示）/ original file name (shown in the import history) */
  fileName: z.string().trim().max(200).optional(),
  /** 手工对应：列序号 → 字段（null 为不导入）；不填时按表头自动对应 / manual mapping: column index → field (null skips); omitted = by header */
  mapping: z.record(z.string().regex(/^\d{1,3}$/), z.string().max(40).nullable()).optional(),
  dryRun: z.boolean().default(true),
  /** 重复记录：跳过（默认）、照常创建或更新已有记录 / duplicates: skip (default), create anyway or update the existing record */
  duplicates: z.enum(['skip', 'create', 'update']).default('skip'),
  /** 提示信息（如缺失的列名）使用的语言 / locale for messages such as missing column names */
  lang: z.enum(LOCALES).optional(),
  /** 未指定负责人的行：归导入人（默认）或按分配规则（仅线索）/ rows without an owner: the importer (default) or the assignment rules (leads only) */
  owner: z.enum(['self', 'rules']).default('self'),
  })
  .refine((v) => !v.csv !== !v.xlsx, { message: 'one_file', path: ['csv'] });

/** 读取文件（分析与导入共用）/ file input (shared by analysis and import) */
export const importFileSchema = z
  .strictObject({ csv: z.string().min(1).max(IMPORT_MAX_CHARS).optional(), xlsx: z.string().min(1).max(IMPORT_MAX_XLSX_BASE64).optional(), lang: z.enum(LOCALES).optional() })
  .refine((v) => !v.csv !== !v.xlsx, { message: 'one_file', path: ['csv'] });

/** 导入报告 / Import report */
export interface ImportReport {
  dryRun: boolean;
  total: number;
  valid: number;
  created: number;
  /** 更新的已有记录数（重复处理为“更新”时）/ existing records updated (duplicate policy "update") */
  updated: number;
  /** 正式导入后的导入记录 ID / the import batch id after a committed import */
  batchId?: string;
  /** 按分配规则分配的行数 / rows assigned by the assignment rules */
  assignedByRule: number;
  duplicates: { row: number; value: string }[];
  errors: { row: number; field: string; reason: ImportReason }[];
  unknownColumns: string[];
}

/** 列定义：表头（任一语言的标签或字段名）→ 字段 / Column definition: header (label in any locale or field name) → field */
export interface ColumnDef {
  field: string;
  /** 表头文案 key / header message key */
  label: MessageKey;
  required?: boolean;
  /** 枚举翻译前缀（可填中文标签或代码）/ enum translation prefix (label or code accepted) */
  enumPrefix?: string;
}

const LEAD_COLUMNS: ColumnDef[] = [
  { field: 'name', label: 'leads.name', required: true },
  { field: 'company', label: 'leads.company' },
  { field: 'title', label: 'leads.jobTitle' },
  { field: 'phone', label: 'leads.phone' },
  { field: 'mobile', label: 'leads.mobile' },
  { field: 'email', label: 'leads.email' },
  { field: 'source', label: 'leads.source', enumPrefix: 'leadSource' },
  { field: 'status', label: 'leads.status', enumPrefix: 'leadStatus' },
  { field: 'ownerEmail', label: 'import.ownerEmail' },
  { field: 'description', label: 'common.description' },
];

const ACCOUNT_COLUMNS: ColumnDef[] = [
  { field: 'name', label: 'accounts.name', required: true },
  { field: 'industry', label: 'accounts.industry', enumPrefix: 'industry' },
  { field: 'phone', label: 'accounts.phone' },
  { field: 'website', label: 'accounts.website' },
  { field: 'address', label: 'accounts.address' },
  { field: 'ownerEmail', label: 'import.ownerEmail' },
  { field: 'description', label: 'common.description' },
  { field: 'contactName', label: 'import.contactName' },
  { field: 'contactTitle', label: 'import.contactTitle' },
  { field: 'contactPhone', label: 'import.contactPhone' },
  { field: 'contactEmail', label: 'import.contactEmail' },
];

/** 联系人：按客户名称挂到已有客户 / contacts attach to existing accounts by name */
const CONTACT_COLUMNS: ColumnDef[] = [
  { field: 'name', label: 'contacts.name', required: true },
  { field: 'accountName', label: 'contacts.account', required: true },
  { field: 'title', label: 'contacts.title' },
  { field: 'phone', label: 'contacts.phone' },
  { field: 'email', label: 'contacts.email' },
  { field: 'isPrimary', label: 'contacts.isPrimary' },
];

/** 商机：按客户名称挂到已有客户，管道按名称 / deals attach to existing accounts by name; pipelines by name */
const DEAL_COLUMNS: ColumnDef[] = [
  { field: 'name', label: 'deals.name', required: true },
  { field: 'accountName', label: 'deals.account', required: true },
  { field: 'amount', label: 'deals.amount' },
  { field: 'currency', label: 'deals.currency' },
  { field: 'stage', label: 'deals.stage', enumPrefix: 'dealStage' },
  { field: 'pipelineName', label: 'pipelines.pipeline' },
  { field: 'expectedCloseDate', label: 'deals.expectedCloseDate' },
  { field: 'ownerEmail', label: 'import.ownerEmail' },
  { field: 'description', label: 'common.description' },
];

/** 各对象的列定义 / column definitions per entity */
export const COLUMNS: Record<ImportEntity, ColumnDef[]> = { leads: LEAD_COLUMNS, accounts: ACCOUNT_COLUMNS, contacts: CONTACT_COLUMNS, deals: DEAL_COLUMNS };

/** 导入对象 → 字段权限与自定义字段的对象 / import entity → entity for field security and custom fields */
export const FIELD_ENTITY: Record<ImportEntity, FieldEntity> = { leads: 'LEAD', accounts: 'ACCOUNT', contacts: 'CONTACT', deals: 'DEAL' };

/**
 * 示例行（模板，按语言）。
 * Example rows for templates, per locale.
 */
function example(entity: ImportEntity, locale: Locale): string[] {
  const t = (key: MessageKey) => translate(locale, key);
  switch (entity) {
    case 'leads':
      return [t('import.sample.leadName'), t('import.sample.company'), t('import.sample.jobTitle'), '021-55550000', '13800000000', 'sample@example.com', tEnumIn(locale, 'leadSource', 'EXHIBITION'), tEnumIn(locale, 'leadStatus', 'NEW'), '', t('import.exampleNote')];
    case 'accounts':
      return [t('import.sample.accountName'), tEnumIn(locale, 'industry', 'MANUFACTURING'), '0571-55550000', 'https://www.example.com', t('import.sample.address'), '', t('import.exampleNote'), t('import.sample.contactName'), t('import.sample.contactTitle'), '13700000000', 'contact@example.com'];
    case 'contacts':
      return [t('import.sample.contactName'), t('import.sample.accountName'), t('import.sample.contactTitle'), '13700000000', 'contact@example.com', t('common.no')];
    case 'deals':
      return [t('import.sample.dealName'), t('import.sample.accountName'), '120000.00', 'CNY', tEnumIn(locale, 'dealStage', 'QUALIFICATION'), '', '2027-03-31', '', t('import.exampleNote')];
  }
}

/**
 * 导入模板（表头 + 一行示例，按语言）。
 * Import template (header plus one example row) in the given locale.
 */
export function importTemplate(entity: ImportEntity, locale: Locale = DEFAULT_LOCALE): { filename: string; csv: string } {
  return { filename: `${entity}-import-template.csv`, csv: toCsv(COLUMNS[entity].map((c) => translate(locale, c.label)), [example(entity, locale)]) };
}

/**
 * 枚举值：接受代码或任一语言的标签，返回代码；空值返回 undefined；无法识别时原样返回（由校验报错）。
 * Enum value: accepts a code or its label in any locale; empty → undefined; unknown values pass through to fail validation.
 */
export function enumValue(prefix: string, raw: string): string | undefined {
  const v = raw.trim();
  if (!v) return undefined;
  const code = v.toUpperCase();
  if (allTranslations(`${prefix}.${code}`).length) return code;
  // 任一语言的标签（英文不区分大小写）/ a label in any locale (English is case-insensitive)
  const hit = enumCodes(prefix).find((c) => allTranslations(`${prefix}.${c}`).some((label) => label.toLowerCase() === v.toLowerCase()));
  return hit ?? v;
}

/**
 * Zod 问题 → 行错误原因。
 * Map a Zod issue to a row error reason.
 */
export function reasonOf(issue: z.core.$ZodIssue): ImportReason {
  if (issue.code === 'too_small') return 'required';
  if (issue.code === 'too_big') return 'too_long';
  if (issue.code === 'invalid_format' && (issue as { format?: string }).format === 'email') return 'invalid_email';
  if (issue.code === 'invalid_value' || issue.code === 'invalid_union') return 'invalid_value';
  return 'invalid';
}

/**
 * 读取导入文件为表格（CSV 或 Excel 的第一个工作表）。
 * Read the import file as a table (CSV, or the first worksheet of an Excel file).
 */
export function readTable(input: { csv?: string; xlsx?: string }): { table: string[][]; excel: boolean } {
  if (input.xlsx) return { table: readXlsx(Buffer.from(input.xlsx, 'base64')), excel: true };
  try {
    return { table: parseCsv(input.csv!), excel: false };
  } catch {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid CSV', { csv: ['unterminated_quote'] });
  }
}

/** 当前用户能否编辑该负责人的记录（汇报关系与读写共享）/ whether the user may edit a record with this owner (reports and read/write sharing) */
export function canEditRecord(ctx: AuthContext, ownerId: string | null, entity: 'LEAD' | 'ACCOUNT', id?: string): boolean {
  try {
    assertCanUpdate(ctx, { ownerId, id }, entity);
    return true;
  } catch {
    return false;
  }
}

/** 不能导入的自定义字段类型：公式、查找、自动编号、关联用户（#81、#85、#88）/ custom field types that cannot be imported */
export const NOT_IMPORTABLE = new Set<string>(['FORMULA', 'LOOKUP', 'AUTO_NUMBER', 'USER']);

/** 自定义字段在对应关系中的前缀 / prefix of custom fields in mappings */
export const CUSTOM = 'custom.';

/**
 * 按表头自动对应：标准字段按任一语言的名称或字段名，自定义字段按名称；同一字段只对应第一列。
 * Map by header: standard fields by their name in any locale or the field key, custom fields by label; a field maps
 * to its first column only.
 */
function autoMapping(header: string[], defs: ColumnDef[], customDefs: { key: string; label: string }[]): Record<string, string | null> {
  const used = new Set<string>();
  const out: Record<string, string | null> = {};
  header.forEach((h, i) => {
    const def = defs.find((d) => [...allTranslations(d.label), d.field].some((x) => x.toLowerCase() === h.toLowerCase()));
    const cdef = def ? undefined : customDefs.find((d) => d.label.toLowerCase() === h.toLowerCase());
    const key = def ? def.field : cdef ? CUSTOM + cdef.key : null;
    out[String(i)] = key && !used.has(key) ? key : null;
    if (key) used.add(key);
  });
  return out;
}

/**
 * 列对应 → 字段所在列、自定义字段列与未导入的列；手工对应时校验字段（未知或重复的字段 400）。
 * Mapping → field columns, custom field columns and unmapped columns; a manual mapping is validated (unknown or
 * duplicate fields are 400).
 */
export function mapColumns<D extends { key: string; label: string }>(header: string[], defs: ColumnDef[], customDefs: D[], mapping?: Record<string, string | null>) {
  const map = mapping ?? autoMapping(header, defs, customDefs);
  const errors: Record<string, string[]> = {};
  const indexOf: Record<string, number> = {};
  const customCols: { def: D; index: number }[] = [];
  const seen = new Set<string>();
  for (const [col, field] of Object.entries(map)) {
    const index = Number(col);
    if (index >= header.length) errors[`mapping.${col}`] = ['no_column'];
    if (!field) continue;
    if (seen.has(field)) errors[`mapping.${col}`] = ['duplicate'];
    seen.add(field);
    const cdef = field.startsWith(CUSTOM) ? customDefs.find((d) => CUSTOM + d.key === field) : undefined;
    if (cdef) customCols.push({ def: cdef, index });
    else if (defs.some((d) => d.field === field)) indexOf[field] = index;
    else errors[`mapping.${col}`] = ['unknown_field'];
  }
  if (Object.keys(errors).length) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid mapping', errors);
  const unknownColumns = header.filter((h, i) => h && !map[String(i)]);
  return { indexOf, customCols, unknownColumns };
}

/** 自定义字段定义 / custom field definition */
type CustomFieldDef = Awaited<ReturnType<typeof fieldsOf>>[number];

/** 是/否 单元格（任一语言）；空为 undefined，无法识别为 null / yes-no cell in any locale: empty → undefined, unknown → null */
export function yesNo(raw: string): boolean | undefined | null {
  const v = raw.trim().toLowerCase();
  if (!v) return undefined;
  if (['是', 'yes', 'true', '1', 'y'].includes(v)) return true;
  if (['否', 'no', 'false', '0', 'n'].includes(v)) return false;
  return null;
}

/**
 * 读取一行的自定义字段：按类型校验；勾选接受是/否、yes/no、true/false、1/0；Excel 日期为序列号；锁定字段有值时报错。
 * Read a row's custom fields: validated per type; checkboxes accept 是/否, yes/no, true/false, 1/0; Excel dates are
 * serial numbers; values in locked fields are errors.
 */
export function customValues(
  cells: string[],
  customCols: { def: CustomFieldDef; index: number }[],
  opts: { excel: boolean; lockedKeys: Set<string>; rowNo: number; errors: ImportReport['errors'] },
): Record<string, unknown> {
  const custom: Record<string, unknown> = {};
  for (const { def, index } of customCols) {
    let raw: unknown = uncsvCell(cells[index] ?? '').trim();
    // Excel 中的日期为序列号 / Excel stores dates as serial numbers
    if (opts.excel && def.type === 'DATE' && typeof raw === 'string') raw = excelSerialToDate(raw) ?? raw;
    if (def.type === 'CHECKBOX' && raw !== '') raw = yesNo(String(raw)) ?? raw;
    try {
      const v = normalize(def, raw);
      if (v !== undefined && opts.lockedKeys.has(def.key)) opts.errors.push({ row: opts.rowNo, field: def.label, reason: 'not_editable' });
      else if (v !== undefined) custom[def.key] = v;
    } catch {
      opts.errors.push({ row: opts.rowNo, field: def.label, reason: 'invalid_value' });
    }
  }
  return custom;
}

/**
 * 分析导入文件：表头、前 5 行样例、数据行数、建议的列对应与可选字段（含自定义字段）。
 * Analyse an import file: headers, the first five rows, the row count, the suggested mapping and the available fields
 * (custom ones included).
 */
export async function analyzeImport(ctx: AuthContext, entity: ImportEntity, input: z.infer<typeof importFileSchema>) {
  requirePermission(ctx, 'record.create');
  const { table } = readTable(input);
  if (!table.length) throw new ApiError(400, 'VALIDATION_ERROR', 'No data rows', { csv: ['no_rows'] });
  const header = table[0]!.map((h) => h.trim());
  const defs = COLUMNS[entity];
  const customDefs = (await fieldsOf(ctx.organizationId, FIELD_ENTITY[entity])).filter((d) => d.isActive && !NOT_IMPORTABLE.has(d.type));
  const locale = input.lang ?? DEFAULT_LOCALE;
  return {
    headers: header,
    sample: table.slice(1, 6).map((r) => header.map((_, i) => uncsvCell(r[i] ?? ''))),
    rows: table.length - 1,
    maxRows: IMPORT_MAX_ROWS,
    mapping: autoMapping(header, defs, customDefs),
    fields: [
      ...defs.map((d) => ({ key: d.field, label: translate(locale, d.label), required: !!d.required })),
      ...customDefs.map((d) => ({ key: CUSTOM + d.key, label: d.label, required: d.required })),
    ],
  };
}

/**
 * 导入线索或客户。dryRun 时只校验不写入。
 * Import leads or accounts; a dry run validates without writing.
 */
export async function importCsv(ctx: AuthContext, entity: BaseImportEntity, input: z.infer<typeof importSchema>): Promise<ImportReport> {
  requirePermission(ctx, 'record.create');
  if (input.owner === 'rules') {
    if (entity !== 'leads') throw new ApiError(400, 'VALIDATION_ERROR', 'Assignment rules apply to leads only', { owner: ['leads_only'] });
    requirePermission(ctx, 'owner.assign');
  }
  const { table, excel } = readTable(input);
  if (table.length < 2) throw new ApiError(400, 'VALIDATION_ERROR', 'No data rows', { csv: ['no_rows'] });
  if (table.length - 1 > IMPORT_MAX_ROWS) throw new ApiError(400, 'VALIDATION_ERROR', 'Too many rows', { csv: ['too_many_rows'] });

  // 列对应：手工指定或按表头自动对应；表头与启用的自定义字段名称相同的列作为自定义字段导入
  // column mapping: manual or by header; columns named like active custom fields import into them
  const header = table[0]!.map((h) => h.trim());
  const defs = COLUMNS[entity];
  const fieldEntity = FIELD_ENTITY[entity];
  // 公式字段不能导入 / formula fields cannot be imported
  const customDefs = (await fieldsOf(ctx.organizationId, fieldEntity)).filter((d) => d.isActive && !NOT_IMPORTABLE.has(d.type));
  const lockedKeys = lockedCustomKeys(ctx, fieldEntity);
  const { indexOf, customCols, unknownColumns } = mapColumns(header, defs, customDefs, input.mapping);
  const missing = defs.filter((d) => d.required && indexOf[d.field] === undefined);
  if (missing.length) throw new ApiError(400, 'VALIDATION_ERROR', 'Missing required column', { csv: missing.map((d) => `missing_column:${translate(input.lang ?? DEFAULT_LOCALE, d.label)}`) });

  // 负责人：本组织启用用户的邮箱 / owners: active users of the organization by email
  const users = await prisma.user.findMany({ where: { organizationId: ctx.organizationId, isActive: true }, select: { id: true, email: true } });
  const userByEmail = new Map(users.map((u) => [u.email.toLowerCase(), u.id]));

  // 已有记录用于查重（整个组织范围）/ existing keys for duplicate detection (organization wide)
  // 键 → 已有记录（ID 与负责人，“更新”时使用；同键多条时取最早的一条）/ key → existing record (id and owner, for updates; the oldest when several)
  const existingRecords = new Map<string, { id: string; ownerId: string | null }>();
  const rowsForKeys =
    entity === 'leads'
      ? (await prisma.lead.findMany({ where: { organizationId: ctx.organizationId, email: { not: null } }, select: { id: true, email: true, ownerId: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).map((l) => ({ key: l.email!.toLowerCase(), id: l.id, ownerId: l.ownerId }))
      : (await prisma.account.findMany({ where: { organizationId: ctx.organizationId }, select: { id: true, name: true, ownerId: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).map((a) => ({ key: a.name.trim().toLowerCase(), id: a.id, ownerId: a.ownerId }));
  for (const r of rowsForKeys) if (!existingRecords.has(r.key)) existingRecords.set(r.key, { id: r.id, ownerId: r.ownerId });
  const existing = new Set<string>(existingRecords.keys());
  // 文件中已更新过的记录（同一记录在文件中出现多次时只更新第一次）/ records already updated by this file (only the first occurrence updates)
  const updatedKeys = new Set<string>();

  // 下拉字段按组织配置识别：先匹配自定义名称，再匹配内置的中英文名称或代码；停用的选项不能导入
  // picklists follow the organization's setup: custom labels first, then built-in labels or codes; inactive options are refused
  const optionFields: Record<string, PicklistField> = entity === 'leads' ? { source: 'LEAD_SOURCE', status: 'LEAD_STATUS' } : { industry: 'INDUSTRY' };
  const options: Record<string, PicklistOption[]> = {};
  for (const [f, pf] of Object.entries(optionFields)) options[f] = await getPicklist(ctx.organizationId, pf);
  const optionValue = (field: string, prefix: string, v: string) => {
    const hit = options[field]?.find((o) => o.label && o.label.toLowerCase() === v.trim().toLowerCase());
    return hit ? hit.value : enumValue(prefix, v);
  };

  const report: ImportReport = { dryRun: input.dryRun, total: table.length - 1, valid: 0, created: 0, updated: 0, assignedByRule: 0, duplicates: [], errors: [], unknownColumns };
  const toCreate: { data: Record<string, unknown>; contact?: Record<string, unknown> }[] = [];
  /** 要更新的已有记录：只写入文件中有值的字段 / existing records to update: only fields with values in the file */
  const toUpdate: { id: string; data: Record<string, unknown>; custom: Record<string, unknown> }[] = [];

  table.slice(1).forEach((cells, i) => {
    const rowNo = i + 2; // 文件中的行号（含表头）/ line number in the file, header included
    const raw: Record<string, string> = {};
    for (const d of defs) {
      const idx = indexOf[d.field];
      if (idx === undefined) continue;
      // 还原导出时为防公式注入加的单引号，使“导出→导入”数据一致 / undo export escaping so export → import round-trips
      const v = uncsvCell(cells[idx] ?? '');
      raw[d.field] = d.enumPrefix ? (optionValue(d.field, d.enumPrefix, v) ?? '') : v;
    }
    const errors: ImportReport['errors'] = [];

    // 负责人 / owner
    let ownerId: string | undefined;
    const ownerEmail = raw.ownerEmail?.trim().toLowerCase();
    if (ownerEmail) {
      ownerId = userByEmail.get(ownerEmail);
      if (!ownerId) errors.push({ row: rowNo, field: 'ownerEmail', reason: 'owner_not_found' });
      else if (ownerId !== ctx.userId && !can(ctx, 'owner.assign')) errors.push({ row: rowNo, field: 'ownerEmail', reason: 'owner_forbidden' });
    }

    const { contactName, contactTitle, contactPhone, contactEmail, ...rest } = raw;
    delete rest.ownerEmail;
    // 可选列空值视为 null；必填列保留空串，使校验报告“必填”而非“格式不正确”
    // empty optional cells become null; required cells stay '' so validation reports "required" rather than "invalid"
    const requiredFields = new Set(defs.filter((d) => d.required).map((d) => d.field));
    const cleaned: Record<string, unknown> = Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, v === '' && !requiredFields.has(k) ? null : v]));
    if (entity === 'leads' && cleaned.status === null) delete cleaned.status;
    // 下拉字段：不存在的选项报“值不正确”，停用的选项报“已停用”（不再交给格式校验重复报错）
    // picklists: unknown options report invalid_value and inactive ones inactive_option (not reported again by the schema)
    for (const field of Object.keys(optionFields)) {
      const value = cleaned[field];
      if (typeof value !== 'string') continue;
      const option = options[field]!.find((o) => o.value === value);
      if (!option || !option.isActive) {
        errors.push({ row: rowNo, field, reason: option ? 'inactive_option' : 'invalid_value' });
        delete cleaned[field];
      }
    }
    const parsed = (entity === 'leads' ? leadCreateSchema : accountCreateSchema).safeParse({ ...cleaned, ownerId: ownerId ?? undefined });
    if (!parsed.success) for (const issue of parsed.error.issues) errors.push({ row: rowNo, field: String(issue.path[0] ?? ''), reason: reasonOf(issue) });

    // 字段权限：隐藏或只读的字段新建时只能留空 / field-level security: hidden or read-only fields must stay empty on create
    if (parsed.success) {
      for (const f of lockedFields(ctx, fieldEntity)) if ((parsed.data as Record<string, unknown>)[f] != null) errors.push({ row: rowNo, field: f, reason: 'not_editable' });
    }

    let contact: Record<string, unknown> | undefined;
    if (entity === 'accounts' && (contactName || contactTitle || contactPhone || contactEmail)) {
      const c = contactCreateSchema.safeParse({ name: contactName ?? '', title: contactTitle || null, phone: contactPhone || null, email: contactEmail || null, isPrimary: true });
      if (c.success) {
        contact = c.data;
        for (const f of lockedFields(ctx, 'CONTACT')) if ((c.data as Record<string, unknown>)[f] != null) errors.push({ row: rowNo, field: `contact.${f}`, reason: 'not_editable' });
      } else for (const issue of c.error.issues) errors.push({ row: rowNo, field: `contact.${String(issue.path[0] ?? '')}`, reason: reasonOf(issue) });
    }

    // 自定义字段：按类型校验；勾选接受是/否、yes/no、true/false、1/0；必填字段必须有值
    // custom fields: validated per type; checkboxes accept 是/否, yes/no, true/false, 1/0; required ones must have a value
    const custom = customValues(cells, customCols, { excel, lockedKeys, rowNo, errors });
    // 重复处理为“更新”且匹配到已有记录：更新该记录（必填的自定义字段不要求，已有值保留）
    // duplicate policy "update" with a matching existing record: update it (required custom fields are not required; existing values stay)
    const rowKey = entity === 'leads' ? raw.email?.trim().toLowerCase() || undefined : raw.name?.trim().toLowerCase() || undefined;
    const target = input.duplicates === 'update' && rowKey && !updatedKeys.has(rowKey) ? existingRecords.get(rowKey) : undefined;

    // 不可编辑的必填字段不要求有值 / required fields the importer cannot edit are not required
    if (!target) for (const d of customDefs) if (d.required && !lockedKeys.has(d.key) && custom[d.key] === undefined && !errors.some((e) => e.field === d.label)) errors.push({ row: rowNo, field: d.label, reason: 'required' });

    if (target) {
      // 只能更新自己可编辑的记录；没有指派权限时不能改负责人 / only records the importer may edit; no owner change without owner.assign
      const field = entity === 'leads' ? 'email' : 'name';
      if (!canEditRecord(ctx, target.ownerId, fieldEntity as 'LEAD' | 'ACCOUNT', target.id)) errors.push({ row: rowNo, field, reason: 'record_not_editable' });
      if (ownerId && ownerId !== target.ownerId && !can(ctx, 'owner.assign')) {
        const i = errors.findIndex((e) => e.field === 'ownerEmail' && e.reason === 'owner_forbidden');
        if (i < 0) errors.push({ row: rowNo, field: 'ownerEmail', reason: 'owner_forbidden' });
      } else {
        // 新建时“只能指派给自己”的限制不适用于负责人不变的更新 / the create-time self-only rule does not apply when the owner is unchanged
        const i = errors.findIndex((e) => e.field === 'ownerEmail' && e.reason === 'owner_forbidden');
        if (i >= 0 && ownerId === target.ownerId) errors.splice(i, 1);
      }
    }
    if (errors.length || !parsed.success) {
      report.errors.push(...errors);
      return;
    }
    const data: Record<string, unknown> = { ...(parsed.data as Record<string, unknown>), custom };
    if (target) {
      // 只写入文件中有值的列（空单元格不清空已有值）/ only cells with values are written (empty cells never clear values)
      const changes = Object.fromEntries(Object.entries(parsed.data as Record<string, unknown>).filter(([k, v]) => k !== 'custom' && v !== null && v !== undefined && (k === 'ownerId' ? !!ownerId : raw[k] !== undefined && raw[k] !== '')));
      report.duplicates.push({ row: rowNo, value: rowKey! });
      updatedKeys.add(rowKey!);
      report.valid += 1;
      toUpdate.push({ id: target.id, data: changes, custom });
      return;
    }
    const key = entity === 'leads' ? (data.email as string | null)?.toLowerCase() : String(data.name).trim().toLowerCase();
    if (key && existing.has(key)) {
      report.duplicates.push({ row: rowNo, value: entity === 'leads' ? String(data.email) : String(data.name) });
      if (input.duplicates !== 'create') return;
    }
    if (key) existing.add(key); // 文件内重复也算重复 / duplicates within the file count too
    report.valid += 1;
    toCreate.push({ data, contact });
  });

  if (input.dryRun || (toCreate.length === 0 && toUpdate.length === 0)) return report;

  await prisma.$transaction(
    async (tx) => {
      const createdIds: string[] = [];
      const updatedIds: string[] = [];
      const territoryOf = entity === 'accounts' ? await territoryMatcher(ctx.organizationId, tx) : null;
      // 导入用到的自定义选项：与删除选项互斥并在事务内复核 / custom options used by the import: exclusive with removal, re-checked
      const optionField = entity === 'leads' ? 'source' : 'industry';
      for (const value of new Set(toCreate.map((item) => item.data[optionField]).filter((v): v is string => typeof v === 'string'))) {
        await lockCustomOption(tx, ctx.organizationId, entity === 'leads' ? 'LEAD_SOURCE' : 'INDUSTRY', value, optionField);
      }
      for (const item of toCreate) {
        const { ownerId, ...data } = item.data as { ownerId?: string | null } & Record<string, unknown>;
        // 文件中指定的负责人优先；否则按规则（选择时）；最后归导入人 / the file's owner first, then the rules (when chosen), then the importer
        const assigned = !ownerId && input.owner === 'rules' ? await assignByRules(tx, ctx.organizationId, data as Record<string, string | null>) : null;
        const owner = ownerId ?? assigned?.ownerId ?? ctx.userId;
        if (entity === 'leads') {
          const lead = await tx.lead.create({ data: { ...(data as Omit<Prisma.LeadUncheckedCreateInput, 'organizationId'>), organizationId: ctx.organizationId, ownerId: owner } });
          createdIds.push(lead.id);
          await audit(tx, {
            ...by(ctx),
            action: 'lead.create',
            entityType: 'lead',
            entityId: lead.id,
            changes: { after: snapshot('lead', lead), via: 'lead.import', ...(assigned ? { assignmentRule: assigned.ruleName } : {}) },
          });
          if (assigned) report.assignedByRule += 1;
        } else {
          const account = await tx.account.create({
            data: { ...(data as Omit<Prisma.AccountUncheckedCreateInput, 'organizationId'>), ...territoryOf!({ ...data, ownerId: owner }), organizationId: ctx.organizationId, ownerId: owner },
          });
          createdIds.push(account.id);
          await audit(tx, { ...by(ctx), action: 'account.create', entityType: 'account', entityId: account.id, changes: { after: snapshot('account', account), via: 'account.import' } });
          if (item.contact) {
            const c = await tx.contact.create({
              data: { ...(item.contact as Omit<Prisma.ContactUncheckedCreateInput, 'organizationId' | 'accountId'>), organizationId: ctx.organizationId, accountId: account.id },
            });
            await audit(tx, { ...by(ctx), action: 'contact.create', entityType: 'contact', entityId: c.id, changes: { after: snapshot('contact', c), via: 'account.import' } });
          }
        }
        report.created += 1;
      }
      // 更新已有记录：只写有值的字段，自定义字段合并；写审计（注明来自导入）
      // update existing records: only fields with values, custom values merged; audited as coming from the import
      for (const item of toUpdate) {
        const auditEntity = entity === 'leads' ? 'lead' : 'account';
        const before = entity === 'leads' ? await tx.lead.findUniqueOrThrow({ where: { id: item.id } }) : await tx.account.findUniqueOrThrow({ where: { id: item.id } });
        const custom = Object.keys(item.custom).length ? { custom: { ...((before.custom ?? {}) as Record<string, unknown>), ...item.custom } as Prisma.InputJsonValue } : {};
        const after =
          entity === 'leads'
            ? await tx.lead.update({ where: { id: item.id }, data: { ...(item.data as Prisma.LeadUncheckedUpdateInput), ...custom } })
            : await tx.account.update({ where: { id: item.id }, data: { ...(item.data as Prisma.AccountUncheckedUpdateInput), ...custom } });
        const fields = diff(auditEntity, before as unknown as Record<string, unknown>, after as unknown as Record<string, unknown>);
        await audit(tx, { ...by(ctx), action: `${auditEntity}.update`, entityType: auditEntity, entityId: item.id, changes: { fields, ...(Object.keys(item.custom).length ? { customKeys: Object.keys(item.custom) } : {}), via: `${auditEntity}.import` } });
        updatedIds.push(item.id);
        report.updated += 1;
      }
      // 导入记录：可在 7 天内撤销新建的记录 / the import batch: created records can be undone within 7 days
      const batch = await tx.importBatch.create({
        data: {
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          entity,
          fileName: input.fileName ?? null,
          duplicatePolicy: input.duplicates,
          total: report.total,
          created: report.created,
          updated: report.updated,
          skipped: report.duplicates.length - report.updated - (input.duplicates === 'create' ? report.duplicates.length : 0),
          failed: new Set(report.errors.map((e) => e.row)).size,
          records: { create: [...createdIds.map((recordId) => ({ recordId, action: 'CREATED' })), ...updatedIds.map((recordId) => ({ recordId, action: 'UPDATED' }))] },
        },
      });
      report.batchId = batch.id;
      const entityType = entity === 'leads' ? 'lead' : 'account';
      await audit(tx, {
        ...by(ctx),
        action: `${entityType}.import`,
        entityType,
        changes: {
          total: report.total,
          created: report.created,
          duplicates: report.duplicates.length,
          errors: report.errors.length,
          duplicatePolicy: input.duplicates,
          updated: report.updated,
          batchId: batch.id,
          ...(input.owner === 'rules' ? { assignedByRule: report.assignedByRule } : {}),
        },
      });
    },
    { timeout: 120_000 },
  );
  return report;
}
