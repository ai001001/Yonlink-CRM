/**
 * 角色权限（RBAC）与记录可见范围。所有判定在服务端完成，角色每个请求都从数据库读取。
 * Role-based permissions and record visibility. Decided server-side; the role is read from the DB per request.
 */
import type { UserRole } from '@/generated/prisma/enums';
import type { AuthContext } from './auth';
import { ApiError, notFound } from './errors';
import type { SharedEntity } from './record-access';

/** 权限点 / Permissions */
export type Permission =
  | 'record.read.all' // 查看全部业务记录（否则只看自己负责的）/ read every record (otherwise own only)
  | 'record.create'
  | 'record.update.all' // 编辑全部记录（否则只能编辑自己负责的）/ edit every record (otherwise own only)
  | 'record.update.own'
  | 'record.delete'
  | 'owner.assign' // 把负责人设为他人 / assign records to others
  | 'audit.read'
  | 'product.manage' // 维护产品目录 / maintain the product catalog
  | 'tag.manage' // 标签改名、改色、删除 / rename, recolour and delete tags
  | 'recycle.purge' // 回收站彻底删除与清空 / permanently delete from the recycle bin
  | 'view.share' // 共享视图给全组织 / share saved views with the organization
  | 'forecast.manage' // 设定销售目标 / set sales targets
  | 'campaign.manage' // 维护市场活动 / maintain campaigns
  | 'sla.manage' // 维护工单 SLA 规则 / maintain the ticket SLA policy
  | 'scoring.manage' // 维护线索评分规则 / maintain lead scoring rules
  | 'assignment.manage' // 维护线索分配规则 / maintain lead assignment rules
  | 'workflow.manage' // 维护工作流规则 / maintain workflow rules
  | 'approval.manage' // 维护报价单审批规则 / maintain the quote approval policy
  | 'quote.approve' // 审批报价单 / approve quotes
  | 'integration.manage' // 管理 API 密钥与 Webhook（仅管理员）/ manage API keys and webhooks (admins only)
  | 'validation.manage' // 维护字段验证规则 / maintain validation rules
  | 'customfield.manage' // 维护自定义字段（仅管理员）/ maintain custom fields (admins only)
  | 'portal.manage' // 客户门户设置与开通联系人（管理员、经理）/ portal settings and contact access (admins, managers)
  | 'cadence.manage' // 维护销售节奏（管理员、经理）/ maintain cadences (admins, managers)
  | 'blueprint.manage' // 维护流程蓝图（管理员、经理）/ maintain blueprints (admins, managers)
  | 'macro.manage' // 维护共享宏（管理员、经理）/ maintain shared macros (admins, managers)
  | 'emailtemplate.manage' // 维护邮件模板（管理员、经理）/ maintain email templates (admins, managers)
  | 'printtemplate.manage' // 维护打印模板（管理员、经理，#100）/ maintain print templates (admins, managers, #100)
  | 'territory.manage' // 维护区域、手工指定客户区域（管理员、经理）/ maintain territories and set account territories (admins, managers)
  | 'purchase.read' // 查看供应商与采购单（含采购成本）/ view vendors and purchase orders (purchase costs included)
  | 'purchase.manage' // 维护供应商、新建与处理采购单 / maintain vendors, create and process purchase orders
  | 'kb.manage' // 发布、归档、修改与删除知识库文章 / publish, archive, edit and delete knowledge-base articles
  | 'rate.manage' // 维护汇率（影响发票快照与本币汇总，仅管理员）/ maintain exchange rates (invoice snapshots and base totals; admins only)
  | 'data.export' // 导出 CSV（批量带走客户数据，仅管理员与经理）/ CSV export (bulk data egress; admins and managers only)
  | 'privacy.manage' // 隐私与合规：匿名化与保留期限（不可恢复，仅管理员）/ privacy: anonymisation and retention (irreversible; admins only)
  | 'user.manage';

/** 角色 → 权限 / Role → permissions */
export const ROLE_PERMISSIONS: Record<UserRole, readonly Permission[]> = {
  ADMIN: ['record.read.all', 'record.create', 'record.update.all', 'record.update.own', 'record.delete', 'owner.assign', 'audit.read', 'user.manage', 'data.export', 'product.manage', 'tag.manage', 'recycle.purge', 'view.share', 'forecast.manage', 'rate.manage', 'campaign.manage', 'sla.manage', 'scoring.manage', 'assignment.manage', 'workflow.manage', 'approval.manage', 'quote.approve', 'integration.manage', 'validation.manage', 'customfield.manage', 'territory.manage', 'macro.manage', 'emailtemplate.manage', 'printtemplate.manage', 'blueprint.manage', 'cadence.manage', 'portal.manage', 'kb.manage', 'purchase.read', 'purchase.manage', 'privacy.manage'],
  MANAGER: ['record.read.all', 'record.create', 'record.update.all', 'record.update.own', 'record.delete', 'owner.assign', 'data.export', 'product.manage', 'tag.manage', 'view.share', 'forecast.manage', 'campaign.manage', 'sla.manage', 'scoring.manage', 'assignment.manage', 'workflow.manage', 'approval.manage', 'quote.approve', 'validation.manage', 'territory.manage', 'macro.manage', 'emailtemplate.manage', 'printtemplate.manage', 'blueprint.manage', 'cadence.manage', 'portal.manage', 'kb.manage', 'purchase.read', 'purchase.manage'],
  SALES: ['record.create', 'record.update.own'],
  READONLY: ['record.read.all', 'purchase.read'],
};

/**
 * 是否拥有权限。
 * Whether the context has a permission.
 */
/** 只属于系统管理员、不能授予自定义角色的权限（否则持有者可提升自己为管理员）/ admin-only permissions never granted to custom roles (holders could promote themselves) */
export const ADMIN_ONLY: readonly Permission[] = ['user.manage', 'integration.manage', 'privacy.manage'];
/** 可授予自定义角色的权限（系统管理员拥有的全部，去掉只属于管理员的）/ permissions grantable to custom roles */
export const GRANTABLE: readonly Permission[] = ROLE_PERMISSIONS.ADMIN.filter((p) => !ADMIN_ONLY.includes(p));

/**
 * 有效权限：有自定义角色时用其权限（只保留可授予的），否则用系统角色的权限；系统管理员始终是全部权限。
 * Effective permissions: a custom role's (grantable ones only) when set, else the system role's; admins always get all.
 */
export function effectivePermissions(role: UserRole, custom?: readonly string[] | null): readonly Permission[] {
  if (role === 'ADMIN' || !custom) return ROLE_PERMISSIONS[role];
  return GRANTABLE.filter((p) => custom.includes(p));
}

export function can(ctx: AuthContext, permission: Permission): boolean {
  // 认证时已从数据库读取有效权限；没有时（系统内部构造的身份）按系统角色 / effective permissions are loaded at authentication; internal contexts fall back to the role
  return (ctx.permissions ?? ROLE_PERMISSIONS[ctx.role]).includes(permission);
}

/**
 * 要求权限，否则 403。
 * Require a permission or throw 403.
 */
export function requirePermission(ctx: AuthContext, permission: Permission): void {
  if (!can(ctx, permission)) throw new ApiError(403, 'FORBIDDEN', 'Permission denied', { permission: [permission] });
}

/** 负责人条件 / owner condition */
export type OwnerFilter = string | { in: string[] };

/** 列表转为负责人条件 / owners as a condition */
const ownerFilter = (owners: string[]): OwnerFilter => (owners.length === 1 ? owners[0]! : { in: owners });

/**
 * 当前用户的团队（自己及全部下属）；有查看全部权限时为 null。用于统计报表的强制范围。
 * The user's team (self and all reports); null with read-all. Used as the forced scope of aggregate reports.
 */
export function teamOwners(ctx: AuthContext): string[] | null {
  return can(ctx, 'record.read.all') ? null : (ctx.access?.owners ?? [ctx.userId]);
}

/** 访问条件（任一满足即可见）/ an access condition (any one makes a record visible) */
export type AccessCondition = { ownerId: OwnerFilter } | { id: { in: string[] } };

/**
 * 访问条件（不含组织）：负责人是自己、下属或按共享规则共享给自己的人；指定对象时另含单独共享给自己的记录（#82）。
 * 有查看全部权限时为 null（不受限）。
 * Access conditions (organization excluded): owned by the user, a report or an owner shared by a sharing rule; with an
 * entity, records shared one by one (#82) too. null with read-all (unrestricted).
 */
export function accessConditions(ctx: AuthContext, entity?: SharedEntity): AccessCondition[] | null {
  const team = teamOwners(ctx);
  if (!team) return null;
  const shared = entity ? ctx.access?.shared[entity] : undefined;
  const owners = shared ? [...new Set([...team, ...shared.read, ...shared.write])] : team;
  const conditions: AccessCondition[] = [{ ownerId: ownerFilter(owners) }];
  const records = entity ? ctx.access?.records?.[entity] : undefined;
  const ids = records ? [...new Set([...records.read, ...records.write])] : [];
  if (ids.length) conditions.push({ id: { in: ids } });
  return conditions;
}

/**
 * 可见范围条件：组织隔离 +（无全量查看权限时）只看自己及下属负责的记录；指定对象（线索、客户、商机）时
 * 另含共享给自己的记录（共享规则与单条共享）。没有单条共享时只有负责人条件；有时用 AND 包住 OR，
 * 调用方在同一对象中另写的 OR 不会覆盖它。
 * Visibility filter: organization scope plus, without read-all, records owned by the user or their reports; with an
 * entity (lead, account, deal) records shared with the user (sharing rules and manual shares) too. Without manual
 * shares only the owner condition is set; with them an OR is wrapped in AND so a caller's own OR does not replace it.
 */
export function visible(ctx: AuthContext, entity?: SharedEntity): { organizationId: string; ownerId?: OwnerFilter; AND?: { OR: AccessCondition[] }[] } {
  const conditions = accessConditions(ctx, entity);
  if (!conditions) return { organizationId: ctx.organizationId };
  if (conditions.length === 1) return { organizationId: ctx.organizationId, ...(conditions[0] as { ownerId: OwnerFilter }) };
  return { organizationId: ctx.organizationId, AND: [{ OR: conditions }] };
}

/**
 * 确认可以编辑某条可见记录：需全量编辑权限；或有编辑自己记录的权限，且负责人是自己或下属，或（指定对象时）
 * 记录以读写方式共享给自己（共享规则按负责人；单条共享按记录 ID，#82）。
 * Ensure a visible record may be edited: update-all; or update-own with the owner being the user or one of their
 * reports, or (with an entity) the record shared with the user read/write (sharing rules by owner, manual shares by
 * record id, #82).
 */
export function assertCanUpdate(ctx: AuthContext, record: { ownerId: string | null; id?: string }, entity?: SharedEntity): void {
  if (can(ctx, 'record.update.all')) return;
  if (can(ctx, 'record.update.own')) {
    if (record.ownerId && (ctx.access?.owners ?? [ctx.userId]).includes(record.ownerId)) return;
    if (record.ownerId && entity && ctx.access?.shared[entity]?.write.includes(record.ownerId)) return;
    if (record.id && entity && ctx.access?.records?.[entity]?.write.includes(record.id)) return;
  }
  throw new ApiError(403, 'FORBIDDEN', 'Permission denied', { permission: ['record.update'] });
}

/**
 * 确认可以删除（删除权限 + 记录可见）。
 * Ensure the user may delete.
 */
export function assertCanDelete(ctx: AuthContext): void {
  requirePermission(ctx, 'record.delete');
}

/**
 * 负责人指派限制：无 owner.assign 时，新建只能设为自己；编辑时不能改变负责人（下属或共享给自己的记录也不能改为自己负责）。
 * Owner assignment: without owner.assign, new records can only be owned by the user, and edits cannot change the owner
 * (records of reports or records shared with the user cannot be taken over either).
 * @param requested 请求的负责人（undefined 表示未修改）/ requested owner (undefined = unchanged)
 * @param current 编辑时记录当前的负责人（新建时省略）/ the record's current owner on edits (omitted on create)
 */
export function assertOwnerAssignable(ctx: AuthContext, requested: string | null | undefined, current?: string | null): void {
  if (requested === undefined || can(ctx, 'owner.assign')) return;
  if (current !== undefined ? requested !== current : requested !== ctx.userId) throw new ApiError(403, 'FORBIDDEN', 'Cannot assign records to others', { ownerId: ['owner.assign required'] });
}

/** 不可见时统一 404（不泄露是否存在）/ invisible records are 404 (no existence leak) */
export { notFound };
