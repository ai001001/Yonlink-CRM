/**
 * 生成公司注册邀请码：随机 20 位，只把 SHA-256 哈希写入数据库；邀请码只在终端显示这一次，请发给买家后不要另存。
 * Generate a company registration invite code: 20 random characters; only the SHA-256 hash is stored. The code is
 * shown in the terminal this once; hand it to the buyer and do not keep a copy.
 *
 * 用法 / usage: NOTE="某某公司 张先生" VALID_DAYS=30 npx tsx scripts/invite-code.ts
 */
import { randomBytes } from 'node:crypto';
import { hashToken } from '../src/server/auth';
import { prisma } from '../src/server/db';

const days = Number(process.env.VALID_DAYS ?? 30);
if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error('VALID_DAYS 须为 1–365 的整数 / VALID_DAYS must be an integer 1–365');
const note = process.env.NOTE?.trim().slice(0, 200) || null;
const code = randomBytes(15).toString('base64url');
const expiresAt = new Date(Date.now() + days * 86_400_000);
await prisma.inviteCode.create({ data: { codeHash: hashToken(code), note, expiresAt } });
console.log(`邀请码 / invite code: ${code}`);
console.log(`有效期至 / valid until: ${expiresAt.toISOString().slice(0, 10)}；备注 / note: ${note ?? '—'}；注册地址 / sign-up: /register`);
await prisma.$disconnect();
