/**
 * 记录审批（#91）的详情面板：显示适用的审批流程、当前审批状态与历史；可提交审批、批准、驳回（须填意见）、撤回。
 * 权限由服务端判断，这里按服务端返回的 canSubmit / canDecide / canRecall 决定显示哪些按钮。
 * Record approval (#91) panel for details: the applicable process, the current state and history; submit, approve,
 * reject (comment required) and recall. The server decides; the panel shows the buttons it allows.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Alert, App, Button, Card, Input, Modal, Segmented, Space, Table, Tag, Typography } from 'antd';
import { AuditOutlined } from '@ant-design/icons';
import { t, type MessageKey } from '@/i18n';
import { api } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { usePagedList } from '@/lib/hooks';
import { usePermissions } from './AuthProvider';

/** 审批请求 / an approval request */
export interface RecordApprovalRequest {
  id: string;
  entity: 'LEAD' | 'ACCOUNT' | 'DEAL';
  recordId: string;
  processName: string;
  approverRole: 'MANAGER' | 'ADMIN';
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'RECALLED';
  comment: string | null;
  submittedAt: string;
  decisionComment: string | null;
  decidedAt: string | null;
  submittedBy: { id: string; name: string };
  decidedBy: { id: string; name: string } | null;
}

/** 审批状态 / approval state */
interface State {
  process: { id: string; name: string; approverRole: 'MANAGER' | 'ADMIN' } | null;
  current: RecordApprovalRequest | null;
  history: RecordApprovalRequest[];
  canSubmit: boolean;
  canDecide: boolean;
  canRecall: boolean;
}

/** 审批状态变化后触发，锁定状态据此刷新 / fired after approval changes so lock status reloads */
export const RECORD_APPROVAL_CHANGED = 'yonlink:record-approval-changed';

/** 审批结果的一行说明 / one line describing a request */
export function requestText(r: RecordApprovalRequest): string {
  const base = t('recordApprovals.submittedLine', { process: r.processName, name: r.submittedBy.name, time: fmtDateTime(r.submittedAt) });
  if (r.status === 'PENDING') return `${base} · ${t('recordApprovals.waiting', { role: t(`recordApprovals.role.${r.approverRole}` as MessageKey) })}`;
  return `${base} · ${t(`recordApprovals.status.${r.status}` as MessageKey)}${r.decidedBy ? t('recordApprovals.decidedBy', { name: r.decidedBy.name, time: fmtDateTime(r.decidedAt) }) : ''}`;
}

const ALERT_TYPE = { PENDING: 'warning', APPROVED: 'success', REJECTED: 'error', RECALLED: 'info' } as const;

export function RecordApprovalPanel({ entity, recordId }: { entity: 'LEAD' | 'ACCOUNT' | 'DEAL'; recordId: string }) {
  const { message } = App.useApp();
  const key = `${entity}:${recordId}`;
  const [state, setState] = useState<{ key: string; value: State } | null>(null);
  const [dialog, setDialog] = useState<'SUBMIT' | 'APPROVE' | 'REJECT' | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  const load = useCallback(async () => {
    try {
      setState({ key, value: await api<State>(`/api/record-approvals/state?entity=${entity}&recordId=${encodeURIComponent(recordId)}`) });
    } catch {
      setState(null);
    }
  }, [key, entity, recordId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const s = state?.key === key ? state.value : null;
  if (!s || (!s.process && !s.current)) return null;

  const run = async (fn: () => Promise<unknown>, ok: MessageKey) => {
    setBusy(true);
    try {
      await fn();
      message.success(t(ok));
      setDialog(null);
      setComment('');
      window.dispatchEvent(new Event(RECORD_APPROVAL_CHANGED));
      await load();
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const confirm = () => {
    const text = comment.trim() || undefined;
    if (dialog === 'SUBMIT') return run(() => api('/api/record-approvals', { method: 'POST', body: { entity, recordId, ...(text ? { comment: text } : {}) } }), 'recordApprovals.submitted');
    if (dialog && s.current) return run(() => api(`/api/record-approvals/${s.current!.id}/decide`, { method: 'POST', body: { decision: dialog, ...(text ? { comment: text } : {}) } }), dialog === 'APPROVE' ? 'recordApprovals.approvedMsg' : 'recordApprovals.rejectedMsg');
  };
  const cur = s.current;
  const pending = cur?.status === 'PENDING';

  return (
    <div data-testid="record-approval" style={{ marginBottom: 12 }}>
      <Alert
        type={cur ? ALERT_TYPE[cur.status] : 'info'}
        showIcon
        icon={<AuditOutlined />}
        title={
          cur ? (
            <span data-testid="record-approval-status">{requestText(cur)}</span>
          ) : (
            <span data-testid="record-approval-status">{t('recordApprovals.applies', { process: s.process!.name, role: t(`recordApprovals.role.${s.process!.approverRole}` as MessageKey) })}</span>
          )
        }
        description={
          <>
            {cur?.comment && <div>{t('recordApprovals.submitComment', { comment: cur.comment })}</div>}
            {cur?.decisionComment && <div>{t('recordApprovals.decisionComment', { comment: cur.decisionComment })}</div>}
            {pending && <div>{t('recordApprovals.lockedHint')}</div>}
            {s.history.length > 1 && (
              <Button type="link" size="small" style={{ padding: 0 }} onClick={() => setShowHistory((v) => !v)}>
                {t('recordApprovals.history', { count: s.history.length })}
              </Button>
            )}
            {showHistory && (
              <ul style={{ margin: 0, paddingLeft: 18 }} data-testid="record-approval-history">
                {s.history.map((h) => (
                  <li key={h.id}>
                    <Typography.Text type="secondary">{requestText(h)}</Typography.Text>
                  </li>
                ))}
              </ul>
            )}
          </>
        }
        action={
          <Space orientation="vertical" size={4}>
            {s.canSubmit && (
              <Button size="small" type="primary" onClick={() => setDialog('SUBMIT')} data-testid="record-approval-submit">
                {t('recordApprovals.submit')}
              </Button>
            )}
            {s.canDecide && (
              <>
                <Button size="small" type="primary" onClick={() => setDialog('APPROVE')} data-testid="record-approval-approve">
                  {t('approvals.approve')}
                </Button>
                <Button size="small" danger onClick={() => setDialog('REJECT')} data-testid="record-approval-reject">
                  {t('approvals.reject')}
                </Button>
              </>
            )}
            {s.canRecall && cur && (
              <Button size="small" loading={busy} onClick={() => void run(() => api(`/api/record-approvals/${cur.id}/recall`, { method: 'POST' }), 'recordApprovals.recalledMsg')} data-testid="record-approval-recall">
                {t('recordApprovals.recall')}
              </Button>
            )}
          </Space>
        }
      />
      <Modal
        title={dialog ? t(dialog === 'SUBMIT' ? 'recordApprovals.submit' : dialog === 'APPROVE' ? 'approvals.approve' : 'approvals.reject') : ''}
        open={dialog !== null}
        onCancel={() => setDialog(null)}
        onOk={() => void confirm()}
        okText={t('common.save')}
        cancelText={t('common.cancel')}
        confirmLoading={busy}
        okButtonProps={{ disabled: dialog === 'REJECT' && !comment.trim() }}
      >
        <Input.TextArea
          rows={3}
          maxLength={500}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          placeholder={t(dialog === 'REJECT' ? 'approvals.commentRequired' : 'approvals.commentOptional')}
          aria-label={t('approvals.comment')}
        />
      </Modal>
    </div>
  );
}

/** 列表行 / a list row */
type ListRow = RecordApprovalRequest & { recordName: string; canDecide: boolean };

const PATH = { LEAD: '/leads', ACCOUNT: '/accounts', DEAL: '/deals' } as const;
const STATUS_COLOR = { PENDING: 'gold', APPROVED: 'green', REJECTED: 'red', RECALLED: 'default' } as const;

/**
 * 审批页中的记录审批（#91）：待我审批（经理、管理员）与我提交的；可直接批准或驳回。
 * Record approvals on the approvals page (#91): pending for me (managers, admins) and my submissions; approve or
 * reject in place.
 */
export function RecordApprovalList() {
  const { message } = App.useApp();
  const perm = usePermissions();
  const canApprove = perm.role === 'MANAGER' || perm.role === 'ADMIN';
  const [scope, setScope] = useState<'pending' | 'mine'>(canApprove ? 'pending' : 'mine');
  const { data, loading, reload, pagination } = usePagedList<ListRow>('/api/record-approvals', { scope });
  const [deciding, setDeciding] = useState<{ row: ListRow; decision: 'APPROVE' | 'REJECT' } | null>(null);
  const [comment, setComment] = useState('');

  const decide = async () => {
    if (!deciding) return;
    try {
      await api(`/api/record-approvals/${deciding.row.id}/decide`, { method: 'POST', body: { decision: deciding.decision, ...(comment.trim() ? { comment: comment.trim() } : {}) } });
      message.success(t(deciding.decision === 'APPROVE' ? 'recordApprovals.approvedMsg' : 'recordApprovals.rejectedMsg'));
      setDeciding(null);
      setComment('');
      window.dispatchEvent(new Event(RECORD_APPROVAL_CHANGED));
      void reload();
    } catch (err) {
      message.error((err as Error).message);
    }
  };

  return (
    <Card size="small" title={t('recordApprovals.title')} style={{ marginBottom: 16 }} data-testid="record-approval-list">
      <Segmented
        style={{ marginBottom: 12 }}
        value={scope}
        onChange={(v) => setScope(v as 'pending' | 'mine')}
        options={[...(canApprove ? [{ value: 'pending', label: t('approvals.pending') }] : []), { value: 'mine', label: t('approvals.mine') }]}
      />
      <Table<ListRow>
        rowKey="id"
        size="small"
        loading={loading}
        dataSource={data.items}
        scroll={{ x: 'max-content' }}
        locale={{ emptyText: t('recordApprovals.empty') }}
        pagination={{ ...pagination, showTotal: (total) => t('common.total', { total }) }}
        columns={[
          {
            title: t('recordApprovals.record'),
            render: (_, r) => (
              <Space>
                <Tag>{t(`notifications.entity.${r.entity.toLowerCase()}` as MessageKey)}</Tag>
                <Link href={`${PATH[r.entity]}?id=${encodeURIComponent(r.recordId)}`}>{r.recordName}</Link>
              </Space>
            ),
          },
          { title: t('recordApprovals.process'), dataIndex: 'processName' },
          { title: t('approvals.submittedBy'), render: (_, r) => r.submittedBy.name },
          { title: t('approvals.submittedAt'), render: (_, r) => fmtDateTime(r.submittedAt) },
          { title: t('approvals.status'), render: (_, r) => <Tag color={STATUS_COLOR[r.status]}>{t(`recordApprovals.status.${r.status}` as MessageKey)}</Tag> },
          {
            title: t('common.actions'),
            render: (_, r) =>
              r.canDecide ? (
                <Space>
                  <Button size="small" type="primary" onClick={() => setDeciding({ row: r, decision: 'APPROVE' })}>
                    {t('approvals.approve')}
                  </Button>
                  <Button size="small" danger onClick={() => setDeciding({ row: r, decision: 'REJECT' })}>
                    {t('approvals.reject')}
                  </Button>
                </Space>
              ) : r.status === 'PENDING' && r.submittedBy.id === perm.meId ? (
                <Typography.Text type="secondary">{t('approvals.ownSubmission')}</Typography.Text>
              ) : null,
          },
        ]}
      />
      <Modal
        title={deciding ? `${t(deciding.decision === 'APPROVE' ? 'approvals.approve' : 'approvals.reject')} · ${deciding.row.recordName}` : ''}
        open={deciding !== null}
        onCancel={() => setDeciding(null)}
        onOk={() => void decide()}
        okText={t('common.save')}
        cancelText={t('common.cancel')}
        okButtonProps={{ disabled: deciding?.decision === 'REJECT' && !comment.trim() }}
      >
        <Input.TextArea
          rows={3}
          maxLength={500}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          placeholder={t(deciding?.decision === 'REJECT' ? 'approvals.commentRequired' : 'approvals.commentOptional')}
          aria-label={t('approvals.comment')}
        />
      </Modal>
    </Card>
  );
}
