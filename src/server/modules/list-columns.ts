/**
 * 列表列设置（#97，对标 Zoho 的 Customize List View）：线索、客户、商机列表按人保存各列的顺序与是否显示。
 * - 每人每个列表一行；只保存列的标识（由界面定义），服务端只校验格式与数量；恢复默认即删除该行。
 * - 只影响显示：对当前用户隐藏的字段仍由字段权限决定，数据范围不变。属于个人设置，不写审计。
 * List column preferences (#97, cf. Zoho Customize List View): per-user column order and visibility for the lead,
 * account and deal lists. One row per user and list; only column keys (defined by the UI) are stored and the server
 * checks their format and count; resetting deletes the row. Display only: field security and data scope are
 * unchanged. A personal setting, not audited.
 */
import { z } from 'zod';
import type { Prisma } from '@/generated/prisma/client';
import type { AuthContext } from '../auth';
import { prisma } from '../db';

/** 支持列设置的列表 / lists with column settings */
export const LIST_COLUMN_LISTS = ['leads', 'accounts', 'deals'] as const;
const list = z.enum(LIST_COLUMN_LISTS);

/** 列表查询 / list query */
export const listColumnsQuerySchema = z.strictObject({ list });
/** 保存：按顺序的列与是否显示 / save: columns in order with visibility */
export const listColumnsSaveSchema = z.strictObject({
  list,
  columns: z
    .array(z.strictObject({ key: z.string().regex(/^[A-Za-z][A-Za-z0-9_.]{0,59}$/), visible: z.boolean() }))
    .min(1)
    .max(30)
    .refine((v) => new Set(v.map((c) => c.key)).size === v.length, { message: 'duplicate' }),
});

const where = (ctx: AuthContext, l: string) => ({ organizationId_userId_list: { organizationId: ctx.organizationId, userId: ctx.userId, list: l } });

/**
 * 读取列设置；没有设置时 columns 为 null（使用默认）。
 * Read the preferences; columns is null without any (defaults apply).
 */
export async function getListColumns(ctx: AuthContext, query: z.infer<typeof listColumnsQuerySchema>) {
  const row = await prisma.listColumnPref.findUnique({ where: where(ctx, query.list), select: { columns: true } });
  return { list: query.list, columns: (row?.columns as { key: string; visible: boolean }[] | undefined) ?? null };
}

/**
 * 保存列设置。
 * Save the preferences.
 */
export async function saveListColumns(ctx: AuthContext, input: z.infer<typeof listColumnsSaveSchema>) {
  const columns = input.columns as unknown as Prisma.InputJsonValue;
  await prisma.listColumnPref.upsert({ where: where(ctx, input.list), create: { organizationId: ctx.organizationId, userId: ctx.userId, list: input.list, columns }, update: { columns } });
  return getListColumns(ctx, { list: input.list });
}

/**
 * 恢复默认（删除设置）。
 * Reset to the defaults (delete the preferences).
 */
export async function resetListColumns(ctx: AuthContext, query: z.infer<typeof listColumnsQuerySchema>): Promise<void> {
  await prisma.listColumnPref.deleteMany({ where: { organizationId: ctx.organizationId, userId: ctx.userId, list: query.list } });
}
