/**
 * 联系人整页详情（/contacts/view?id=）：摘要（主要联系人、评分、所属客户）、字段直接编辑（按所属客户的编辑权限）、
 * 时间线（修改记录）、参与的商机（按角色）、服务工单、评分明细、客户门户与审计。
 * Contact full page (/contacts/view?id=): summary (primary, score, account), in-place field editing (edit rights follow
 * the account), timeline (changes), deals by role, tickets, score breakdown, customer portal and audit.
 */
'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Table, Tag } from 'antd';
import { AuditTrail } from '@/components/AuditTrail';
import { usePermissions } from '@/components/AuthProvider';
import { ContactPortal } from '@/components/ContactPortal';
import { EmailPanel } from '@/components/EmailPanel';
import { EmailLink, PhoneLink } from '@/components/PhoneLink';
import { RecordPage, type FieldConfig } from '@/components/RecordPage';
import { ScoreDetail, ScoreTag, useScoring } from '@/components/Scoring';
import { t, tEnum } from '@/i18n';
import { api, qs } from '@/lib/api';
import { fmtDate, fmtDateTime, fmtMoney } from '@/lib/format';
import type { ContactRow } from '@/lib/types';

/** 联系人参与的商机 / a deal the contact takes part in */
interface ContactDeal {
  id: string;
  role: string;
  isPrimary: boolean;
  deal: { id: string; name: string; stage: string; amount?: string | null; currency: string; expectedCloseDate: string | null; owner: { name: string } | null };
}

/** 工单行 / ticket row */
interface TicketRow {
  id: string;
  ticketNumber: string;
  subject: string;
  status: string;
  priority: string;
  createdAt: string;
}

/**
 * 参与的商机（只含查看者可见的商机）。
 * Deals the contact takes part in (only deals visible to the viewer).
 */
function ContactDeals({ contactId }: { contactId: string }) {
  const [items, setItems] = useState<ContactDeal[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    api<{ items: ContactDeal[] }>(`/api/contacts/${contactId}/deals`)
      .then((r) => setItems(r.items))
      .catch(() => setItems([]))
      .finally(() => setLoading(false));
  }, [contactId]);
  return (
    <Table<ContactDeal>
      data-testid="contact-deals"
      rowKey="id"
      size="small"
      loading={loading}
      pagination={false}
      dataSource={items}
      locale={{ emptyText: t('common.empty') }}
      columns={[
        { title: t('deals.name'), render: (_, r) => <Link href={`/deals/view?id=${r.deal.id}`}>{r.deal.name}</Link> },
        { title: t('contactRoles.role'), render: (_, r) => (r.isPrimary ? <><Tag color="gold">{t('contactRoles.primary')}</Tag>{tEnum('dealContactRole', r.role)}</> : tEnum('dealContactRole', r.role)) },
        { title: t('deals.stage'), render: (_, r) => <Tag>{tEnum('dealStage', r.deal.stage)}</Tag> },
        { title: t('deals.amount'), align: 'right', render: (_, r) => (r.deal.amount === undefined ? '—' : fmtMoney(r.deal.amount, r.deal.currency)) },
        { title: t('deals.expectedCloseDate'), render: (_, r) => fmtDate(r.deal.expectedCloseDate?.slice(0, 10)) },
      ]}
    />
  );
}

/**
 * 联系人的服务工单（查看者可见的，最新在前）。
 * The contact's tickets (visible to the viewer, newest first).
 */
function ContactTickets({ contactId }: { contactId: string }) {
  const [items, setItems] = useState<TicketRow[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    api<{ items: TicketRow[] }>(`/api/tickets${qs({ contactId, pageSize: 100 })}`)
      .then((r) => setItems(r.items))
      .catch(() => setItems([]))
      .finally(() => setLoading(false));
  }, [contactId]);
  return (
    <Table<TicketRow>
      data-testid="contact-tickets"
      rowKey="id"
      size="small"
      loading={loading}
      pagination={false}
      dataSource={items}
      locale={{ emptyText: t('common.empty') }}
      columns={[
        { title: t('tickets.number'), dataIndex: 'ticketNumber' },
        { title: t('tickets.subject'), render: (_, r) => <Link href={`/tickets?id=${r.id}`}>{r.subject}</Link> },
        { title: t('tickets.status'), render: (_, r) => <Tag>{tEnum('ticketStatus', r.status)}</Tag> },
        { title: t('tickets.priority'), render: (_, r) => tEnum('ticketPriority', r.priority) },
        { title: t('common.createdAt'), render: (_, r) => fmtDateTime(r.createdAt) },
      ]}
    />
  );
}

function ContactView({ id }: { id: string }) {
  const perm = usePermissions();
  const scoring = useScoring('contact');
  const fields: FieldConfig<ContactRow>[] = [
    { key: 'name', label: 'contacts.name', editor: 'text', required: true, render: (r) => r.name, value: (r) => r.name },
    { key: 'title', label: 'contacts.title', editor: 'text', render: (r) => r.title, value: (r) => r.title },
    { key: 'phone', label: 'contacts.phone', editor: 'text', render: (r) => <PhoneLink value={r.phone} />, value: (r) => r.phone },
    { key: 'email', label: 'contacts.email', editor: 'text', render: (r) => <EmailLink value={r.email} />, value: (r) => r.email },
    { key: 'accountId', label: 'contacts.account', editor: 'none', render: (r) => <Link href={`/accounts/view?id=${r.account.id}`}>{r.account.name}</Link> },
    { key: 'ownerId', label: 'common.owner', editor: 'none', render: (r) => r.account.owner?.name ?? t('common.unassigned') },
    { key: 'createdAt', label: 'common.createdAt', editor: 'none', render: (r) => fmtDateTime(r.createdAt) },
  ];
  return (
    <RecordPage<ContactRow>
      id={id}
      path="/api/contacts"
      listPath="/contacts"
      customEntity="CONTACT"
      title="contacts.detail"
      timeline="contact"
      // 联系人属于客户：按所属客户的编辑权限 / contacts belong to the account: its edit rights apply
      canEditRecord={(r) => perm.canEdit(r.account, 'ACCOUNT')}
      fields={fields}
      summary={(r) => (
        <>
          {r.isPrimary && <Tag color="gold">{t('contacts.isPrimary')}</Tag>}
          <ScoreTag score={r.score} config={scoring.config} />
          <Tag color="blue">{r.account.name}</Tag>
        </>
      )}
      tabs={(r, _reload, version) => [
        { key: 'deals', label: t('nav.deals'), children: <ContactDeals key={`deals-${version}`} contactId={r.id} /> },
        { key: 'tickets', label: t('nav.tickets'), children: <ContactTickets key={`tickets-${version}`} contactId={r.id} /> },
        { key: 'emails', label: t('email.tab'), children: <EmailPanel key={`emails-${version}`} entity="contact" id={r.id} email={r.email} /> },
        { key: 'score', label: t('scoring.score'), children: <ScoreDetail entity="contact" id={r.id} version={version} /> },
        ...(perm.can('portal.manage') ? [{ key: 'portal', label: t('portal.settingsTitle'), children: <ContactPortal contactId={r.id} /> }] : []),
        ...(perm.can('audit.read') ? [{ key: 'audit', label: t('audit.trail'), children: <AuditTrail entityType="contact" entityId={r.id} version={version} /> }] : []),
      ]}
    />
  );
}

function Inner() {
  const id = useSearchParams().get('id');
  return id ? <ContactView key={id} id={id} /> : null;
}

export default function ContactViewPage() {
  return (
    <Suspense>
      <Inner />
    </Suspense>
  );
}
