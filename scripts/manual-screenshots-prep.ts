/**
 * 手册截图的准备（只用于本地截图库，库名必须以 _manual 结尾）：建立【演示】平台运营组织与平台账号、一个须改密码的
 * 【演示】新员工、一个【演示】邀请码，并把演示组织设为 5 天后到期（截取到期提醒）；--reset 恢复演示组织为不到期。
 * 账号密码为本地截图专用的固定值，只存在本地截图库中。
 * Prepares manual screenshots (local screenshot database only; its name must end with _manual): a 【演示】 platform
 * org and admin, a 【演示】 new employee who must change the password, a 【演示】 invite code, and the demo org set to
 * expire in five days (for the reminder); --reset clears the expiry. Passwords are fixed local-only values.
 *
 * 用法 / usage: DATABASE_URL=<..._manual> npx tsx scripts/manual-screenshots-prep.ts [--reset]
 */
import { hashPassword, hashToken } from '../src/server/auth';
import { prisma } from '../src/server/db';
import { DEMO_ORG_NAME } from '../prisma/demo-data';

if (!/\/[\w-]*_manual(\?|$)/.test(process.env.DATABASE_URL ?? '')) throw new Error('只用于本地截图库（*_manual）/ local screenshot database (*_manual) only');
export const SHOT_PASSWORD = 'Manual-Shot-0001';
const demo = await prisma.organization.findFirstOrThrow({ where: { name: DEMO_ORG_NAME } });
if (process.argv.includes('--reset')) {
  await prisma.organization.update({ where: { id: demo.id }, data: { expiresAt: null } });
} else {
  const hash = await hashPassword(SHOT_PASSWORD);
  const platform = (await prisma.organization.findFirst({ where: { isPlatform: true } })) ?? (await prisma.organization.create({ data: { name: '【演示】平台运营', isPlatform: true } }));
  await prisma.user.upsert({ where: { email: 'platform@demo.yonlink.test' }, update: { passwordHash: hash, mustChangePassword: false }, create: { organizationId: platform.id, name: '【演示】平台管理员', email: 'platform@demo.yonlink.test', role: 'ADMIN', passwordHash: hash } });
  await prisma.user.upsert({ where: { email: 'newbie@demo.yonlink.test' }, update: { passwordHash: hash, mustChangePassword: true, isActive: true }, create: { organizationId: demo.id, name: '【演示】新员工', email: 'newbie@demo.yonlink.test', role: 'SALES', passwordHash: hash, mustChangePassword: true } });
  if (!(await prisma.inviteCode.findFirst({ where: { note: '【演示】某某公司 张先生' } }))) await prisma.inviteCode.create({ data: { codeHash: hashToken('manual-shot-invite'), note: '【演示】某某公司 张先生', expiresAt: new Date(Date.now() + 30 * 86_400_000) } });
  await prisma.organization.update({ where: { id: demo.id }, data: { expiresAt: new Date(Date.now() + 5 * 86_400_000) } });
}
console.log('截图准备完成 / prepared');
await prisma.$disconnect();
