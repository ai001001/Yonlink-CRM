/**
 * 工单满意度评价（#101）的界面：门户中的客户评价、员工侧的评价显示与回访录入、满意度统计。
 * UI for ticket satisfaction ratings (#101): the customer's rating in the portal, the staff-side display and follow-up
 * entry, and the satisfaction statistics.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, DatePicker, Empty, Input, Modal, Progress, Rate, Select, Space, Statistic, Table, Tag, Typography } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { t, tEnum, type MessageKey } from '@/i18n';
import { api } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { useOwners } from '@/lib/hooks';
import { portalApi } from '@/lib/portal-api';

/** 一条评价 / a rating */
export interface TicketRatingValue {
  score: number;
  comment: string | null;
  source: 'PORTAL' | 'STAFF';
  updatedAt: string;
  recordedBy?: { id: string; name: string } | null;
}

/** 可以评价的状态 / statuses that may be rated */
const RATABLE = ['RESOLVED', 'CLOSED'];

/** 评分与留言的输入 / score and comment input */
function RatingInput({ value, onChange }: { value: { score: number; comment: string }; onChange: (v: { score: number; comment: string }) => void }) {
  return (
    <Space orientation="vertical" style={{ width: '100%' }}>
      <Rate aria-label={t('ticketRating.score')} value={value.score} onChange={(score) => onChange({ ...value, score })} tooltips={[1, 2, 3, 4, 5].map((s) => t(`ticketRating.level.${s}` as MessageKey))} />
      <Input.TextArea aria-label={t('ticketRating.comment')} rows={3} maxLength={1000} placeholder={t('ticketRating.commentPlaceholder')} value={value.comment} onChange={(e) => onChange({ ...value, comment: e.target.value })} />
    </Space>
  );
}

/**
 * 门户中的满意度评价：工单已解决或已关闭时显示，可修改。
 * The rating box in the portal: shown once the ticket is resolved or closed; may be changed.
 */
export function PortalRating({ ticketId, status, rating, onSaved }: { ticketId: string; status: string; rating: TicketRatingValue | null; onSaved: () => void }) {
  const { message } = App.useApp();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState({ score: rating?.score ?? 0, comment: rating?.comment ?? '' });
  const [saving, setSaving] = useState(false);
  if (!RATABLE.includes(status)) return null;

  const save = async () => {
    setSaving(true);
    try {
      await portalApi(`/api/portal/tickets/${ticketId}/rating`, { method: 'PUT', body: { score: value.score, comment: value.comment.trim() || null } });
      message.success(t('ticketRating.thanks'));
      setEditing(false);
      onSaved();
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ marginTop: 16, padding: 12, border: '1px solid #f0f0f0', borderRadius: 6 }} data-testid="portal-rating">
      <Typography.Title level={5} style={{ marginTop: 0 }}>
        {t('ticketRating.portalTitle')}
      </Typography.Title>
      {rating && !editing ? (
        <Space orientation="vertical">
          <Rate disabled value={rating.score} />
          {rating.comment && <Typography.Text style={{ whiteSpace: 'pre-wrap' }}>{rating.comment}</Typography.Text>}
          <Button size="small" onClick={() => setEditing(true)}>
            {t('ticketRating.change')}
          </Button>
        </Space>
      ) : (
        <>
          <Typography.Paragraph type="secondary">{t('ticketRating.portalHint')}</Typography.Paragraph>
          <RatingInput value={value} onChange={setValue} />
          <Button type="primary" style={{ marginTop: 8 }} disabled={!value.score} loading={saving} onClick={() => void save()} data-testid="portal-rating-submit">
            {t('ticketRating.submit')}
          </Button>
        </>
      )}
    </div>
  );
}

/**
 * 员工侧的评价显示；服务主管可为没有客户评价的已解决工单录入回访结果。
 * The staff-side rating; supervisors may record a follow-up for resolved tickets without a customer rating.
 */
export function StaffRating({ ticket, canRecord, onSaved }: { ticket: { id: string; status: string; rating?: TicketRatingValue | null }; canRecord: boolean; onSaved: () => void }) {
  const { message } = App.useApp();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState({ score: 0, comment: '' });
  const [saving, setSaving] = useState(false);
  const rating = ticket.rating ?? null;
  const allowed = canRecord && RATABLE.includes(ticket.status) && rating?.source !== 'PORTAL';

  const save = async () => {
    setSaving(true);
    try {
      await api(`/api/tickets/${ticket.id}/rating`, { method: 'PUT', body: { score: value.score, comment: value.comment.trim() || null } });
      message.success(t('common.saved'));
      setOpen(false);
      onSaved();
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Space orientation="vertical" size={2} data-testid="ticket-rating">
      {rating ? (
        <>
          <Space wrap>
            <Rate disabled value={rating.score} style={{ fontSize: 14 }} />
            <Tag>{rating.source === 'PORTAL' ? t('ticketRating.fromCustomer') : t('ticketRating.fromStaff', { name: rating.recordedBy?.name ?? '—' })}</Tag>
          </Space>
          {rating.comment && <Typography.Text style={{ whiteSpace: 'pre-wrap' }}>{rating.comment}</Typography.Text>}
        </>
      ) : (
        <Typography.Text type="secondary">{t('ticketRating.none')}</Typography.Text>
      )}
      {allowed && (
        <Button
          size="small"
          onClick={() => {
            setValue({ score: rating?.score ?? 0, comment: rating?.comment ?? '' });
            setOpen(true);
          }}
          data-testid="ticket-rating-record"
        >
          {t('ticketRating.record')}
        </Button>
      )}
      <Modal title={t('ticketRating.record')} open={open} onCancel={() => setOpen(false)} onOk={() => void save()} okText={t('common.save')} okButtonProps={{ disabled: !value.score }} confirmLoading={saving} destroyOnHidden>
        <Typography.Paragraph type="secondary">{t('ticketRating.recordHint')}</Typography.Paragraph>
        <RatingInput value={value} onChange={setValue} />
      </Modal>
    </Space>
  );
}

/** 统计结果 / statistics */
interface Stats {
  count: number;
  average: number | null;
  satisfiedPercent: number | null;
  distribution: number[];
  byOwner: { ownerId: string | null; name: string | null; count: number; average: number }[];
  recent: (TicketRatingValue & { ticket: { id: string; ticketNumber: string; subject: string }; owner: { id: string; name: string } | null })[];
}

/**
 * 满意度统计对话框（只含可见工单）。
 * Satisfaction statistics dialog (visible tickets only).
 */
export function CsatModal({ open, onClose, onOpenTicket }: { open: boolean; onClose: () => void; onOpenTicket: (id: string) => void }) {
  const owners = useOwners();
  const [range, setRange] = useState<[Dayjs, Dayjs] | null>([dayjs().subtract(29, 'day'), dayjs()]);
  const [ownerId, setOwnerId] = useState<string>();
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    const qs = new URLSearchParams();
    if (range) {
      qs.set('from', range[0].format('YYYY-MM-DD'));
      qs.set('to', range[1].format('YYYY-MM-DD'));
    }
    if (ownerId) qs.set('ownerId', ownerId);
    api<Stats>(`/api/tickets/csat?${qs.toString()}`)
      .then((s) => (setStats(s), setError(null)))
      .catch((err: Error) => setError(err.message));
  }, [range, ownerId]);
  useEffect(() => {
    if (open) load();
  }, [open, load]);

  return (
    <Modal title={t('ticketRating.statsTitle')} open={open} onCancel={onClose} footer={null} width={860} destroyOnHidden>
      <Space wrap style={{ marginBottom: 12 }}>
        <DatePicker.RangePicker aria-label={t('ticketRating.range')} value={range} onChange={(v) => setRange(v && v[0] && v[1] ? [v[0], v[1]] : null)} />
        <Select allowClear placeholder={t('common.owner')} aria-label={t('common.owner')} style={{ width: 180 }} value={ownerId} onChange={setOwnerId} options={owners.map((u) => ({ value: u.id, label: u.name }))} />
      </Space>
      {error && <Alert type="error" title={error} />}
      {stats && stats.count === 0 && <Empty description={t('ticketRating.noData')} />}
      {stats && stats.count > 0 && (
        <div data-testid="csat-stats">
          <Space size="large" wrap style={{ marginBottom: 16 }}>
            <Statistic title={t('ticketRating.count')} value={stats.count} />
            <Statistic title={t('ticketRating.average')} value={stats.average ?? 0} precision={1} suffix="/ 5" />
            <Statistic title={t('ticketRating.satisfied')} value={stats.satisfiedPercent ?? 0} precision={1} suffix="%" />
          </Space>
          {[5, 4, 3, 2, 1].map((s) => (
            <Space key={s} style={{ display: 'flex' }} data-testid={`csat-score-${s}`}>
              <span style={{ width: 80, display: 'inline-block' }}>{t(`ticketRating.level.${s}` as MessageKey)}</span>
              <Progress style={{ width: 320 }} percent={Math.round((stats.distribution[s - 1]! / stats.count) * 100)} format={() => stats.distribution[s - 1]} />
            </Space>
          ))}
          <Typography.Title level={5}>{t('ticketRating.byOwner')}</Typography.Title>
          <Table
            size="small"
            rowKey={(r) => r.ownerId ?? 'none'}
            pagination={false}
            dataSource={stats.byOwner}
            columns={[
              { title: t('common.owner'), render: (_, r) => r.name ?? t('common.unassigned') },
              { title: t('ticketRating.count'), dataIndex: 'count' },
              { title: t('ticketRating.average'), render: (_, r) => r.average.toFixed(1) },
            ]}
          />
          <Typography.Title level={5}>{t('ticketRating.recent')}</Typography.Title>
          <Table
            size="small"
            rowKey={(r) => r.ticket.id}
            pagination={false}
            dataSource={stats.recent}
            columns={[
              { title: t('tickets.number'), render: (_, r) => <a onClick={() => onOpenTicket(r.ticket.id)}>{r.ticket.ticketNumber}</a> },
              { title: t('tickets.subject'), render: (_, r) => r.ticket.subject },
              { title: t('ticketRating.score'), render: (_, r) => <Rate disabled value={r.score} style={{ fontSize: 12 }} /> },
              { title: t('ticketRating.comment'), render: (_, r) => r.comment },
              { title: t('ticketRating.source'), render: (_, r) => tEnum('ticketRatingSource', r.source) },
              { title: t('ticketRating.ratedAt'), render: (_, r) => fmtDateTime(r.updatedAt) },
            ]}
          />
        </div>
      )}
    </Modal>
  );
}
