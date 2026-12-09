/**
 * 联系人与商机导入（#80，对标 Zoho 的联系人与商机导入）：与线索、客户共用导入向导（模板、列对应、预检、导入记录与撤销）。
 * - 两者都按“所属客户”的名称挂到已有客户上：须为导入人能看到的客户；同名客户有多个时报错，不猜测。
 *   联系人属于客户资料，导入人还须能编辑该客户（与手工新建联系人相同）。
 * - 联系人：重复键为邮箱（组织范围）；“主要联系人”为是时，同一客户的其他主要联系人取消（文件中后出现的为准）。
 * - 商机：重复键为“客户 + 商机名称”；管道按名称（须启用，不填为默认管道）；阶段须为启用的选项且属于管道，不填为管道中
 *   第一个启用的进行中阶段；负责人按邮箱（指派他人需 owner.assign）；金额、币种、预计成交日期按商机规则校验。
 * - 重复处理只支持“跳过”与“仍然创建”（“更新已有记录”仅线索与客户支持，请求 400）。
 * - 与线索、客户导入相同，属系统写入：不执行验证规则、布局规则、字段依赖与工作流；字段权限照常执行。
 * Contact and deal import (#80, cf. Zoho): shares the import wizard with leads and accounts (template, mapping, dry
 * run, import history and undo).
 * - Both attach to an existing account by its name: one the importer can see; several accounts with that name are an
 *   error rather than a guess. Contacts are part of the account, so the importer must also be able to edit it.
 * - Contacts: the duplicate key is the email (organization wide); "primary" clears the account's other primary
 *   contacts (the later row in the file wins).
 * - Deals: the duplicate key is account + name; the pipeline is looked up by name (active; defaults to the default
 *   pipeline); the stage must be an active option in the pipeline, defaulting to its first active open stage; the
 *   owner is looked up by email (others need owner.assign); amount, currency and close date follow the deal rules.
 * - Duplicates may be skipped or created; "update existing" is for leads and accounts only (400).
 * - Like lead and account imports this is a system write: validation rules, layout rules, field dependencies and
 *   workflows do not run; field-level security does.
 */
import type { z } from 'zod';
import type { Prisma } from '@/generated/prisma/client';
import type { DealStage } from '@/generated/prisma/enums';
import { DEFAULT_LOCALE, translate } from '@/i18n';
import { audit, by, snapshot } from '../audit';
import type { AuthContext } from '../auth';
import { uncsvCell } from '../csv';
import { prisma } from '../db';
import { ApiError } from '../errors';
import { lockedCustomKeys, lockedFields } from '../field-security';
import { excelSerialToDate } from '../xlsx-read';
import { can, requirePermission, visible } from '../permissions';
import { contactCreateSchema } from './accounts';
import { fieldsOf } from './custom-fields';
import { dealCreateSchema } from './deals';
import { getPicklist } from './picklists';
import { defaultPipeline, firstOpenStage } from './pipelines';
import {
  COLUMNS,
  FIELD_ENTITY,
  IMPORT_MAX_ROWS,
  canEditRecord,
  customValues,
  enumValue,
  mapColumns,
  readTable,
  reasonOf,
  yesNo,
  NOT_IMPORTABLE,
  type ImportReport,
  type importSchema,
} from './import-export';

/** 联系人与商机 / contacts and deals */
export type RelatedImportEntity = 'contacts' | 'deals';

/** 待新建的记录 / a record to create */
interface Pending {
  accountId: string;
  data: Record<string, unknown>;
  custom: Record<string, unknown>;
}

/**
 * 导入联系人或商机。dryRun 时只校验不写入。
 * Import contacts or deals; a dry run validates without writing.
 */
export async function importRelated(ctx: AuthContext, entity: RelatedImportEntity, input: z.infer<typeof importSchema>): Promise<ImportReport> {
  requirePermission(ctx, 'record.create');
  if (input.owner === 'rules') throw new ApiError(400, 'VALIDATION_ERROR', 'Assignment rules apply to leads only', { owner: ['leads_only'] });
  if (input.duplicates === 'update') throw new ApiError(400, 'VALIDATION_ERROR', 'Updating existing records is not supported', { duplicates: ['not_supported'] });
  const { table, excel } = readTable(input);
  if (table.length < 2) throw new ApiError(400, 'VALIDATION_ERROR', 'No data rows', { csv: ['no_rows'] });
  if (table.length - 1 > IMPORT_MAX_ROWS) throw new ApiError(400, 'VALIDATION_ERROR', 'Too many rows', { csv: ['too_many_rows'] });

  const header = table[0]!.map((h) => h.trim());
  const defs = COLUMNS[entity];
  const fieldEntity = FIELD_ENTITY[entity];
  // 公式字段不能导入 / formula fields cannot be imported
  const customDefs = (await fieldsOf(ctx.organizationId, fieldEntity)).filter((d) => d.isActive && !NOT_IMPORTABLE.has(d.type));
  const lockedKeys = lockedCustomKeys(ctx, fieldEntity);
  const locked = lockedFields(ctx, fieldEntity);
  const { indexOf, customCols, unknownColumns } = mapColumns(header, defs, customDefs, input.mapping);
  const missing = defs.filter((d) => d.required && indexOf[d.field] === undefined);
  if (missing.length) throw new ApiError(400, 'VALIDATION_ERROR', 'Missing required column', { csv: missing.map((d) => `missing_column:${translate(input.lang ?? DEFAULT_LOCALE, d.label)}`) });

  // 可见的客户（按名称，不区分大小写）/ visible accounts by name (case-insensitive)
  const accounts = await prisma.account.findMany({ where: visible(ctx, 'ACCOUNT'), select: { id: true, name: true, ownerId: true } });
  const accountsByName = new Map<string, { id: string; ownerId: string | null }[]>();
  for (const a of accounts) {
    const key = a.name.trim().toLowerCase();
    accountsByName.set(key, [...(accountsByName.get(key) ?? []), a]);
  }

  // 查重键（组织范围）/ duplicate keys (organization wide)
  const existing = new Set<string>(
    entity === 'contacts'
      ? (await prisma.contact.findMany({ where: { organizationId: ctx.organizationId, email: { not: null } }, select: { email: true } })).map((c) => c.email!.toLowerCase())
      : (await prisma.deal.findMany({ where: { organizationId: ctx.organizationId }, select: { accountId: true, name: true } })).map((d) => `${d.accountId}|${d.name.trim().toLowerCase()}`),
  );

  // 商机：负责人、管道与阶段 / deals: owners, pipelines and stages
  const userByEmail = new Map<string, string>();
  const pipelinesByName = new Map<string, { id: string; isActive: boolean; stages: DealStage[] }>();
  let fallbackPipeline: { id: string; stages: DealStage[] } | null = null;
  const stageOptions = entity === 'deals' ? await getPicklist(ctx.organizationId, 'DEAL_STAGE') : [];
  const firstStage = new Map<string, DealStage>();
  if (entity === 'deals') {
    const users = await prisma.user.findMany({ where: { organizationId: ctx.organizationId, isActive: true }, select: { id: true, email: true } });
    for (const u of users) userByEmail.set(u.email.toLowerCase(), u.id);
    fallbackPipeline = await defaultPipeline(ctx.organizationId);
    for (const p of await prisma.pipeline.findMany({ where: { organizationId: ctx.organizationId }, select: { id: true, name: true, isActive: true, stages: true } })) {
      pipelinesByName.set(p.name.trim().toLowerCase(), p);
    }
  }
  const stageOf = (v: string) => {
    const hit = stageOptions.find((o) => o.label && o.label.toLowerCase() === v.trim().toLowerCase());
    return hit ? hit.value : enumValue('dealStage', v);
  };

  const report: ImportReport = { dryRun: input.dryRun, total: table.length - 1, valid: 0, created: 0, updated: 0, assignedByRule: 0, duplicates: [], errors: [], unknownColumns };
  const toCreate: Pending[] = [];

  for (const [i, cells] of table.slice(1).entries()) {
    const rowNo = i + 2; // 文件中的行号（含表头）/ line number in the file, header included
    const raw: Record<string, string> = {};
    for (const d of defs) {
      const idx = indexOf[d.field];
      if (idx !== undefined) raw[d.field] = uncsvCell(cells[idx] ?? '').trim();
    }
    const errors: ImportReport['errors'] = [];
    const opt = (v: string | undefined) => (v ? v : null);

    // 所属客户 / the account
    let account: { id: string; ownerId: string | null } | undefined;
    const accountName = raw.accountName ?? '';
    if (!accountName) errors.push({ row: rowNo, field: 'accountName', reason: 'required' });
    else {
      const hits = accountsByName.get(accountName.toLowerCase()) ?? [];
      if (hits.length === 0) errors.push({ row: rowNo, field: 'accountName', reason: 'account_not_found' });
      else if (hits.length > 1) errors.push({ row: rowNo, field: 'accountName', reason: 'account_ambiguous' });
      else account = hits[0];
    }

    let data: Record<string, unknown> | null = null;
    if (entity === 'contacts') {
      if (account && !canEditRecord(ctx, account.ownerId, 'ACCOUNT')) errors.push({ row: rowNo, field: 'accountName', reason: 'account_not_editable' });
      const primary = yesNo(raw.isPrimary ?? '');
      if (primary === null) errors.push({ row: rowNo, field: 'isPrimary', reason: 'invalid_value' });
      const parsed = contactCreateSchema.safeParse({ name: raw.name ?? '', title: opt(raw.title), phone: opt(raw.phone), email: opt(raw.email), isPrimary: primary ?? false });
      if (parsed.success) data = parsed.data;
      else for (const issue of parsed.error.issues) errors.push({ row: rowNo, field: String(issue.path[0] ?? ''), reason: reasonOf(issue) });
    } else {
      // 负责人 / owner
      let ownerId: string | undefined;
      const ownerEmail = raw.ownerEmail?.toLowerCase();
      if (ownerEmail) {
        ownerId = userByEmail.get(ownerEmail);
        if (!ownerId) errors.push({ row: rowNo, field: 'ownerEmail', reason: 'owner_not_found' });
        else if (ownerId !== ctx.userId && !can(ctx, 'owner.assign')) errors.push({ row: rowNo, field: 'ownerEmail', reason: 'owner_forbidden' });
      }
      // 管道 / pipeline
      let pipeline: { id: string; stages: DealStage[] } | null = fallbackPipeline;
      if (raw.pipelineName) {
        const p = pipelinesByName.get(raw.pipelineName.toLowerCase());
        pipeline = p?.isActive ? p : null;
        if (!pipeline) errors.push({ row: rowNo, field: 'pipelineName', reason: p ? 'inactive_option' : 'pipeline_not_found' });
      }
      // 阶段：启用的选项且属于管道；不填为管道中第一个启用的进行中阶段 / stage: an active option in the pipeline, else its first active open stage
      let stage: string | undefined;
      if (raw.stage) {
        stage = stageOf(raw.stage);
        const option = stageOptions.find((o) => o.value === stage);
        if (!option || !option.isActive) {
          errors.push({ row: rowNo, field: 'stage', reason: option ? 'inactive_option' : 'invalid_value' });
          stage = undefined;
        } else if (pipeline && !pipeline.stages.includes(stage as DealStage)) {
          errors.push({ row: rowNo, field: 'stage', reason: 'not_in_pipeline' });
          stage = undefined;
        }
      } else if (pipeline) {
        if (!firstStage.has(pipeline.id)) firstStage.set(pipeline.id, await firstOpenStage(ctx.organizationId, pipeline.stages));
        stage = firstStage.get(pipeline.id);
      }
      // 金额允许千分位逗号；Excel 中的日期为序列号；也接受 2027/3/31 / amounts may use thousands separators; Excel dates are serials; 2027/3/31 is accepted
      const amount = raw.amount ? raw.amount.replace(/,/g, '') : undefined;
      let close = raw.expectedCloseDate || undefined;
      if (close && excel) close = excelSerialToDate(close) ?? close;
      const slash = close?.match(/^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/);
      if (slash) close = `${slash[1]}-${slash[2]!.padStart(2, '0')}-${slash[3]!.padStart(2, '0')}`;
      const parsed = dealCreateSchema.safeParse({
        name: raw.name ?? '',
        accountId: account?.id ?? '00000000-0000-4000-8000-000000000000',
        amount,
        currency: raw.currency ? raw.currency.toUpperCase() : undefined,
        stage,
        expectedCloseDate: close ?? null,
        description: opt(raw.description),
        ownerId,
        pipelineId: pipeline?.id,
      });
      if (parsed.success) data = parsed.data;
      else for (const issue of parsed.error.issues) if (issue.path[0] !== 'accountId') errors.push({ row: rowNo, field: String(issue.path[0] ?? ''), reason: reasonOf(issue) });
    }

    // 字段权限：隐藏或只读的字段新建时只能留空 / field-level security: hidden or read-only fields must stay empty on create
    if (data) for (const f of locked) if (data[f] != null && !(f === 'isPrimary' && data[f] === false)) errors.push({ row: rowNo, field: f, reason: 'not_editable' });

    const custom = customValues(cells, customCols, { excel, lockedKeys, rowNo, errors });
    // 不可编辑的必填字段不要求有值 / required fields the importer cannot edit are not required
    for (const d of customDefs) if (d.required && !lockedKeys.has(d.key) && custom[d.key] === undefined && !errors.some((e) => e.field === d.label)) errors.push({ row: rowNo, field: d.label, reason: 'required' });

    if (errors.length || !data || !account) {
      report.errors.push(...errors);
      continue;
    }
    const key = entity === 'contacts' ? (data.email as string | null)?.toLowerCase() : `${account.id}|${String(data.name).trim().toLowerCase()}`;
    if (key && existing.has(key)) {
      report.duplicates.push({ row: rowNo, value: entity === 'contacts' ? String(data.email) : `${accountName} / ${String(data.name)}` });
      if (input.duplicates !== 'create') continue;
    }
    if (key) existing.add(key); // 文件内重复也算重复 / duplicates within the file count too
    report.valid += 1;
    toCreate.push({ accountId: account.id, data, custom });
  }

  if (input.dryRun || toCreate.length === 0) return report;

  await prisma.$transaction(
    async (tx) => {
      const createdIds: string[] = [];
      for (const item of toCreate) {
        if (entity === 'contacts') {
          // custom 由校验后的自定义字段覆盖 / custom is replaced by the validated custom values
          const fields = item.data as z.infer<typeof contactCreateSchema>;
          if (fields.isPrimary) await tx.contact.updateMany({ where: { organizationId: ctx.organizationId, accountId: item.accountId }, data: { isPrimary: false } });
          const c = await tx.contact.create({ data: { ...fields, custom: item.custom as Prisma.InputJsonValue, organizationId: ctx.organizationId, accountId: item.accountId } });
          createdIds.push(c.id);
          await audit(tx, { ...by(ctx), action: 'contact.create', entityType: 'contact', entityId: c.id, changes: { after: snapshot('contact', c), via: 'contact.import' } });
        } else {
          const fields = item.data as z.infer<typeof dealCreateSchema>;
          const deal = await tx.deal.create({ data: { ...fields, accountId: item.accountId, custom: item.custom as Prisma.InputJsonValue, organizationId: ctx.organizationId, ownerId: fields.ownerId ?? ctx.userId } });
          createdIds.push(deal.id);
          await audit(tx, { ...by(ctx), action: 'deal.create', entityType: 'deal', entityId: deal.id, changes: { after: snapshot('deal', deal), via: 'deal.import' } });
        }
        report.created += 1;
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
          updated: 0,
          skipped: input.duplicates === 'create' ? 0 : report.duplicates.length,
          failed: new Set(report.errors.map((e) => e.row)).size,
          records: { create: createdIds.map((recordId) => ({ recordId, action: 'CREATED' })) },
        },
      });
      report.batchId = batch.id;
      const entityType = entity === 'contacts' ? 'contact' : 'deal';
      await audit(tx, {
        ...by(ctx),
        action: `${entityType}.import`,
        entityType,
        changes: { total: report.total, created: report.created, duplicates: report.duplicates.length, errors: report.errors.length, duplicatePolicy: input.duplicates, batchId: batch.id },
      });
    },
    { timeout: 120_000 },
  );
  return report;
}
