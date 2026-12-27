/**
 * GET /api/auth/me — 当前用户、组织、角色与权限（前端据此显示/隐藏操作，服务端仍逐请求校验）。
 * 字段权限（隐藏、只读的字段）一并返回。
 * Current user, organization, role (and custom role) and effective permissions (the UI uses them; the server still checks every request).
 * Field-level rules (hidden and read-only fields) and the editable scope (reporting lines and sharing) are included.
 */
import { prisma } from '@/server/db';
import { authedRoute, preflight } from '@/server/http';
import { effectivePermissions } from '@/server/permissions';

export const GET = authedRoute(async (_req, ctx) => {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: ctx.userId },
    select: { id: true, name: true, email: true, role: true, isDemo: true, organization: { select: { id: true, name: true } }, customRole: { select: { id: true, name: true, permissions: true } } },
  });
  const { customRole, ...rest } = user;
  // 自定义角色的权限优先（只保留可授予的）/ a custom role's permissions take precedence (grantable ones only)
  return Response.json({ ...rest, customRole: customRole ? { id: customRole.id, name: customRole.name } : null, permissions: effectivePermissions(user.role, customRole?.permissions),
    fieldAccess: ctx.fieldRules ?? {},
    // 组织要求两步验证而本人未启用：界面只显示设置页 / setup required: the UI shows only the setup
    mfaSetupRequired: !!ctx.mfaSetupRequired,
    // 须先修改管理员设置的密码：界面只显示改密码 / an admin-set password must be changed first: the UI shows only the change
    passwordChangeRequired: !!ctx.passwordChangeRequired,
    // 平台管理员：界面显示平台管理后台入口 / platform admin: the UI shows the platform console
    platformAdmin: !!ctx.platformAdmin,
    // 公司到期时间：管理员在到期前 7 天看到提醒 / the company's expiry: admins see a reminder in the last 7 days
    orgExpiresAt: ctx.orgExpiresAt ?? null,
    // 可编辑范围（界面显示用）：自己及下属，读写共享给自己的负责人，以及单独读写共享给自己的记录（#82）
    // editable scope (UI only): the team, read/write-shared owners and records shared read/write one by one (#82)
    access: ctx.access
      ? {
          owners: ctx.access.owners,
          writable: Object.fromEntries(Object.entries(ctx.access.shared).map(([e, s]) => [e, s.write])),
          writableRecords: Object.fromEntries(Object.entries(ctx.access.records ?? {}).map(([e, s]) => [e, s.write])),
        }
      : null,
  });
}, { allowMfaSetup: true, allowPasswordChange: true });
export const OPTIONS = preflight;
