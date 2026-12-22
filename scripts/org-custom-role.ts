/**
 * 组织自定义角色：按规划文件（JSON）在指定组织建立自定义角色、设置其字段权限（可选）并分配给员工，以指定管理员的身份执行（与界面相同的校验与审计）。
 * 可重复执行：同名角色已存在时只更新权限与说明；已分配的员工跳过。
 * Organization custom role: creates a custom role in an organization from a plan file (JSON), sets its field rules
 * (optional) and assigns it to employees, acting as the given admin (same validation and auditing as the UI). Re-runnable: an existing role with
 * the same name only gets its permissions and description updated; already-assigned employees are skipped.
 *
 * 用法 / usage: ROLE_PLAN=deploy/org/永联集团-财务角色.json npx tsx scripts/org-custom-role.ts
 */
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { contextForUser } from '../src/server/auth';
import { prisma } from '../src/server/db';
import { fieldPermissionUpdateSchema, updateFieldPermissions } from '../src/server/modules/field-permissions';
import { createRole, roleCreateSchema, updateRole } from '../src/server/modules/roles';
import { updateUser } from '../src/server/modules/users';

const planSchema = z.strictObject({
  organization: z.string().trim().min(1),
  /** 执行操作的管理员邮箱（写入审计）/ the acting admin's email (recorded in the audit log) */
  actor: z.email().transform((v) => v.toLowerCase()),
  role: roleCreateSchema,
  /** 字段权限：对象 → 字段 → 访问级别（整体替换该角色在该对象上的设置）/ field rules: entity → field → access (replaces the role's settings on that entity) */
  fieldRules: z.partialRecord(z.enum(['LEAD', 'ACCOUNT', 'CONTACT', 'DEAL']), z.record(z.string(), z.enum(['EDIT', 'HIDDEN', 'READ_ONLY']))).optional(),
  /** 分配该角色的员工邮箱 / employees to assign */
  assign: z.array(z.email().transform((v) => v.toLowerCase())),
});

const planPath = process.env.ROLE_PLAN;
if (!planPath) throw new Error('需要 ROLE_PLAN / ROLE_PLAN is required');
const plan = planSchema.parse(JSON.parse(readFileSync(planPath, 'utf8')));
const org = await prisma.organization.findFirst({ where: { name: plan.organization } });
if (!org) throw new Error(`组织不存在 / organization not found: ${plan.organization}`);
const actor = await prisma.user.findFirst({ where: { organizationId: org.id, email: plan.actor, role: 'ADMIN', isActive: true } });
if (!actor) throw new Error('执行人须为本组织启用中的管理员 / the actor must be an active admin of the organization');
const ctx = await contextForUser(org.id, actor.id);
if (!ctx) throw new Error('管理员不可用 / admin unavailable');

const found = await prisma.customRole.findFirst({ where: { organizationId: org.id, name: plan.role.name } });
const role = found
  ? await updateRole(ctx, found.id, { description: plan.role.description, permissions: plan.role.permissions })
  : await createRole(ctx, plan.role);
console.log(`${found ? '已更新角色 / role updated' : '已建立角色 / role created'}: ${plan.role.name}`);

for (const [entity, rules] of Object.entries(plan.fieldRules ?? {})) {
  await updateFieldPermissions(ctx, fieldPermissionUpdateSchema.parse({ entity, customRoleId: role.id, rules }));
  console.log(`已设置字段权限 / field rules set: ${entity} ${JSON.stringify(rules)}`);
}

for (const email of plan.assign) {
  const user = await prisma.user.findFirst({ where: { organizationId: org.id, email } });
  if (!user) throw new Error(`员工不存在 / employee not found: ${email}`);
  if (user.customRoleId === role.id && user.role === plan.role.baseRole) {
    console.log(`已分配，跳过 / already assigned: ${email}`);
    continue;
  }
  await updateUser(ctx, user.id, { role: plan.role.baseRole, customRoleId: role.id });
  console.log(`已分配 / assigned: ${email}`);
}
await prisma.$disconnect();
