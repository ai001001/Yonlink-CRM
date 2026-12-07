/**
 * 销售管道（对标 Zoho 的 Pipelines）：每条管道从组织的商机阶段中选用一部分并排序（3–12 个，必须包含赢单与输单，二者排在最后）。
 * - 自定义阶段（#84，CUSTOM_1–6）须先在下拉选项中启用才能加入管道；标准管道只含 6 个内置阶段。
 * - 每个组织有且只有一个默认管道（数据库保证；首次需要时由数据库建立“标准管道”）；新建商机不指定管道时进入默认管道。
 * - 商机的阶段必须属于其管道（应用校验，数据库触发器兜底）；管道去掉的阶段不能仍有商机使用（409，触发器兜底）。
 * - 停用的管道不能新建或转入商机；默认管道不能停用或删除；有商机的管道不能删除。每组织最多 20 条。
 * - 维护需 customfield.manage（与下拉选项相同），所有人可读取；修改写审计。
 * Sales pipelines (cf. Zoho): each pipeline is an ordered subset of the organization's deal stages (3–12, won and lost
 * always included and last). Custom stages (#84, CUSTOM_1–6) must be enabled in pick lists before joining a pipeline;
 * the standard pipeline holds the six built-in stages. Exactly one default per organization (database-enforced; created as the standard
 * pipeline by the database when first needed); new deals without a pipeline join it. A deal's stage must belong to its
 * pipeline (checked by the app, backed by a trigger); stages still used by deals cannot be removed. Inactive pipelines
 * accept no new or moved deals; the default can be neither deactivated nor deleted; pipelines with deals cannot be
 * deleted. At most 20. Maintenance needs customfield.manage (like pick lists); everyone can read; changes are audited.
 */
import { z } from 'zod';
import { Prisma } from '@/generated/prisma/client';
import { DealStage } from '@/generated/prisma/enums';
import { audit, by } from '../audit';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import { requirePermission } from '../permissions';
import { requiredText } from '../validation';
import { getPicklist } from './picklists';

/** 每组织最多管道数 / max pipelines per organization */
export const MAX_PIPELINES = 20;
/** 已关闭的阶段（排在最后）/ closed stages (always last) */
const CLOSED: DealStage[] = [DealStage.CLOSED_WON, DealStage.CLOSED_LOST];
/** 全部阶段（含自定义阶段）/ every stage (custom ones included) */
export const ALL_STAGES = Object.values(DealStage);
/** 自定义阶段（#84）/ custom stages (#84) */
export const CUSTOM_STAGES: readonly DealStage[] = ALL_STAGES.filter((s) => s.startsWith('CUSTOM_'));
/** 标准管道的阶段（内置的 6 个）/ stages of the standard pipeline (the six built-in ones) */
export const STANDARD_STAGES: readonly DealStage[] = ALL_STAGES.filter((s) => !CUSTOM_STAGES.includes(s));

const stagesSchema = z
  .array(z.enum(DealStage))
  .min(3)
  .max(ALL_STAGES.length)
  .superRefine((v, ctx) => {
    if (new Set(v).size !== v.length) ctx.addIssue({ code: 'custom', message: 'duplicate' });
    if (!CLOSED.every((c) => v.includes(c))) ctx.addIssue({ code: 'custom', message: 'closed_required' });
  })
  // 进行中阶段保持给定顺序，赢单、输单排在最后 / open stages keep their order; won and lost go last
  .transform((v) => [...v.filter((s) => !CLOSED.includes(s)), ...CLOSED]);

/** 新建 / create */
export const pipelineCreateSchema = z.strictObject({ name: requiredText(50), stages: stagesSchema, isActive: z.boolean().default(true) });
/** 修改（isDefault 只能设为 true）/ update (isDefault can only be set to true) */
export const pipelineUpdateSchema = z.strictObject({ name: requiredText(50), stages: stagesSchema, isActive: z.boolean(), isDefault: z.literal(true), position: z.number().int().min(0).max(1000) }).partial();
/** 列表查询 / list query */
export const pipelineListSchema = z.strictObject({ active: z.enum(['true']).optional() });

const select = { id: true, name: true, stages: true, isDefault: true, isActive: true, position: true, createdAt: true, updatedAt: true, _count: { select: { deals: true } } } satisfies Prisma.PipelineSelect;
type Row = Prisma.PipelineGetPayload<{ select: typeof select }>;

/** 审计快照 / audit snapshot */
const snap = (p: Pick<Row, 'name' | 'stages' | 'isDefault' | 'isActive'>) => ({ name: p.name, stages: p.stages, isDefault: p.isDefault, isActive: p.isActive });

/** 名称重复 / duplicate names */
function nameTaken(err: unknown): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ApiError(409, 'CONFLICT', 'Pipeline name already exists', { name: ['taken'] });
  throw err;
}

/**
 * 默认管道（没有时建立“标准管道”，与数据库触发器使用同一把组织级锁）。
 * The default pipeline (created as the standard pipeline when missing, under the same organization lock as the trigger).
 */
export async function defaultPipeline(organizationId: string, client: Prisma.TransactionClient = prisma) {
  const found = await client.pipeline.findFirst({ where: { organizationId, isDefault: true }, select });
  if (found) return found;
  const run = async (tx: Prisma.TransactionClient) => {
    await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtextextended(${`pipeline-default:${organizationId}`}, 0))`;
    return (
      (await tx.pipeline.findFirst({ where: { organizationId, isDefault: true }, select })) ??
      (await tx.pipeline.create({ data: { organizationId, name: '标准管道', stages: [...STANDARD_STAGES], isDefault: true }, select }))
    );
  };
  return client === prisma ? prisma.$transaction(run) : run(client);
}

/**
 * 组织的管道（默认在前，再按位置与建立时间）；可只列启用的。
 * The organization's pipelines (default first, then by position and creation); optionally active ones only.
 */
export async function listPipelines(ctx: AuthContext, query: z.infer<typeof pipelineListSchema> = {}) {
  await defaultPipeline(ctx.organizationId);
  const items = await prisma.pipeline.findMany({
    where: { organizationId: ctx.organizationId, ...(query.active ? { isActive: true } : {}) },
    select,
    orderBy: [{ isDefault: 'desc' }, { position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
  });
  return { items };
}

/**
 * 为商机确定管道：给定时须为本组织启用的管道，否则用默认管道。
 * Resolve a deal's pipeline: a given one must be an active pipeline of the organization; otherwise the default.
 * @throws ApiError 400 pipelineId not_found / inactive
 */
export async function resolvePipeline(organizationId: string, pipelineId: string | undefined | null) {
  if (!pipelineId) return defaultPipeline(organizationId);
  const p = await prisma.pipeline.findFirst({ where: { id: pipelineId, organizationId }, select });
  if (!p) throw new ApiError(400, 'VALIDATION_ERROR', 'Unknown pipeline', { pipelineId: ['not_found'] });
  if (!p.isActive) throw new ApiError(400, 'VALIDATION_ERROR', 'Inactive pipeline', { pipelineId: ['inactive'] });
  return p;
}

/**
 * 管道中第一个启用的进行中阶段（新建商机不填阶段时使用）。
 * The pipeline's first active open stage (used when a new deal has no stage).
 */
export async function firstOpenStage(organizationId: string, stages: readonly DealStage[]): Promise<DealStage> {
  const active = new Set((await getPicklist(organizationId, 'DEAL_STAGE')).filter((o) => o.isActive).map((o) => o.value));
  return stages.find((s) => !CLOSED.includes(s) && active.has(s)) ?? stages.find((s) => !CLOSED.includes(s))!;
}

/** 阶段须属于管道 / the stage must belong to the pipeline */
export function assertStageInPipeline(stage: DealStage, pipeline: { stages: readonly DealStage[] }): void {
  if (!pipeline.stages.includes(stage)) throw new ApiError(400, 'VALIDATION_ERROR', 'The stage is not in the pipeline', { stage: ['not_in_pipeline'] });
}

/**
 * 新加入管道的自定义阶段须已在下拉选项中启用（未启用的只有占位名称）；已在管道中的不再检查。
 * Custom stages newly added to a pipeline must be enabled in pick lists (disabled ones only have placeholder names);
 * stages already in the pipeline are not re-checked.
 * @throws ApiError 400 stages inactive_stage:代码 / inactive_stage:code
 */
async function assertCustomStagesActive(organizationId: string, stages: readonly DealStage[], current: readonly DealStage[]): Promise<void> {
  const added = stages.filter((s) => CUSTOM_STAGES.includes(s) && !current.includes(s));
  if (!added.length) return;
  const active = new Set((await getPicklist(organizationId, 'DEAL_STAGE')).filter((o) => o.isActive).map((o) => o.value));
  const bad = added.filter((s) => !active.has(s));
  if (bad.length) throw new ApiError(400, 'VALIDATION_ERROR', 'Custom stages must be enabled first', { stages: bad.map((s) => `inactive_stage:${s}`) });
}

/**
 * 新建管道（组织内串行判断上限）。
 * Create a pipeline (the cap is checked under an organization lock).
 */
export async function createPipeline(ctx: AuthContext, input: z.infer<typeof pipelineCreateSchema>) {
  requirePermission(ctx, 'customfield.manage');
  await assertCustomStagesActive(ctx.organizationId, input.stages, []);
  await defaultPipeline(ctx.organizationId);
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtextextended(${`pipelines:${ctx.organizationId}`}, 0))`;
      const count = await tx.pipeline.count({ where: { organizationId: ctx.organizationId } });
      if (count >= MAX_PIPELINES) throw new ApiError(409, 'CONFLICT', 'Too many pipelines', { name: ['limit_reached'] });
      const p = await tx.pipeline.create({ data: { ...input, organizationId: ctx.organizationId, position: count }, select });
      await audit(tx, { ...by(ctx), action: 'pipeline.create', entityType: 'pipeline', entityId: p.id, changes: { after: snap(p) } });
      return p;
    });
  } catch (err) {
    nameTaken(err);
  }
}

/**
 * 修改管道：名称、阶段、启用、位置，或设为默认。去掉的阶段若仍有商机使用则 409（列出这些阶段）；默认管道不能停用。
 * Update a pipeline: name, stages, active, position, or make it the default. Removing stages still used by deals is 409
 * (listing them); the default cannot be deactivated.
 */
export async function updatePipeline(ctx: AuthContext, id: string, input: z.infer<typeof pipelineUpdateSchema>) {
  requirePermission(ctx, 'customfield.manage');
  try {
    return await prisma.$transaction(async (tx) => {
      // 锁定管道行：与商机检查阶段（共享锁）串行 / lock the row; serialises with deals' stage checks (share locks)
      const [locked] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM pipelines WHERE id = ${id}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
      if (!locked) throw notFound();
      const current = await tx.pipeline.findUniqueOrThrow({ where: { id }, select });
      if (input.stages) await assertCustomStagesActive(ctx.organizationId, input.stages, current.stages);
      const becomesDefault = input.isDefault === true && !current.isDefault;
      if (input.isActive === false && (current.isDefault || becomesDefault)) throw new ApiError(409, 'CONFLICT', 'The default pipeline must stay active', { isActive: ['default'] });
      if (becomesDefault && current.isActive === false && input.isActive !== true) throw new ApiError(409, 'CONFLICT', 'Inactive pipelines cannot be the default', { isDefault: ['inactive'] });
      if (input.stages) {
        const removed = current.stages.filter((s) => !input.stages!.includes(s));
        if (removed.length) {
          const used = await tx.deal.groupBy({ by: ['stage'], where: { organizationId: ctx.organizationId, pipelineId: id, stage: { in: removed } }, orderBy: { stage: 'asc' } });
          if (used.length) throw new ApiError(409, 'CONFLICT', 'Stages still used by deals', { stages: used.map((u) => `in_use:${u.stage}`) });
        }
      }
      if (becomesDefault) await tx.pipeline.updateMany({ where: { organizationId: ctx.organizationId, isDefault: true }, data: { isDefault: false } });
      const p = await tx.pipeline.update({ where: { id }, data: { name: input.name, stages: input.stages, isActive: input.isActive, position: input.position, ...(becomesDefault ? { isDefault: true } : {}) }, select });
      const before = snap(current);
      const after = snap(p);
      const fields = Object.fromEntries((Object.keys(after) as (keyof typeof after)[]).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k])).map((k) => [k, [before[k], after[k]]]));
      if (Object.keys(fields).length) await audit(tx, { ...by(ctx), action: 'pipeline.update', entityType: 'pipeline', entityId: id, changes: { name: p.name, fields } });
      return p;
    });
  } catch (err) {
    nameTaken(err);
  }
}

/**
 * 删除管道：默认管道或仍有商机时 409（外键兜底）。
 * Delete a pipeline: 409 for the default or while deals remain (the foreign key backs this up).
 */
export async function deletePipeline(ctx: AuthContext, id: string): Promise<void> {
  requirePermission(ctx, 'customfield.manage');
  const current = await prisma.pipeline.findFirst({ where: { id, organizationId: ctx.organizationId }, select });
  if (!current) throw notFound();
  if (current.isDefault) throw new ApiError(409, 'CONFLICT', 'The default pipeline cannot be deleted', { pipeline: ['default'] });
  if (current._count.deals) throw new ApiError(409, 'CONFLICT', 'The pipeline has deals', { pipeline: ['in_use'] });
  try {
    await prisma.$transaction(async (tx) => {
      await tx.pipeline.delete({ where: { id } });
      await audit(tx, { ...by(ctx), action: 'pipeline.delete', entityType: 'pipeline', entityId: id, changes: { before: snap(current) } });
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && (err.code === 'P2003' || err.code === 'P2014')) throw new ApiError(409, 'CONFLICT', 'The pipeline has deals', { pipeline: ['in_use'] });
    throw err;
  }
}
