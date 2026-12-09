/**
 * 备注应用服务（线索、客户、商机）。
 * - 查看：所属记录对当前用户可见即可查看其备注。
 * - 新增：需能编辑所属记录（只读用户不能新增）。
 * - 修改：仅作者本人。删除：作者本人或拥有删除权限的角色。
 * - 所有写操作与审计同事务；审计中备注正文脱敏。
 * - @提及（#89）：可提到能看到所属记录的同事，被提到的人收到通知；新增备注时通知关注者。
 * Notes service (leads, accounts, deals): visible parent → readable; adding requires edit rights on the parent;
 * only the author edits; the author or roles with delete permission delete; audited with redacted content. Mentions
 * (#89) notify colleagues who can see the record; new notes notify followers.
 */
import { z } from 'zod';
import type { Prisma } from '@/generated/prisma/client';
import { audit, by, snapshot } from '../audit';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import type { SharedEntity } from '../record-access';
import { ApiError, notFound } from '../errors';
import { assertCanUpdate, can, visible } from '../permissions';
import { assertMentions, mentionsSchema, notifyFollowers, notifyMentions } from './follows';
import { readableAccounts, readableDeals, territoryReadScope } from './territory-rules';

/** 备注正文 / Note content */
const content = z.string().trim().min(1).max(5000);
const parentIds = { leadId: z.uuid().optional(), accountId: z.uuid().optional(), dealId: z.uuid().optional() };

/** 恰好指定一个所属记录 / exactly one parent must be given */
const oneParent = (v: { leadId?: string; accountId?: string; dealId?: string }) => [v.leadId, v.accountId, v.dealId].filter(Boolean).length === 1;

/** 列表查询 / List query */
export const noteListSchema = z.object(parentIds).refine(oneParent, { message: 'Exactly one of leadId, accountId, dealId is required', path: ['parent'] });
/** 新建备注 / Create note */
export const noteCreateSchema = z.strictObject({ content, mentions: mentionsSchema.optional(), ...parentIds }).refine(oneParent, { message: 'Exactly one of leadId, accountId, dealId is required', path: ['parent'] });
/** 修改备注 / Update note */
export const noteUpdateSchema = z.strictObject({ content, mentions: mentionsSchema.optional() });

const include = { author: { select: { id: true, name: true } } } satisfies Prisma.NoteInclude;

/** 备注所属记录 / the note's record */
const parentOf = (n: Parent): { entity: SharedEntity; id: string } => (n.leadId ? { entity: 'LEAD', id: n.leadId } : n.accountId ? { entity: 'ACCOUNT', id: n.accountId } : { entity: 'DEAL', id: n.dealId! });

type Parent = { leadId?: string | null; accountId?: string | null; dealId?: string | null };

/**
 * 读取对当前用户可见的所属记录（返回负责人，用于编辑权限判断），不可见时 404。
 * Load the parent record if visible (returns its owner for edit checks); 404 otherwise.
 */
async function requireParent(ctx: AuthContext, p: Parent): Promise<{ ownerId: string | null; name: string; entity: SharedEntity }> {
  const select = { ownerId: true, name: true };
  // 客户、商机按区域只读范围放宽读取（写入另由 assertCanUpdate 判断）/ accounts and deals widen by territory (writes still checked)
  const row = p.leadId
    ? await prisma.lead.findFirst({ where: { id: p.leadId, ...visible(ctx, 'LEAD') }, select })
    : p.accountId
      ? await prisma.account.findFirst({ where: { AND: [{ id: p.accountId }, readableAccounts(ctx, await territoryReadScope(ctx))] }, select })
      : p.dealId
        ? await prisma.deal.findFirst({ where: { AND: [{ id: p.dealId }, readableDeals(ctx, await territoryReadScope(ctx))] }, select })
        : null;
  if (!row) throw notFound();
  return { ...row, entity: p.leadId ? 'LEAD' : p.accountId ? 'ACCOUNT' : 'DEAL' };
}

/**
 * 读取备注（其所属记录必须可见），不可见或不存在时 404。
 * Load a note whose parent is visible; 404 otherwise.
 */
async function requireNote(ctx: AuthContext, id: string) {
  const note = await prisma.note.findFirst({
    where: { id, organizationId: ctx.organizationId, OR: [{ lead: visible(ctx, 'LEAD') }, { account: visible(ctx, 'ACCOUNT') }, { deal: visible(ctx, 'DEAL') }] },
    include,
  });
  if (!note) throw notFound();
  return note;
}

/**
 * 某条记录的备注（最新在前，最多 200 条）。
 * Notes of a record, newest first (up to 200).
 */
export async function listNotes(ctx: AuthContext, query: z.infer<typeof noteListSchema>) {
  await requireParent(ctx, query);
  const items = await prisma.note.findMany({
    where: { organizationId: ctx.organizationId, leadId: query.leadId, accountId: query.accountId, dealId: query.dealId },
    include,
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    take: 200,
  });
  return { items };
}

/**
 * 新增备注：需能编辑所属记录。
 * Add a note; requires edit rights on the parent.
 */
export async function createNote(ctx: AuthContext, input: z.infer<typeof noteCreateSchema>) {
  const parent = await requireParent(ctx, input);
  assertCanUpdate(ctx, parent, parent.entity);
  const { id: recordId } = parentOf(input);
  const mentioned = await assertMentions(ctx.organizationId, parent.entity, recordId, input.mentions ?? []);
  return prisma.$transaction(async (tx) => {
    const note = await tx.note.create({
      data: {
        organizationId: ctx.organizationId,
        authorId: ctx.userId,
        content: input.content,
        mentionedIds: mentioned,
        leadId: input.leadId ?? null,
        accountId: input.accountId ?? null,
        dealId: input.dealId ?? null,
      },
      include,
    });
    await audit(tx, { ...by(ctx), action: 'note.create', entityType: 'note', entityId: note.id, changes: { after: snapshot('note', note), ...(mentioned.length ? { mentions: mentioned } : {}) } });
    await notifyMentions(tx, ctx, parent.entity, recordId, parent.name, mentioned);
    // 被提到的人已收到提及通知，不再重复收到关注通知 / mentioned users already got a mention notice
    await notifyFollowers(tx, ctx, parent.entity, recordId, parent.name, mentioned);
    return note;
  });
}

/**
 * 修改备注：仅作者本人。
 * Edit a note; author only.
 */
export async function updateNote(ctx: AuthContext, id: string, input: z.infer<typeof noteUpdateSchema>) {
  const current = await requireNote(ctx, id);
  if (current.authorId !== ctx.userId) throw new ApiError(403, 'FORBIDDEN', 'Only the author can edit a note', { note: ['author_only'] });
  const parent = parentOf(current);
  // 未提交 mentions 时保持原样 / mentions unchanged when not sent
  const mentioned = input.mentions ? await assertMentions(ctx.organizationId, parent.entity, parent.id, input.mentions) : current.mentionedIds;
  const added = mentioned.filter((m) => !current.mentionedIds.includes(m));
  const mentionsChanged = added.length > 0 || mentioned.length !== current.mentionedIds.length;
  return prisma.$transaction(async (tx) => {
    // 只有内容真正改变时才记录编辑时间 / editedAt only changes when the content actually changes
    const changed = input.content !== current.content;
    const note = await tx.note.update({ where: { id }, data: { ...(changed ? { content: input.content, editedAt: new Date() } : {}), ...(mentionsChanged ? { mentionedIds: mentioned } : {}) }, include });
    if (changed || mentionsChanged) {
      await audit(tx, { ...by(ctx), action: 'note.update', entityType: 'note', entityId: id, changes: { fields: { ...(changed ? { content: ['[redacted]', '[redacted]'] } : {}), ...(mentionsChanged ? { mentions: [current.mentionedIds, mentioned] } : {}) } } });
    }
    if (added.length) {
      const name = (await requireParent(ctx, current)).name;
      await notifyMentions(tx, ctx, parent.entity, parent.id, name, added);
    }
    return note;
  });
}

/**
 * 删除备注：作者本人或拥有删除权限的角色。
 * Delete a note; the author or roles with delete permission.
 */
export async function deleteNote(ctx: AuthContext, id: string): Promise<void> {
  const note = await requireNote(ctx, id);
  if (note.authorId !== ctx.userId && !can(ctx, 'record.delete')) throw new ApiError(403, 'FORBIDDEN', 'Permission denied', { note: ['author_or_delete'] });
  await prisma.$transaction(async (tx) => {
    await tx.note.delete({ where: { id } });
    await audit(tx, { ...by(ctx), action: 'note.delete', entityType: 'note', entityId: id, changes: { before: snapshot('note', note) } });
  });
}
