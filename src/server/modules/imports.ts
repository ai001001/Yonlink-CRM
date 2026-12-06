/**
 * 导入记录与撤销（对标 Zoho 的 Import History / Undo Import）：
 * - 列表：本人的导入记录；能管理用户的角色看到全组织的。显示对象、文件名、各项数量与是否已撤销。
 * - 撤销：导入人或能管理用户的角色，在导入后 7 天内撤销一次；把该批新建、且仍存在的线索、客户、商机放入回收站（可恢复）
 *   后删除；联系人没有回收站，直接删除（#80）。已有商机或工单的客户、有销售订单的商机、已被工单、商机联系人角色、邮件、
 *   门户用户或线索转换引用的联系人计为跳过；“更新”的已有记录不回退。并发撤销按批次行锁串行。写审计。
 * Import history and undo (cf. Zoho): the list shows one's own batches (user managers see the organization's) with
 * entity, file name, counts and undo state. Undo (the importer or a user manager, once, within 7 days) moves the
 * batch's created leads, accounts and deals that still exist into the recycle bin (restorable) and deletes them;
 * contacts have no recycle bin and are deleted (#80). Accounts with deals or tickets, deals with sales orders and
 * contacts used by tickets, deal contact roles, emails, portal users or lead conversions are skipped, and updated
 * records are not reverted. Concurrent undos are serialised by a row lock; audited.
 */
import { audit, by, snapshot } from '../audit';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import { can, requirePermission } from '../permissions';
import { detachSharedActivities } from './activities';
import { recycle } from './recycle-bin';

/** 可撤销的期限 / undo window */
export const UNDO_DAYS = 7;

/**
 * 导入记录（最新在前，最多 100 条）。
 * Import batches, newest first (up to 100).
 */
export async function listImports(ctx: AuthContext) {
  requirePermission(ctx, 'record.create');
  const all = can(ctx, 'user.manage');
  const items = await prisma.importBatch.findMany({
    where: { organizationId: ctx.organizationId, ...(all ? {} : { userId: ctx.userId }) },
    select: { id: true, entity: true, fileName: true, duplicatePolicy: true, total: true, created: true, updated: true, skipped: true, failed: true, undoneAt: true, undoneCount: true, createdAt: true, user: { select: { id: true, name: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    take: 100,
  });
  const limit = Date.now() - UNDO_DAYS * 86_400_000;
  return { items: items.map((b) => ({ ...b, canUndo: !b.undoneAt && b.created > 0 && b.createdAt.getTime() > limit })), undoDays: UNDO_DAYS };
}

/**
 * 撤销导入：新建的记录放入回收站后删除（联系人直接删除）。
 * Undo an import: created records go to the recycle bin and are deleted (contacts are deleted directly).
 * @returns 删除数与跳过数（已不存在或仍被使用）/ removed and skipped counts (gone, or still in use)
 */
export async function undoImport(ctx: AuthContext, id: string) {
  requirePermission(ctx, 'record.create');
  return prisma.$transaction(
    async (tx) => {
      const [locked] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM import_batches WHERE id = ${id}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
      if (!locked) throw notFound();
      const batch = await tx.importBatch.findUniqueOrThrow({ where: { id }, include: { records: { where: { action: 'CREATED' }, select: { recordId: true } } } });
      if (batch.userId !== ctx.userId && !can(ctx, 'user.manage')) throw notFound();
      if (batch.undoneAt) throw new ApiError(409, 'CONFLICT', 'Already undone', { batch: ['already_undone'] });
      if (batch.createdAt.getTime() <= Date.now() - UNDO_DAYS * 86_400_000) throw new ApiError(409, 'CONFLICT', 'Undo window passed', { batch: ['expired'] });
      const org = ctx.organizationId;
      let removed = 0;
      const skipped: Record<string, number> = {};
      const skip = (reason: string) => (skipped[reason] = (skipped[reason] ?? 0) + 1);
      for (const { recordId } of batch.records) {
        if (batch.entity === 'leads') {
          const lead = await tx.lead.findFirst({ where: { id: recordId, organizationId: org } });
          if (!lead) {
            skip('gone');
            continue;
          }
          await recycle(tx, ctx, 'lead', lead.id, lead.company ? `${lead.name}（${lead.company}）` : lead.name);
          await detachSharedActivities(tx, org, 'leadId', lead.id);
          await tx.lead.delete({ where: { id: lead.id } });
          await audit(tx, { ...by(ctx), action: 'lead.delete', entityType: 'lead', entityId: lead.id, changes: { before: snapshot('lead', lead), recycled: true, via: 'import.undo', batchId: id } });
        } else if (batch.entity === 'deals') {
          const deal = await tx.deal.findFirst({ where: { id: recordId, organizationId: org }, include: { _count: { select: { salesOrders: true } } } });
          if (!deal) {
            skip('gone');
            continue;
          }
          if (deal._count.salesOrders) {
            skip('in_use');
            continue;
          }
          await recycle(tx, ctx, 'deal', deal.id, deal.name);
          await detachSharedActivities(tx, org, 'dealId', deal.id);
          await tx.deal.delete({ where: { id: deal.id } });
          await audit(tx, { ...by(ctx), action: 'deal.delete', entityType: 'deal', entityId: deal.id, changes: { before: snapshot('deal', deal), recycled: true, via: 'import.undo', batchId: id } });
        } else if (batch.entity === 'contacts') {
          // 联系人没有回收站：只删除未被其他记录使用的 / contacts have no recycle bin: only unused ones are deleted
          const contact = await tx.contact.findFirst({
            where: { id: recordId, organizationId: org },
            include: { portalUser: { select: { id: true } }, _count: { select: { tickets: true, dealRoles: true, emailMessages: true, convertedLeads: true } } },
          });
          if (!contact) {
            skip('gone');
            continue;
          }
          const { portalUser, _count: used, ...row } = contact;
          if (portalUser || used.tickets || used.dealRoles || used.emailMessages || used.convertedLeads) {
            skip('in_use');
            continue;
          }
          await tx.contact.delete({ where: { id: contact.id } });
          await audit(tx, { ...by(ctx), action: 'contact.delete', entityType: 'contact', entityId: contact.id, changes: { before: snapshot('contact', row), via: 'import.undo', batchId: id } });
        } else {
          const account = await tx.account.findFirst({ where: { id: recordId, organizationId: org }, include: { _count: { select: { deals: true, tickets: true, contacts: true } } } });
          if (!account) {
            skip('gone');
            continue;
          }
          if (account._count.deals || account._count.tickets) {
            skip('in_use');
            continue;
          }
          await recycle(tx, ctx, 'account', account.id, account.name);
          await detachSharedActivities(tx, org, 'accountId', account.id);
          await tx.account.delete({ where: { id: account.id } });
          await audit(tx, { ...by(ctx), action: 'account.delete', entityType: 'account', entityId: account.id, changes: { before: snapshot('account', account), cascadedContacts: account._count.contacts, recycled: true, via: 'import.undo', batchId: id } });
        }
        removed += 1;
      }
      await tx.importBatch.update({ where: { id }, data: { undoneAt: new Date(), undoneCount: removed } });
      const entityType = ({ leads: 'lead', accounts: 'account', contacts: 'contact', deals: 'deal' } as const)[batch.entity as 'leads' | 'accounts' | 'contacts' | 'deals'];
      await audit(tx, { ...by(ctx), action: `${entityType}.import_undo`, entityType, entityId: null, changes: { batchId: id, removed, skipped } });
      return { removed, skipped };
    },
    { timeout: 120_000 },
  );
}
