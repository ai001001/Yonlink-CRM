/**
 * 自定义仪表盘（对标 Zoho 的 Dashboards）：每个仪表盘由最多 12 个组件组成，组件引用已保存的自定义报表：
 * - REPORT：显示报表结果（汇总为图表与分组表，明细为前 10 行）。
 * - KPI：显示一个数字：记录数，或汇总报表某个汇总项的合计。
 * 运行时以查看者身份执行报表，可见范围、字段权限与共享规则都按查看者生效；单个组件失败（报表已删除或不可用、使用了隐藏字段）
 * 只影响该组件。仪表盘属于创建人，可共享给全组织（需 view.share）；共享的仪表盘只能引用共享的报表。他人可复制为自己的仪表盘。
 * 每人最多 20 个；维护写审计。
 * Custom dashboards (cf. Zoho): up to 12 components, each referencing a saved custom report — REPORT shows the result
 * (charts and groups for summaries, the first 10 rows for details) and KPI shows one number (the record count or a
 * summary measure total). Reports run as the viewer, so visibility, field-level security and sharing apply to the
 * viewer; a failing component (deleted or unavailable report, hidden fields) affects only itself. Dashboards belong to
 * their creator and can be shared organization-wide (view.share); shared dashboards may only reference shared
 * reports. Others can copy them. At most 20 per user; changes are audited.
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '@/generated/prisma/client';
import { audit, by } from '../audit';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import { can, requirePermission } from '../permissions';
import { optionalText, requiredText } from '../validation';
import { definitionSchema, getReport, runDefinition, type ReportDefinition } from './custom-reports';

/** 每人最多仪表盘数 / max dashboards per user */
export const MAX_DASHBOARDS = 20;
/** 每个仪表盘最多组件数（数据库约束同步）/ max components per dashboard (mirrors a database check) */
export const MAX_COMPONENTS = 12;
/** 明细组件显示的行数 / rows shown by detail components */
export const DETAIL_ROWS = 10;

const componentSchema = z.strictObject({
  id: z.uuid().optional(),
  type: z.enum(['REPORT', 'KPI']),
  reportId: z.uuid(),
  title: optionalText(60),
  width: z.union([z.literal(1), z.literal(2)]).default(1),
  /** KPI：COUNT 为记录数，MEASURE_n 为汇总报表第 n 个汇总项的合计 / KPI: COUNT or the total of the report's n-th measure */
  metric: z.enum(['COUNT', 'MEASURE_0', 'MEASURE_1', 'MEASURE_2']).default('COUNT'),
});
export type DashboardComponent = Required<Omit<z.infer<typeof componentSchema>, 'title'>> & { title: string | null };

const fields = {
  name: requiredText(100),
  description: optionalText(500),
  shared: z.boolean().default(false),
  components: z.array(componentSchema).max(MAX_COMPONENTS).default([]),
};
/** 新建 / create */
export const dashboardCreateSchema = z.strictObject(fields);
/** 修改（整体替换组件）/ update (components are replaced) */
export const dashboardUpdateSchema = z.strictObject({ ...fields, shared: z.boolean(), components: z.array(componentSchema).max(MAX_COMPONENTS) }).partial();

const select = {
  id: true,
  name: true,
  description: true,
  shared: true,
  components: true,
  ownerId: true,
  createdAt: true,
  updatedAt: true,
  owner: { select: { id: true, name: true } },
} satisfies Prisma.DashboardSelect;
type Row = Prisma.DashboardGetPayload<{ select: typeof select }>;

/** 审计快照（组件只记类型与报表）/ audit snapshot (components by type and report only) */
const snap = (d: { name: string; shared: boolean; components: unknown }) => ({
  name: d.name,
  shared: d.shared,
  components: (d.components as DashboardComponent[]).map((c) => `${c.type}:${c.reportId}`),
});

/** 名称重复 / duplicate names */
function nameTaken(err: unknown): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ApiError(409, 'CONFLICT', 'Dashboard name already exists', { name: ['taken'] });
  throw err;
}

/**
 * 校验组件并补全 ID：报表须对当前用户可用；共享的仪表盘只能引用共享的报表。
 * Validate components and assign ids: reports must be available to the user; shared dashboards reference shared reports only.
 */
async function checkComponents(ctx: AuthContext, list: z.infer<typeof componentSchema>[], shared: boolean): Promise<DashboardComponent[]> {
  const errors: Record<string, string[]> = {};
  const out: DashboardComponent[] = [];
  const ids = new Set<string>();
  for (const [i, c] of list.entries()) {
    const id = c.id && !ids.has(c.id) ? c.id : randomUUID();
    ids.add(id);
    try {
      const r = await getReport(ctx, c.reportId);
      if (shared && !r.shared) errors[`components.${i}.reportId`] = ['report_not_shared'];
      if (c.type === 'KPI' && c.metric !== 'COUNT') {
        const n = Number(c.metric.slice(8));
        if (!r.groupBy || n >= (r.measures as unknown[]).length) errors[`components.${i}.metric`] = ['metric_unavailable'];
      }
    } catch {
      errors[`components.${i}.reportId`] = ['not_found'];
    }
    out.push({ id, type: c.type, reportId: c.reportId, title: c.title ?? null, width: c.width, metric: c.metric });
  }
  if (Object.keys(errors).length) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid components', errors);
  return out;
}

/** 当前用户可见的仪表盘条件 / dashboards visible to the user */
const visibleTo = (ctx: AuthContext): Prisma.DashboardWhereInput => ({ organizationId: ctx.organizationId, OR: [{ ownerId: ctx.userId }, { shared: true }] });

/**
 * 自己的与共享的仪表盘（不含组件结果）。
 * The user's own and shared dashboards (without component results).
 */
export async function listDashboards(ctx: AuthContext) {
  const items = await prisma.dashboard.findMany({ where: visibleTo(ctx), select, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
  return { items: items.map((d) => ({ ...d, mine: d.ownerId === ctx.userId })), limit: MAX_DASHBOARDS };
}

/**
 * 读取仪表盘（自己的或共享的），不可见时 404。
 * Load a dashboard (own or shared); 404 when not visible.
 */
export async function getDashboard(ctx: AuthContext, id: string): Promise<Row & { mine: boolean }> {
  const d = await prisma.dashboard.findFirst({ where: { AND: [{ id }, visibleTo(ctx)] }, select });
  if (!d) throw notFound();
  return { ...d, mine: d.ownerId === ctx.userId };
}

/**
 * 新建仪表盘（每人上限，组织内按用户串行判断）。
 * Create a dashboard (per-user cap checked under a lock).
 */
export async function createDashboard(ctx: AuthContext, input: z.infer<typeof dashboardCreateSchema>) {
  if (input.shared) requirePermission(ctx, 'view.share');
  const components = await checkComponents(ctx, input.components, input.shared);
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtextextended(${`dashboard:${ctx.organizationId}:${ctx.userId}`}, 0))`;
      if ((await tx.dashboard.count({ where: { organizationId: ctx.organizationId, ownerId: ctx.userId } })) >= MAX_DASHBOARDS) {
        throw new ApiError(409, 'CONFLICT', 'Too many dashboards', { name: ['limit_reached'] });
      }
      const d = await tx.dashboard.create({
        data: { organizationId: ctx.organizationId, ownerId: ctx.userId, name: input.name, description: input.description, shared: input.shared, components: components as unknown as Prisma.InputJsonValue },
        select,
      });
      await audit(tx, { ...by(ctx), action: 'dashboard.create', entityType: 'dashboard', entityId: d.id, changes: { after: snap(d) } });
      return { ...d, mine: true };
    });
  } catch (err) {
    nameTaken(err);
  }
}

/**
 * 修改仪表盘（只有创建人；改为共享需 view.share）。
 * Update a dashboard (creator only; sharing needs view.share).
 */
export async function updateDashboard(ctx: AuthContext, id: string, input: z.infer<typeof dashboardUpdateSchema>) {
  const current = await getDashboard(ctx, id);
  if (!current.mine) throw new ApiError(403, 'FORBIDDEN', 'Only the creator can edit this dashboard', { dashboard: ['creator_only'] });
  if (input.shared && !current.shared) requirePermission(ctx, 'view.share');
  const shared = input.shared ?? current.shared;
  // 组件未改但改为共享时，仍按共享规则复核原组件 / when only sharing changes, the existing components are re-checked
  const components = await checkComponents(ctx, input.components ?? (current.components as DashboardComponent[]), shared);
  try {
    return await prisma.$transaction(async (tx) => {
      const d = await tx.dashboard.update({
        where: { id },
        data: { name: input.name, description: input.description, shared: input.shared, components: components as unknown as Prisma.InputJsonValue },
        select,
      });
      const before = snap(current);
      const after = snap(d);
      const changed = Object.fromEntries((Object.keys(after) as (keyof typeof after)[]).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k])).map((k) => [k, [before[k], after[k]]]));
      if (Object.keys(changed).length) await audit(tx, { ...by(ctx), action: 'dashboard.update', entityType: 'dashboard', entityId: id, changes: { name: d.name, fields: changed } });
      return { ...d, mine: true };
    });
  } catch (err) {
    nameTaken(err);
  }
}

/**
 * 删除仪表盘（创建人，或有 view.share 时可删除共享的）。
 * Delete a dashboard (the creator, or anyone with view.share for shared ones).
 */
export async function deleteDashboard(ctx: AuthContext, id: string): Promise<void> {
  const current = await getDashboard(ctx, id);
  if (!current.mine && !(current.shared && can(ctx, 'view.share'))) throw new ApiError(403, 'FORBIDDEN', 'Permission denied', { dashboard: ['creator_only'] });
  await prisma.$transaction(async (tx) => {
    await tx.dashboard.delete({ where: { id } });
    await audit(tx, { ...by(ctx), action: 'dashboard.delete', entityType: 'dashboard', entityId: id, changes: { before: snap(current) } });
  });
}

/**
 * 复制为自己的仪表盘（私有，名称加“副本”；只保留自己仍可用的报表组件）。
 * Copy into a private dashboard of one's own (named with a copy suffix; only components whose reports are still
 * available are kept).
 */
export async function cloneDashboard(ctx: AuthContext, id: string, name: string) {
  const source = await getDashboard(ctx, id);
  const kept: z.infer<typeof componentSchema>[] = [];
  for (const c of source.components as DashboardComponent[]) {
    try {
      await getReport(ctx, c.reportId);
      kept.push({ type: c.type, reportId: c.reportId, title: c.title, width: c.width, metric: c.metric });
    } catch {
      // 不可用的报表组件不复制 / components with unavailable reports are not copied
    }
  }
  return createDashboard(ctx, { name, description: source.description, shared: false, components: kept });
}

/** 组件结果 / a component's result */
export type ComponentData =
  | { id: string; ok: true; report: { id: string; name: string; definition: ReportDefinition }; result?: Awaited<ReturnType<typeof runDefinition>>; value?: string | number | null; currency?: string | null }
  | { id: string; ok: false; error: 'report_unavailable' | 'field_hidden' | 'metric_unavailable' | 'failed' };

/**
 * 运行仪表盘的全部组件（以查看者身份；单个组件失败不影响其他组件）。
 * Run every component as the viewer (one failing component does not affect the others).
 */
export async function dashboardData(ctx: AuthContext, id: string) {
  const d = await getDashboard(ctx, id);
  const components = d.components as DashboardComponent[];
  const data: ComponentData[] = [];
  for (const c of components) {
    let report;
    try {
      report = await getReport(ctx, c.reportId);
    } catch {
      data.push({ id: c.id, ok: false, error: 'report_unavailable' });
      continue;
    }
    const definition = definitionSchema.parse({ entity: report.entity, moduleId: report.moduleId, columns: report.columns, filters: report.filters, groupBy: report.groupBy, measures: report.measures, chart: report.chart, sort: report.sort });
    try {
      const result = await runDefinition(ctx, definition, { page: 1, pageSize: DETAIL_ROWS });
      const info = { id: report.id, name: report.name, definition };
      if (c.type === 'REPORT') {
        data.push({ id: c.id, ok: true, report: info, result });
        continue;
      }
      if (c.metric === 'COUNT') data.push({ id: c.id, ok: true, report: info, value: result.kind === 'detail' ? result.total : result.totals.count });
      else {
        const n = Number(c.metric.slice(8));
        if (result.kind !== 'summary' || n >= result.totals.measures.length) data.push({ id: c.id, ok: false, error: 'metric_unavailable' });
        else data.push({ id: c.id, ok: true, report: info, value: result.totals.measures[n] ?? null, currency: result.currency });
      }
    } catch (err) {
      const hidden = err instanceof ApiError && err.status === 403;
      if (!hidden && !(err instanceof ApiError)) console.error('[dashboard] component failed', err instanceof Error ? err.message : 'unknown');
      // 自定义模块已停用时报表不可用 / the report is unavailable once its custom module is inactive
      const gone = err instanceof ApiError && err.status === 404;
      data.push({ id: c.id, ok: false, error: hidden ? 'field_hidden' : gone ? 'report_unavailable' : 'failed' });
    }
  }
  return { dashboard: d, components: data };
}
