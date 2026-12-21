/**
 * 性能检查数据生成（上线检查清单第 4 项）：在独立的性能测试库中生成接近实际规模的虚构数据，供 perf-measure.ts 测量。
 * - 只允许写入库名以 _perf 结尾的数据库，防止误写线上、开发或测试库。
 * - 一个组织：1 名管理员、1 名经理、8 名销售（经理为销售的上级）；客户、联系人、线索、商机、跟进按参数生成，
 *   负责人在销售之间轮流分配；名称带“【性能】”前缀，全部为虚构数据。
 * - 输出管理员与一名销售的会话令牌到文件（权限 600），供测量脚本使用；令牌只在性能库有效。
 * Performance data generator (launch checklist item 4): fills a dedicated performance database with fictional data at
 * a realistic scale for perf-measure.ts.
 * - Only databases whose name ends with _perf are accepted, so production, dev and test databases cannot be written.
 * - One organization: 1 admin, 1 manager, 8 reps (reporting to the manager); accounts, contacts, leads, deals and
 *   activities as configured, owners rotating among the reps; names start with "【性能】", all fictional.
 * - Session tokens for the admin and one rep are written to a file (mode 600) for the measuring script; they only work
 *   in the performance database.
 *
 * 用法 / usage: DATABASE_URL=<…/yonlink_perf_perf> PERF_TOKENS=<文件 / file> [PERF_LEADS=50000 PERF_ACCOUNTS=10000 PERF_DEALS=20000 PERF_ACTIVITIES=50000] npx tsx scripts/perf-seed.ts
 */
import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const url = process.env.DATABASE_URL ?? '';
if (!/\/[\w]*_perf(\?|$)/.test(url)) {
  console.error('只允许写入以 _perf 结尾的数据库 / only databases ending with _perf are allowed');
  process.exit(2);
}
const tokensFile = process.env.PERF_TOKENS;
if (!tokensFile) {
  console.error('需要 PERF_TOKENS（令牌输出文件）/ PERF_TOKENS (token output file) is required');
  process.exit(2);
}
const N = {
  leads: Number(process.env.PERF_LEADS ?? 50_000),
  accounts: Number(process.env.PERF_ACCOUNTS ?? 10_000),
  deals: Number(process.env.PERF_DEALS ?? 20_000),
  activities: Number(process.env.PERF_ACTIVITIES ?? 50_000),
};

const { prisma } = await import('../src/server/db');
const { hashToken } = await import('../src/server/auth');

const BATCH = 2000;
const INDUSTRIES = ['MANUFACTURING', 'IT', 'FINANCE', 'RETAIL', 'LOGISTICS'];
const SOURCES = ['WEBSITE', 'REFERRAL', 'EXHIBITION', 'COLD_CALL', 'ADVERTISEMENT'];
const STATUSES = ['NEW', 'CONTACTED', 'QUALIFIED', 'UNQUALIFIED'] as const;
const STAGES = ['QUALIFICATION', 'NEEDS_ANALYSIS', 'PROPOSAL', 'NEGOTIATION', 'CLOSED_WON', 'CLOSED_LOST'] as const;
const day = 86_400_000;

/** 分批写入 / insert in batches */
async function inBatches<T>(total: number, make: (i: number) => T, write: (rows: T[]) => Promise<unknown>) {
  for (let start = 0; start < total; start += BATCH) {
    const rows = Array.from({ length: Math.min(BATCH, total - start) }, (_, k) => make(start + k));
    await write(rows);
  }
}

const started = Date.now();
const org = await prisma.organization.create({ data: { name: '【性能】测试组织' } });
const mk = (role: 'ADMIN' | 'MANAGER' | 'SALES', i: number, reportsToId?: string) =>
  prisma.user.create({ data: { organizationId: org.id, role, email: `perf-${role.toLowerCase()}-${i}@perf.yonlink.test`, name: `【性能】${role}${i}`, passwordHash: 'x', reportsToId } });
const admin = await mk('ADMIN', 0);
const manager = await mk('MANAGER', 0);
const reps: { id: string }[] = [];
for (let i = 0; i < 8; i++) reps.push(await mk('SALES', i, manager.id));
const owner = (i: number) => reps[i % reps.length]!.id;

await inBatches(N.accounts, (i) => ({ organizationId: org.id, ownerId: owner(i), name: `【性能】客户 ${i}`, industry: INDUSTRIES[i % INDUSTRIES.length], phone: `010-${String(i).padStart(8, '0')}`, createdAt: new Date(Date.now() - (i % 700) * day) }), (rows) => prisma.account.createMany({ data: rows }));
const accountIds = (await prisma.account.findMany({ where: { organizationId: org.id }, select: { id: true, ownerId: true }, orderBy: { name: 'asc' } }));
await inBatches(N.accounts, (i) => ({ organizationId: org.id, accountId: accountIds[i]!.id, name: `【性能】联系人 ${i}`, email: `c${i}@perf.yonlink.test`, isPrimary: true }), (rows) => prisma.contact.createMany({ data: rows }));
await inBatches(N.leads, (i) => ({ organizationId: org.id, ownerId: owner(i), name: `【性能】线索 ${i}`, company: `【性能】公司 ${i % 5000}`, email: `l${i}@perf.yonlink.test`, source: SOURCES[i % SOURCES.length], status: STATUSES[i % STATUSES.length], createdAt: new Date(Date.now() - (i % 700) * day) }), (rows) => prisma.lead.createMany({ data: rows }));
await inBatches(N.deals, (i) => {
  const acc = accountIds[i % accountIds.length]!;
  return { organizationId: org.id, ownerId: acc.ownerId, accountId: acc.id, name: `【性能】商机 ${i}`, amount: String(1000 + (i % 97) * 1000), currency: 'CNY', stage: STAGES[i % STAGES.length], expectedCloseDate: new Date(Date.now() + ((i % 360) - 180) * day), createdAt: new Date(Date.now() - (i % 700) * day) };
}, (rows) => prisma.deal.createMany({ data: rows }));
const dealIds = (await prisma.deal.findMany({ where: { organizationId: org.id }, select: { id: true, ownerId: true }, take: 5000 }));
await inBatches(N.activities, (i) => {
  const d = dealIds[i % dealIds.length]!;
  return { organizationId: org.id, ownerId: d.ownerId, dealId: d.id, type: 'CALL' as const, subject: `【性能】跟进 ${i}`, dueAt: new Date(Date.now() + ((i % 60) - 30) * day), completed: i % 3 === 0, completedAt: i % 3 === 0 ? new Date() : null };
}, (rows) => prisma.activity.createMany({ data: rows }));

const token = async (userId: string) => {
  const t = randomBytes(32).toString('base64url');
  await prisma.session.create({ data: { userId, tokenHash: hashToken(t), expiresAt: new Date(Date.now() + 6 * 3600_000) } });
  return t;
};
writeFileSync(tokensFile, JSON.stringify({ admin: await token(admin.id), rep: await token(reps[0]!.id) }), { mode: 0o600 });
console.log(`性能数据已生成 / generated: 客户 ${N.accounts}、联系人 ${N.accounts}、线索 ${N.leads}、商机 ${N.deals}、跟进 ${N.activities}；用时 ${Math.round((Date.now() - started) / 1000)}s`);
await prisma.$disconnect();
