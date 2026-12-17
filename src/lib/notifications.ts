/**
 * 站内通知的前端工具：文案、跳转地址、未读数变化事件。
 * Client helpers for in-app notifications: text, link targets and the unread-change event.
 */
'use client';

import { t, type MessageKey } from '@/i18n';
import { fmtDateTime } from './format';

/** 通知 / Notification */
export interface AppNotification {
  id: string;
  type: 'ASSIGNED' | 'ACTIVITY_DUE' | 'TICKET_COMMENT' | 'TICKET_ESCALATED' | 'WEB_FORM_LEAD' | 'WORKFLOW' | 'APPROVAL_REQUEST' | 'APPROVAL_DECIDED' | 'LOW_STOCK' | 'RECORD_SHARED' | 'MENTIONED' | 'FOLLOWED_UPDATE' | 'RECORD_APPROVAL_REQUEST' | 'RECORD_APPROVAL_DECIDED' | 'TICKET_RATING' | 'REPORT_READY';
  title: string;
  dueAt: string | null;
  readAt: string | null;
  createdAt: string;
  leadId: string | null;
  accountId: string | null;
  dealId: string | null;
  activityId: string | null;
  /** 服务工单 / service ticket */
  ticketId?: string | null;
  /** 低库存提醒的产品 / product of a low-stock alert */
  productId?: string | null;
  /** 定时报表结果（#104）/ scheduled report result (#104) */
  reportSnapshotId?: string | null;
  /** 自定义模块记录（工作流通知）/ custom module record (workflow notifications) */
  customRecord?: { id: string; moduleId: string } | null;
  actor: { id: string; name: string } | null;
}

/** 通知列表结果 / Notification list result */
export interface NotificationPage {
  items: AppNotification[];
  total: number;
  page: number;
  pageSize: number;
  unread: number;
}

/** 通知已读、删除后触发，铃铛据此刷新未读数 / fired after reads and deletes so the bell refreshes */
export const NOTIFICATIONS_CHANGED = 'yonlink:notifications-changed';
/** 在当前列表页打开记录详情 / open a record on the current list page */
export const OPEN_RECORD = 'yonlink:open-record';

/** 通知未读数可能已变化 / the unread count may have changed */
export function notifyChanged(): void {
  window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));
}

/**
 * 通知关联记录的列表页与记录 ID。
 * The list page and record id a notification points at.
 */
export function notificationTarget(n: AppNotification): { path: string; id: string; entity: 'lead' | 'account' | 'deal' | 'activity' | 'ticket' | 'product' | 'customrecord' | 'report'; query?: string } {
  // 定时报表结果（#104）/ scheduled report results (#104)
  if (n.reportSnapshotId) return { path: '/report-snapshot', id: n.reportSnapshotId, entity: 'report' };
  if (n.customRecord) return { path: '/modules', id: n.customRecord.id, entity: 'customrecord', query: `m=${encodeURIComponent(n.customRecord.moduleId)}&` };
  if (n.productId) return { path: '/products', id: n.productId, entity: 'product' };
  if (n.ticketId) return { path: '/tickets', id: n.ticketId, entity: 'ticket' };
  if (n.leadId) return { path: '/leads', id: n.leadId, entity: 'lead' };
  if (n.accountId) return { path: '/accounts', id: n.accountId, entity: 'account' };
  if (n.dealId) return { path: '/deals', id: n.dealId, entity: 'deal' };
  return { path: '/activities', id: n.activityId ?? '', entity: 'activity' };
}

/**
 * 通知文案。
 * Notification text.
 * @param now 当前时间（判断即将到期或已到期）/ current time (due soon vs overdue)
 */
export function notificationText(n: AppNotification, now = Date.now()): string {
  if (n.type === 'ACTIVITY_DUE') {
    const time = fmtDateTime(n.dueAt);
    return t(n.dueAt && new Date(n.dueAt).getTime() < now ? 'notifications.overdue' : 'notifications.dueSoon', { title: n.title, time });
  }
  if (n.type === 'TICKET_ESCALATED') return t('notifications.ticketEscalated', { title: n.title });
  if (n.type === 'WEB_FORM_LEAD') return t('notifications.webFormLead', { title: n.title });
  if (n.type === 'WORKFLOW') return t('notifications.workflow', { title: n.title });
  if (n.type === 'REPORT_READY') return t('notifications.reportReady', { title: n.title });
  if (n.type === 'TICKET_RATING') return t('notifications.ticketRating', { title: n.title });
  if (n.type === 'LOW_STOCK') return t('notifications.lowStock', { title: n.title });
  if (n.type === 'RECORD_SHARED') {
    const entity = t(`notifications.entity.${notificationTarget(n).entity}` as MessageKey);
    return t('notifications.recordShared', { actor: n.actor?.name ?? t('notifications.someone'), entity, title: n.title });
  }
  if (n.type === 'MENTIONED' || n.type === 'FOLLOWED_UPDATE' || n.type === 'RECORD_APPROVAL_REQUEST' || n.type === 'RECORD_APPROVAL_DECIDED') {
    const entity = t(`notifications.entity.${notificationTarget(n).entity}` as MessageKey);
    const key = ({ MENTIONED: 'notifications.mentioned', FOLLOWED_UPDATE: 'notifications.followedUpdate', RECORD_APPROVAL_REQUEST: 'notifications.recordApprovalRequest', RECORD_APPROVAL_DECIDED: 'notifications.recordApprovalDecided' } as const)[n.type];
    return t(key, { actor: n.actor?.name ?? t('notifications.someone'), entity, title: n.title });
  }
  if (n.type === 'APPROVAL_REQUEST') return t('notifications.approvalRequest', { actor: n.actor?.name ?? t('notifications.someone'), title: n.title });
  if (n.type === 'APPROVAL_DECIDED') return t('notifications.approvalDecided', { actor: n.actor?.name ?? t('notifications.someone'), title: n.title });
  if (n.type === 'TICKET_COMMENT') return t('notifications.ticketComment', { actor: n.actor?.name ?? t('notifications.someone'), title: n.title });
  const entity = t(`notifications.entity.${notificationTarget(n).entity}` as MessageKey);
  return t('notifications.assigned', { actor: n.actor?.name ?? t('notifications.someone'), entity, title: n.title });
}

/** 通知关联记录的地址 / link to the notification's record */
export function notificationHref(n: AppNotification): string {
  const { path, id, query } = notificationTarget(n);
  return `${path}?${query ?? ''}id=${encodeURIComponent(id)}`;
}

/**
 * 跳转到通知关联的记录：已在目标列表页时直接打开详情，否则带 ?id= 跳转。
 * Go to the notification's record: open the detail directly when already on the list page, otherwise navigate
 * with ?id=.
 */
export function openNotificationTarget(n: AppNotification, pathname: string, push: (href: string) => void): void {
  const { path, id, query } = notificationTarget(n);
  // 模块页按地址中的模块显示，模块记录总是带地址跳转 / the modules page depends on the module in the URL, so custom records always navigate
  if (!query && (pathname.replace(/\/$/, '') || '/') === path) window.dispatchEvent(new CustomEvent(OPEN_RECORD, { detail: { path, id } }));
  else push(notificationHref(n));
}
