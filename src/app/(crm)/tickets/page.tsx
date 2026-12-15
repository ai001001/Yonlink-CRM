/**
 * 服务工单页：按状态分组的数量、搜索与筛选（状态、优先级、负责人、逾期）、详情与处理（开始处理、等待客户、解决、关闭、
 * 重新打开）、新建、编辑、删除。
 * Service tickets page: per-status counts, search and filters (status, priority, owner, overdue), detail with
 * status actions (start, wait for customer, resolve, close, reopen), create, edit and delete.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { App, Button, Card, Checkbox, DatePicker, Descriptions, Drawer, Form, Input, InputNumber, Modal, Popconfirm, Segmented, Select, Space, Switch, Table, Tag, Typography } from 'antd';
import { PlusOutlined, SettingOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import { AuditTrail } from '@/components/AuditTrail';
import { ExportButton } from '@/components/ExportButton';
import { AiSummaryButton } from '@/components/AiAssistant';
import { usePermissions } from '@/components/AuthProvider';
import { RecordSelect } from '@/components/RecordSelect';
import { TicketArticles } from '@/components/TicketArticles';
import { TicketComments } from '@/components/TicketComments';
import { t, tEnum } from '@/i18n';
import { api, ClientApiError } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { CsatModal, StaffRating, type TicketRatingValue } from '@/components/TicketRating';
import { useOpenFromUrl, useOwners, usePagedList, useSearch } from '@/lib/hooks';
import { TicketBoard } from '@/components/TicketBoard';
import { TicketAssignmentRulesModal } from '@/components/TicketAssignmentRules';

const STATUSES = ['OPEN', 'IN_PROGRESS', 'WAITING_CUSTOMER', 'RESOLVED', 'CLOSED'] as const;
const PRIORITIES = ['URGENT', 'HIGH', 'MEDIUM', 'LOW'] as const;
const TYPES = ['QUESTION', 'PROBLEM', 'FEATURE_REQUEST'] as const;
const CHANNELS = ['PHONE', 'EMAIL', 'WEB', 'ONSITE', 'OTHER'] as const;
const DONE = ['RESOLVED', 'CLOSED'];
const STATUS_COLOR: Record<string, string> = { OPEN: 'blue', IN_PROGRESS: 'processing', WAITING_CUSTOMER: 'orange', RESOLVED: 'green', CLOSED: 'default' };
const PRIORITY_COLOR: Record<string, string> = { URGENT: 'red', HIGH: 'volcano', MEDIUM: 'gold', LOW: 'default' };

/** 服务工单 / service ticket */
interface Ticket {
  id: string;
  ticketNumber: string;
  subject: string;
  description: string | null;
  accountId: string;
  account: { id: string; name: string };
  contactId: string | null;
  contact: { id: string; name: string; phone: string | null; email: string | null } | null;
  ownerId: string | null;
  owner: { id: string; name: string } | null;
  status: string;
  priority: string;
  type: string;
  channel: string;
  dueAt: string | null;
  /** 处理期限由 SLA 自动计算 / due time computed by the SLA */
  dueAuto: boolean;
  /** 超时升级时间 / escalation time */
  escalatedAt: string | null;
  resolution: string | null;
  resolvedAt: string | null;
  /** 满意度评价（#101）/ satisfaction rating (#101) */
  rating?: TicketRatingValue | null;
  createdAt: string;
  updatedAt: string;
  overdue: boolean;
}

/** SLA 规则 / SLA policy */
interface Sla {
  configured: boolean;
  enabled: boolean;
  urgentHours: number;
  highHours: number;
  mediumHours: number;
  lowHours: number;
  escalateToId: string | null;
  /** 按工作时间计算（#93）/ count in business hours (#93) */
  useBusinessHours: boolean;
}

const SLA_FIELDS = [
  ['URGENT', 'urgentHours'],
  ['HIGH', 'highHours'],
  ['MEDIUM', 'mediumHours'],
  ['LOW', 'lowHours'],
] as const;

interface TicketForm {
  subject: string;
  description?: string | null;
  accountId: string;
  contactId?: string | null;
  ownerId?: string | null;
  priority: string;
  type: string;
  channel: string;
  dueAt?: Dayjs | null;
}

/**
 * 工单错误提示。
 * Messages for ticket errors.
 */
function ticketError(err: unknown): string {
  const d = err instanceof ClientApiError ? err.details : undefined;
  if (d?.contactId?.[0] === 'other_account') return t('tickets.error.contactAccount');
  if (d?.resolution?.[0] === 'required') return t('tickets.error.resolutionRequired');
  if (d?.ticket?.[0] === 'stale') return t('tickets.error.stale');
  return (err as Error).message;
}

export default function TicketsPage() {
  const { message } = App.useApp();
  const perm = usePermissions();
  const owners = useOwners();
  const search = useSearch();
  const [status, setStatus] = useState<string>('open');
  const [priority, setPriority] = useState<string>();
  const [ownerId, setOwnerId] = useState<string>();
  const [overdue, setOverdue] = useState(false);
  const [escalated, setEscalated] = useState(false);
  const [sla, setSla] = useState<Sla | null>(null);
  const [slaForm] = Form.useForm<Sla>();
  // 列表与导出共用筛选 / filters shared by the list and the export
  const filters = { q: search.q || undefined, status: status === 'all' ? undefined : status, priority, ownerId, overdue: overdue ? 'true' : undefined, escalated: escalated ? 'true' : undefined };
  const { data, loading, reload, pagination } = usePagedList<Ticket>('/api/tickets', filters);
  const counts = (data as unknown as { counts?: Record<string, number> }).counts ?? {};
  const [detail, setDetail] = useState<Ticket | null>(null);
  // 列表或看板（#92）/ list or board (#92)
  const [view, setView] = useState<'list' | 'board'>('list');
  const [boardVersion, setBoardVersion] = useState(0);
  // 列表重新加载（含详情中的修改）后看板同步刷新 / the board follows list reloads (detail edits included)
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setBoardVersion((v) => v + 1);
  }, [data]);
  const [editing, setEditing] = useState<Ticket | 'new' | null>(null);
  const [saving, setSaving] = useState(false);
  const [resolving, setResolving] = useState<'RESOLVED' | 'CLOSED' | null>(null);
  const [resolution, setResolution] = useState('');
  const [contacts, setContacts] = useState<{ id: string; name: string }[]>([]);
  const [form] = Form.useForm<TicketForm>();
  const accountId = Form.useWatch('accountId', form);

  const openDetail = useCallback(
    (id: string) => {
      api<Ticket>(`/api/tickets/${id}`)
        .then(setDetail)
        .catch((err: Error) => message.error(err.message));
    },
    [message],
  );
  useOpenFromUrl(openDetail);

  // 选择客户后加载其联系人 / load the chosen account's contacts
  useEffect(() => {
    if (!accountId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setContacts([]);
      return;
    }
    api<{ items: { id: string; name: string }[] }>(`/api/accounts/${accountId}/contacts`)
      .then((r) => setContacts(r.items))
      .catch(() => setContacts([]));
  }, [accountId]);

  const openForm = (tk: Ticket | 'new') => {
    form.resetFields();
    if (tk === 'new') form.setFieldsValue({ priority: 'MEDIUM', type: 'QUESTION', channel: 'PHONE' });
    else form.setFieldsValue({ ...tk, dueAt: tk.dueAt ? dayjs(tk.dueAt) : null });
    setEditing(tk);
  };

  /** 保存后刷新列表与详情 / refresh the list and the open detail after a save */
  const saved = (tk: Ticket) => {
    message.success(t('common.saved'));
    void reload();
    if (detail?.id === tk.id) setDetail(tk);
  };

  const save = async () => {
    const v = await form.validateFields();
    const body: Record<string, unknown> = { ...v, description: v.description ?? null, contactId: v.contactId ?? null, ownerId: v.ownerId ?? null, dueAt: v.dueAt ? v.dueAt.toISOString() : null };
    // 处理期限：新建时留空交给 SLA 自动计算；编辑时未改动则不提交（保留自动期限）
    // due time: left empty on create so the SLA can set it; not sent on edit when unchanged (keeps an automatic one)
    const original = editing && editing !== 'new' ? editing.dueAt : null;
    if (editing === 'new' ? !v.dueAt : (v.dueAt ? v.dueAt.isSame(dayjs(original), 'minute') : !original)) delete body.dueAt;
    setSaving(true);
    try {
      const tk =
        editing === 'new'
          ? await api<Ticket>('/api/tickets', { method: 'POST', body })
          : await api<Ticket>(`/api/tickets/${(editing as Ticket).id}`, { method: 'PATCH', body });
      setEditing(null);
      saved(tk);
    } catch (err) {
      message.error(ticketError(err));
    } finally {
      setSaving(false);
    }
  };

  /** 状态流转 / change status */
  const transition = async (tk: Ticket, next: string, extra: object = {}) => {
    try {
      saved(await api<Ticket>(`/api/tickets/${tk.id}`, { method: 'PATCH', body: { status: next, ...extra } }));
      return true;
    } catch (err) {
      message.error(ticketError(err));
      return false;
    }
  };

  const remove = async (tk: Ticket) => {
    try {
      await api(`/api/tickets/${tk.id}`, { method: 'DELETE' });
      message.success(t('common.deleted'));
      if (detail?.id === tk.id) setDetail(null);
      void reload();
    } catch (err) {
      message.error((err as Error).message);
    }
  };

  const openSla = async () => {
    try {
      const r = await api<Sla>('/api/tickets/sla');
      slaForm.setFieldsValue(r);
      setSla(r);
    } catch (err) {
      message.error((err as Error).message);
    }
  };

  const saveSla = async () => {
    const v = await slaForm.validateFields();
    try {
      await api('/api/tickets/sla', { method: 'PUT', body: { ...v, escalateToId: v.escalateToId ?? null } });
      message.success(t('common.saved'));
      setSla(null);
      void reload();
    } catch (err) {
      message.error((err as Error).message);
    }
  };

  const openCount = (counts.OPEN ?? 0) + (counts.IN_PROGRESS ?? 0) + (counts.WAITING_CUSTOMER ?? 0);
  const editable = detail ? perm.canEdit(detail) : false;
  const [assignmentOpen, setAssignmentOpen] = useState(false);
  const [csatOpen, setCsatOpen] = useState(false);

  /** 按工单分配规则重新分配（#94）/ reassign by the ticket rules (#94) */
  const reassignByRules = async (tk: Ticket) => {
    try {
      const r = await api<{ ownerId: string; rule: string; changed: boolean }>(`/api/tickets/${tk.id}/reassign`, { method: 'POST' });
      message.success(t(r.changed ? 'ticketAssignment.reassigned' : 'ticketAssignment.unchanged', { rule: r.rule }));
      saved(await api<Ticket>(`/api/tickets/${tk.id}`));
    } catch (err) {
      const d = err instanceof ClientApiError ? err.details : undefined;
      message.error(d?.ownerId?.[0] === 'no_rule_matched' ? t('ticketAssignment.noMatch') : (err as Error).message);
    }
  };

  return (
    <Card
      title={t('tickets.title')}
      extra={
        <Space>
          {perm.can('sla.manage') && (
            <Button icon={<SettingOutlined />} onClick={openSla}>
              {t('sla.settings')}
            </Button>
          )}
          {/* 工单分配规则（#94，所有人可查看）/ ticket assignment rules (#94, everyone views) */}
          <Button onClick={() => setAssignmentOpen(true)} data-testid="ticket-assignment-open">
            {t('ticketAssignment.title')}
          </Button>
          {/* 满意度统计（#101）/ satisfaction statistics (#101) */}
          <Button onClick={() => setCsatOpen(true)} data-testid="csat-open">
            {t('ticketRating.statsTitle')}
          </Button>
          <ExportButton excel resource="tickets" filters={filters} />
          {perm.can('record.create') && (
            <Button type="primary" icon={<PlusOutlined />} onClick={() => openForm('new')}>
              {t('tickets.new')}
            </Button>
          )}
        </Space>
      }
    >
      <Segmented
        style={{ marginBottom: 16, marginRight: 12 }}
        value={view}
        onChange={(v) => setView(v as 'list' | 'board')}
        options={[
          { value: 'list', label: t('deals.viewList') },
          { value: 'board', label: t('deals.viewBoard') },
        ]}
        data-testid="ticket-view"
      />
      {view === 'list' && (
      <Segmented
        style={{ marginBottom: 16 }}
        value={status}
        onChange={(v) => setStatus(String(v))}
        options={[
          { value: 'open', label: `${t('tickets.openGroup')} (${openCount})` },
          ...STATUSES.map((s) => ({ value: s, label: `${tEnum('ticketStatus', s)} (${counts[s] ?? 0})` })),
          { value: 'all', label: t('tickets.all') },
        ]}
      />
      )}
      <Space wrap style={{ marginBottom: 16, display: 'flex' }}>
        <Input.Search allowClear placeholder={t('tickets.searchPlaceholder')} style={{ width: 280 }} {...search.inputProps} />
        <Select allowClear aria-label={t('tickets.priority')} placeholder={t('tickets.priority')} style={{ width: 120 }} value={priority} onChange={setPriority} options={PRIORITIES.map((v) => ({ value: v, label: tEnum('ticketPriority', v) }))} />
        <Select allowClear aria-label={t('common.owner')} placeholder={t('common.owner')} style={{ width: 140 }} value={ownerId} onChange={setOwnerId} options={owners.map((u) => ({ value: u.id, label: u.name }))} />
        {view === 'list' && (
          <Checkbox checked={overdue} onChange={(e) => setOverdue(e.target.checked)}>
            {t('tickets.overdueOnly')}
          </Checkbox>
        )}
        {view === 'list' && (
          <Checkbox checked={escalated} onChange={(e) => setEscalated(e.target.checked)}>
            {t('sla.escalatedOnly')}
          </Checkbox>
        )}
      </Space>
      {view === 'board' && (
        <TicketBoard q={search.q || undefined} priority={priority} ownerId={ownerId} version={boardVersion} onOpen={(tk) => setDetail(tk as unknown as Ticket)} onChanged={() => void reload()} errorText={ticketError} />
      )}
      {view === 'list' && (
      <Table<Ticket>
        rowKey="id"
        loading={loading}
        dataSource={data.items}
        pagination={{ ...pagination, showTotal: (total) => t('common.total', { total }) }}
        scroll={{ x: 'max-content' }}
        columns={[
          { title: t('tickets.number'), dataIndex: 'ticketNumber', width: 130 },
          {
            title: t('tickets.subject'),
            dataIndex: 'subject',
            render: (v: string, r) => (
              <Button type="link" size="small" style={{ padding: 0 }} onClick={() => openDetail(r.id)}>
                {v}
              </Button>
            ),
          },
          { title: t('tickets.account'), render: (_, r) => r.account.name },
          { title: t('tickets.priority'), dataIndex: 'priority', render: (v: string) => <Tag color={PRIORITY_COLOR[v]}>{tEnum('ticketPriority', v)}</Tag> },
          {
            title: t('tickets.status'),
            dataIndex: 'status',
            render: (v: string, r) => (
              <Space size={4}>
                <Tag color={STATUS_COLOR[v]}>{tEnum('ticketStatus', v)}</Tag>
                {r.escalatedAt && !DONE.includes(v) && <Tag color="magenta">{t('sla.escalated')}</Tag>}
              </Space>
            ),
          },
          {
            title: t('tickets.dueAt'),
            render: (_, r) => (
              <Space size={4}>
                {fmtDateTime(r.dueAt)}
                {r.overdue && <Tag color="red">{t('tickets.overdue')}</Tag>}
              </Space>
            ),
          },
          { title: t('common.owner'), render: (_, r) => r.owner?.name ?? t('common.unassigned') },
          { title: t('common.createdAt'), render: (_, r) => fmtDateTime(r.createdAt) },
        ]}
      />
      )}

      <Drawer
        title={detail ? `${t('tickets.detail')} · ${detail.ticketNumber}` : t('tickets.detail')}
        size={760}
        open={detail !== null}
        onClose={() => setDetail(null)}
        extra={
          detail && (
            <Space>
              <AiSummaryButton key={detail.id} entity="ticket" id={detail.id} />
              {editable && <Button onClick={() => openForm(detail)}>{t('common.edit')}</Button>}
              {editable && perm.can('owner.assign') && ['OPEN', 'IN_PROGRESS', 'WAITING_CUSTOMER'].includes(detail.status) && (
                <Button onClick={() => void reassignByRules(detail)} data-testid="ticket-reassign">
                  {t('ticketAssignment.reassign')}
                </Button>
              )}
              {perm.can('record.delete') && (
                <Popconfirm title={t('common.confirmDelete')} onConfirm={() => remove(detail)}>
                  <Button danger>{t('common.delete')}</Button>
                </Popconfirm>
              )}
            </Space>
          )
        }
      >
        {detail && (
          <div data-testid="ticket-detail">
            {editable && (
              <Space wrap style={{ marginBottom: 16 }} data-testid="ticket-actions">
                {detail.status === 'OPEN' && <Button onClick={() => transition(detail, 'IN_PROGRESS')}>{t('tickets.action.start')}</Button>}
                {['OPEN', 'IN_PROGRESS'].includes(detail.status) && <Button onClick={() => transition(detail, 'WAITING_CUSTOMER')}>{t('tickets.action.wait')}</Button>}
                {detail.status === 'WAITING_CUSTOMER' && <Button onClick={() => transition(detail, 'IN_PROGRESS')}>{t('tickets.action.resume')}</Button>}
                {!DONE.includes(detail.status) && (
                  <Button
                    type="primary"
                    onClick={() => {
                      setResolution(detail.resolution ?? '');
                      setResolving('RESOLVED');
                    }}
                  >
                    {t('tickets.action.resolve')}
                  </Button>
                )}
                {detail.status === 'RESOLVED' && <Button onClick={() => transition(detail, 'CLOSED')}>{t('tickets.action.close')}</Button>}
                {DONE.includes(detail.status) && <Button onClick={() => transition(detail, 'IN_PROGRESS')}>{t('tickets.action.reopen')}</Button>}
              </Space>
            )}
            <Descriptions column={2} bordered size="small" style={{ marginBottom: 16 }}>
              <Descriptions.Item label={t('tickets.subject')} span={2}>
                {detail.subject}
              </Descriptions.Item>
              <Descriptions.Item label={t('tickets.status')}>
                <Space size={4}>
                  <Tag color={STATUS_COLOR[detail.status]}>{tEnum('ticketStatus', detail.status)}</Tag>
                  {detail.overdue && <Tag color="red">{t('tickets.overdue')}</Tag>}
                  {detail.escalatedAt && !DONE.includes(detail.status) && <Tag color="magenta">{t('sla.escalated')}</Tag>}
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label={t('tickets.priority')}>
                <Tag color={PRIORITY_COLOR[detail.priority]}>{tEnum('ticketPriority', detail.priority)}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label={t('tickets.account')}>
                <Link href={`/accounts?id=${detail.accountId}`}>{detail.account.name}</Link>
              </Descriptions.Item>
              <Descriptions.Item label={t('tickets.contact')}>
                {detail.contact ? [detail.contact.name, detail.contact.phone, detail.contact.email].filter(Boolean).join(' · ') : null}
              </Descriptions.Item>
              <Descriptions.Item label={t('tickets.type')}>{tEnum('ticketType', detail.type)}</Descriptions.Item>
              <Descriptions.Item label={t('tickets.channel')}>{tEnum('ticketChannel', detail.channel)}</Descriptions.Item>
              <Descriptions.Item label={t('common.owner')}>{detail.owner?.name ?? t('common.unassigned')}</Descriptions.Item>
              <Descriptions.Item label={t('tickets.dueAt')}>
                <span data-testid="ticket-due">
                  {fmtDateTime(detail.dueAt)}
                  {detail.dueAuto && detail.dueAt && <Typography.Text type="secondary">{` ${t('sla.auto')}`}</Typography.Text>}
                </span>
              </Descriptions.Item>
              <Descriptions.Item label={t('common.createdAt')}>{fmtDateTime(detail.createdAt)}</Descriptions.Item>
              <Descriptions.Item label={t('tickets.resolvedAt')}>{fmtDateTime(detail.resolvedAt)}</Descriptions.Item>
              <Descriptions.Item label={t('sla.escalatedAt')}>{fmtDateTime(detail.escalatedAt)}</Descriptions.Item>
              <Descriptions.Item label={t('common.description')} span={2}>
                <span style={{ whiteSpace: 'pre-wrap' }}>{detail.description}</span>
              </Descriptions.Item>
              <Descriptions.Item label={t('tickets.resolution')} span={2}>
                <span style={{ whiteSpace: 'pre-wrap' }} data-testid="ticket-resolution">
                  {detail.resolution}
                </span>
              </Descriptions.Item>
              <Descriptions.Item label={t('ticketRating.title')} span={2}>
                <StaffRating ticket={detail} canRecord={perm.can('sla.manage')} onSaved={() => openDetail(detail.id)} />
              </Descriptions.Item>
            </Descriptions>
            <TicketArticles key={`articles-${detail.id}`} ticket={detail} />
            <TicketComments key={`comments-${detail.id}`} ticket={detail} />
            <Typography.Title level={5}>{t('audit.trail')}</Typography.Title>
            <AuditTrail entityType="ticket" entityId={detail.id} version={detail.updatedAt} />
          </div>
        )}
      </Drawer>

      <Modal
        title={t(resolving === 'CLOSED' ? 'tickets.action.close' : 'tickets.action.resolve')}
        open={resolving !== null}
        onCancel={() => setResolving(null)}
        okText={t('common.save')}
        okButtonProps={{ disabled: !resolution.trim() }}
        zIndex={1100}
        onOk={async () => {
          if (detail && resolving && (await transition(detail, resolving, { resolution }))) setResolving(null);
        }}
      >
        <Typography.Paragraph type="secondary">{t('tickets.resolutionHint')}</Typography.Paragraph>
        <Input.TextArea aria-label={t('tickets.resolution')} rows={5} maxLength={10000} value={resolution} onChange={(e) => setResolution(e.target.value)} />
      </Modal>

      <Modal title={t('sla.settings')} open={sla !== null} onOk={saveSla} onCancel={() => setSla(null)} okText={t('common.save')} forceRender zIndex={1100}>
        <Typography.Paragraph type="secondary">{t('sla.hint')}</Typography.Paragraph>
        <Form form={slaForm} name="sla" layout="vertical">
          <Form.Item name="enabled" label={t('sla.enabled')} valuePropName="checked">
            <Switch />
          </Form.Item>
          <div className="form-row">
            {SLA_FIELDS.map(([p, field]) => (
              <Form.Item key={field} name={field} label={`${tEnum('ticketPriority', p)}${t('sla.hours')}`} rules={[{ required: true, message: t('common.required', { field: tEnum('ticketPriority', p) }) }]}>
                <InputNumber min={1} max={8760} precision={0} style={{ width: '100%' }} />
              </Form.Item>
            ))}
          </div>
          <Form.Item name="escalateToId" label={t('sla.escalateTo')} extra={t('sla.escalateToHint')}>
            <Select allowClear options={owners.map((u) => ({ value: u.id, label: u.name }))} />
          </Form.Item>
          {/* 工作时间（#93）/ business hours (#93) */}
          <Form.Item name="useBusinessHours" label={t('sla.useBusinessHours')} valuePropName="checked" extra={t('sla.useBusinessHoursHint')}>
            <Switch />
          </Form.Item>
        </Form>
      </Modal>

      <Modal title={editing === 'new' ? t('tickets.new') : t('tickets.edit')} open={editing !== null} onOk={save} confirmLoading={saving} onCancel={() => setEditing(null)} okText={t('common.save')} width={680} forceRender zIndex={1100}>
        <Form form={form} name="ticket" layout="vertical">
          <Form.Item name="subject" label={t('tickets.subject')} rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('tickets.subject') }) }]}>
            <Input maxLength={200} />
          </Form.Item>
          <div className="form-row">
            <Form.Item name="accountId" label={t('tickets.account')} rules={[{ required: true, message: t('common.required', { field: t('tickets.account') }) }]}>
              <RecordSelect
                key={editing && editing !== 'new' ? editing.id : 'new'}
                resource="/api/accounts"
                initialLabel={editing && editing !== 'new' ? editing.account.name : undefined}
                onChange={() => form.setFieldValue('contactId', null)}
              />
            </Form.Item>
            <Form.Item name="contactId" label={t('tickets.contact')}>
              <Select allowClear disabled={!accountId} options={contacts.map((c) => ({ value: c.id, label: c.name }))} />
            </Form.Item>
          </div>
          <div className="form-row">
            <Form.Item name="priority" label={t('tickets.priority')}>
              <Select options={PRIORITIES.map((v) => ({ value: v, label: tEnum('ticketPriority', v) }))} />
            </Form.Item>
            <Form.Item name="type" label={t('tickets.type')}>
              <Select options={TYPES.map((v) => ({ value: v, label: tEnum('ticketType', v) }))} />
            </Form.Item>
            <Form.Item name="channel" label={t('tickets.channel')}>
              <Select options={CHANNELS.map((v) => ({ value: v, label: tEnum('ticketChannel', v) }))} />
            </Form.Item>
          </div>
          <div className="form-row">
            <Form.Item name="ownerId" label={t('common.owner')} extra={perm.canAssign ? undefined : t('common.ownerLocked')}>
              <Select allowClear={perm.canAssign} disabled={!perm.canAssign} options={owners.map((u) => ({ value: u.id, label: u.name }))} />
            </Form.Item>
            <Form.Item name="dueAt" label={t('tickets.dueAt')} extra={editing === 'new' ? t('sla.dueHint') : undefined}>
              <DatePicker showTime={{ format: 'HH:mm' }} format="YYYY-MM-DD HH:mm" style={{ width: '100%' }} />
            </Form.Item>
          </div>
          <Form.Item name="description" label={t('common.description')}>
            <Input.TextArea rows={4} maxLength={10000} />
          </Form.Item>
        </Form>
      </Modal>
      <CsatModal
        open={csatOpen}
        onClose={() => setCsatOpen(false)}
        onOpenTicket={(id) => {
          setCsatOpen(false);
          openDetail(id);
        }}
      />
      <TicketAssignmentRulesModal open={assignmentOpen} onClose={() => setAssignmentOpen(false)} canManage={perm.can('assignment.manage')} />
    </Card>
  );
}
