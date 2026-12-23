/**
 * 为指定组织中仍在使用初始密码的员工打开“首次登录强制改密码”：启用、非演示、从未自行修改过密码（审计中没有
 * user.change_password）的账号置为须改密码，并以指定管理员的身份写审计。用于本功能上线前已建好的账号；可重复执行。
 * Turn on the forced password change for employees of an organization still on their initial password: active,
 * non-demo accounts that never changed their password themselves (no user.change_password in the audit) are flagged,
 * audited as the given admin. For accounts created before this feature; re-runnable.
 *
 * 用法 / usage: ORG_NAME=永联集团 ACTOR_EMAIL=Zhengshi@ixai.online npx tsx scripts/org-require-password-change.ts
 */
import { audit } from '../src/server/audit';
import { prisma } from '../src/server/db';

const orgName = process.env.ORG_NAME;
const actorEmail = process.env.ACTOR_EMAIL?.toLowerCase();
if (!orgName || !actorEmail) throw new Error('需要 ORG_NAME 与 ACTOR_EMAIL / ORG_NAME and ACTOR_EMAIL are required');
const org = await prisma.organization.findFirst({ where: { name: orgName } });
if (!org) throw new Error(`组织不存在 / organization not found: ${orgName}`);
const actor = await prisma.user.findFirst({ where: { organizationId: org.id, email: actorEmail, role: 'ADMIN', isActive: true } });
if (!actor) throw new Error('执行人须为本组织启用中的管理员 / the actor must be an active admin of the organization');

const users = await prisma.user.findMany({ where: { organizationId: org.id, isActive: true, isDemo: false, mustChangePassword: false }, select: { id: true, name: true } });
const changed = new Set(
  (await prisma.auditLog.findMany({ where: { organizationId: org.id, action: 'user.change_password', entityId: { in: users.map((u) => u.id) } }, select: { entityId: true } })).map((l) => l.entityId),
);
let flagged = 0;
for (const u of users) {
  if (changed.has(u.id)) {
    console.log(`已自行改过密码，跳过 / already changed, skipped: ${u.name}`);
    continue;
  }
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: u.id }, data: { mustChangePassword: true } });
    await audit(tx, { organizationId: org.id, actorId: actor.id, action: 'user.update', entityType: 'user', entityId: u.id, changes: { fields: { mustChangePassword: [false, true] } } });
  });
  flagged += 1;
}
console.log(`组织 / organization: ${orgName}；须改密码 / flagged: ${flagged}`);
await prisma.$disconnect();
