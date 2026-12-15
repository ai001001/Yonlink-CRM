/**
 * 记录访问范围（对标 Zoho 的角色层级与共享规则）：
 * - 汇报关系：用户可查看、编辑自己及全部下属（直接与间接）负责的记录，适用于所有按负责人控制可见的对象。
 * - 共享规则：把某用户（含下属）或某系统角色负责的线索、客户或商机共享给某用户或某系统角色，只读或读写；
 *   联系人随客户。共享只放宽单条记录的访问，不改变统计报表（报表、预测、回款按汇报关系）。
 * - 单条共享（#82）：某条线索、客户或商机单独共享给某用户，只读或读写；只放宽这一条记录，同样不改变统计报表。
 * - 商机销售团队（#102）：团队成员可只读查看该商机，同样不改变统计报表。
 * - 有“查看全部记录”的角色不受影响；系统管理员不计算。每个请求认证时从数据库读取，修改后立即生效。
 * Record access (cf. Zoho role hierarchy and sharing rules): users see and edit records owned by themselves and all
 * their direct and indirect reports, for every owner-scoped entity. Sharing rules share leads, accounts or deals owned
 * by a user (and their reports) or a system role with a user or a system role, read-only or read/write; contacts follow
 * accounts. Manual shares (#82) give one user read or read/write access to a single lead, account or deal.
 * Deal team members (#102) may view that deal read-only. Sharing widens record access only, not aggregate reports
 * (which follow reporting lines). Roles with read-all are unaffected; nothing is computed for admins. Loaded with the
 * identity on every request.
 */
import type { UserRole } from '@/generated/prisma/enums';
import { prisma } from './db';

/** 可共享的对象 / shareable entities */
export type SharedEntity = 'LEAD' | 'ACCOUNT' | 'DEAL';
/** 可共享的对象列表 / the shareable entities */
export const SHARED_ENTITIES: readonly SharedEntity[] = ['LEAD', 'ACCOUNT', 'DEAL'];

/** 访问范围 / access scope */
export interface RecordAccess {
  /** 自己及全部下属 / the user and all their reports */
  owners: string[];
  /** 共享给当前用户的负责人（按对象，只读与读写）/ owners shared with the user, per entity (read and read/write) */
  shared: Partial<Record<SharedEntity, { read: string[]; write: string[] }>>;
  /** 单独共享给当前用户的记录 ID（按对象，只读与读写）/ record ids shared with the user one by one (read and read/write) */
  records?: Partial<Record<SharedEntity, { read: string[]; write: string[] }>>;
}

/** 汇报关系的最大深度（防御异常数据）/ max depth of reporting lines (defensive) */
const MAX_DEPTH = 100;

/**
 * 读取某个用户的访问范围；系统管理员返回 undefined（不受限）。
 * Load a user's access scope; undefined for administrators (unrestricted).
 */
export async function loadRecordAccess(organizationId: string, userId: string, role: UserRole): Promise<RecordAccess | undefined> {
  if (role === 'ADMIN') return undefined;
  const [down, shares, records, teams] = await Promise.all([
    prisma.$queryRaw<{ id: string }[]>`
      WITH RECURSIVE down(id, depth) AS (
        SELECT ${userId}::uuid, 0
        UNION
        SELECT u.id, d.depth + 1 FROM users u JOIN down d ON u.reports_to_id = d.id
        WHERE u.organization_id = ${organizationId}::uuid AND d.depth < ${MAX_DEPTH}
      )
      SELECT DISTINCT id::text AS id FROM down`,
    prisma.$queryRaw<{ entity: SharedEntity; access: 'READ' | 'READ_WRITE'; owner: string }[]>`
      WITH RECURSIVE r AS (
        SELECT id, entity, access, source_user_id, source_role FROM sharing_rules
        WHERE organization_id = ${organizationId}::uuid AND is_active AND (target_user_id = ${userId}::uuid OR target_role = ${role}::user_role)
      ), tree(rule_id, uid, depth) AS (
        SELECT r.id, r.source_user_id, 0 FROM r WHERE r.source_user_id IS NOT NULL
        UNION
        SELECT t.rule_id, u.id, t.depth + 1 FROM users u JOIN tree t ON u.reports_to_id = t.uid
        WHERE u.organization_id = ${organizationId}::uuid AND t.depth < ${MAX_DEPTH}
      )
      SELECT r.entity::text AS entity, r.access::text AS access, t.uid::text AS owner FROM r JOIN tree t ON t.rule_id = r.id
      UNION
      SELECT r.entity::text, r.access::text, u.id::text FROM r JOIN users u ON u.organization_id = ${organizationId}::uuid AND u.role = r.source_role`,
    prisma.recordShare.findMany({ where: { organizationId, userId }, select: { entity: true, recordId: true, access: true } }),
    // 所在的商机团队（#102，只读）/ deal teams the user is on (#102, read-only)
    prisma.dealTeamMember.findMany({ where: { organizationId, userId }, select: { dealId: true } }),
  ]);
  const shared: RecordAccess['shared'] = {};
  for (const s of shares) {
    const e = (shared[s.entity] ??= { read: [], write: [] });
    const list = s.access === 'READ_WRITE' ? e.write : e.read;
    if (!list.includes(s.owner)) list.push(s.owner);
  }
  const byRecord: NonNullable<RecordAccess['records']> = {};
  for (const r of records) {
    const e = (byRecord[r.entity as SharedEntity] ??= { read: [], write: [] });
    (r.access === 'READ_WRITE' ? e.write : e.read).push(r.recordId);
  }
  if (teams.length) {
    const e = (byRecord.DEAL ??= { read: [], write: [] });
    for (const m of teams) if (!e.read.includes(m.dealId) && !e.write.includes(m.dealId)) e.read.push(m.dealId);
  }
  return { owners: down.map((d) => d.id), shared, records: byRecord };
}
