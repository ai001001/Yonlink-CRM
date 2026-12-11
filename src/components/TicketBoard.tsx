/**
 * 服务工单看板（#92）：按状态分列，拖动卡片或“移动到”改变状态；移到“已解决”“已关闭”而工单还没有解决方案时，
 * 先填写解决方案再保存（取消则卡片回到原列）。卡片显示优先级、截止时间（逾期标红）与负责人。
 * Ticket board (#92): columns per status; drag a card or use "Move to" to change the status. Moving to "Resolved" or
 * "Closed" without a resolution asks for one first (cancelling puts the card back). Cards show the priority, the due
 * time (red when overdue) and the owner.
 */
'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { App, Button, Input, Modal, Spin, Tag, Typography } from 'antd';
import { t, tEnum } from '@/i18n';
import { api, qs } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { usePermissions } from './AuthProvider';
import { StatusBoard, type StatusColumn } from './StatusBoard';

/** 看板卡片需要的工单字段 / ticket fields the cards need */
export interface BoardTicket {
  id: string;
  ticketNumber: string;
  subject: string;
  status: string;
  priority: string;
  dueAt: string | null;
  overdue: boolean;
  resolution: string | null;
  ownerId: string | null;
  owner: { id: string; name: string } | null;
  account: { id: string; name: string };
}

const COLOR: Record<string, string> = { OPEN: '#1677ff', IN_PROGRESS: '#fa8c16', WAITING_CUSTOMER: '#13a8a8', RESOLVED: '#52c41a', CLOSED: '#8c8c8c' };
const PRIORITY_COLOR: Record<string, string> = { LOW: 'default', MEDIUM: 'blue', HIGH: 'orange', URGENT: 'red' };
const DONE = ['RESOLVED', 'CLOSED'];

interface Props {
  q?: string;
  priority?: string;
  ownerId?: string;
  version: number;
  onOpen: (ticket: BoardTicket) => void;
  onChanged: () => void;
  /** 服务端错误的提示文字（与列表一致）/ message for server errors (as on the list) */
  errorText: (err: unknown) => string;
}

export function TicketBoard({ q, priority, ownerId, version, onOpen, onChanged, errorText }: Props) {
  const { message } = App.useApp();
  const perm = usePermissions();
  const [columns, setColumns] = useState<StatusColumn<BoardTicket>[] | null>(null);
  const [asking, setAsking] = useState<{ ticket: BoardTicket; to: string } | null>(null);
  const [resolution, setResolution] = useState('');
  // 等待填写解决方案的移动 / the move waiting for a resolution
  const pending = useRef<((v: boolean) => void) | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ columns: { status: string; count: number; items: BoardTicket[]; hasMore: boolean }[] }>(`/api/tickets/board${qs({ q, priority, ownerId })}`);
      setColumns(r.columns.map((c) => ({ key: c.status, label: tEnum('ticketStatus', c.status), color: COLOR[c.status] ?? '#8c8c8c', count: c.count, items: c.items, hasMore: c.hasMore, acceptsDrop: true })));
    } catch (err) {
      message.error((err as Error).message);
    }
  }, [q, priority, ownerId, message]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load, version]);

  /** 保存状态（可带解决方案）/ save the status (with a resolution) */
  const save = async (ticket: BoardTicket, to: string, extra: object = {}) => {
    try {
      await api(`/api/tickets/${ticket.id}`, { method: 'PATCH', body: { status: to, ...extra } });
      message.success(t('boards.moved', { name: ticket.ticketNumber, status: tEnum('ticketStatus', to) }));
      return true;
    } catch (err) {
      message.error(errorText(err));
      throw err;
    } finally {
      void load();
      onChanged();
    }
  };

  const onMove = async (ticket: BoardTicket, to: string) => {
    if (!DONE.includes(to) || ticket.resolution) return save(ticket, to);
    // 先填写解决方案 / ask for the resolution first
    setResolution('');
    setAsking({ ticket, to });
    const ok = await new Promise<boolean>((resolve) => {
      pending.current = resolve;
    });
    return ok;
  };

  const finish = (ok: boolean) => {
    pending.current?.(ok);
    pending.current = null;
    setAsking(null);
  };

  if (!columns) return <Spin />;
  return (
    <>
      <Typography.Paragraph type="secondary">{t('boards.ticketHint')}</Typography.Paragraph>
      <StatusBoard<BoardTicket>
        testId="ticket"
        columns={columns}
        nameOf={(tk) => `${tk.ticketNumber} ${tk.subject}`}
        keyOf={(tk) => tk.status}
        canMove={(tk) => perm.canEdit(tk)}
        onMove={onMove}
        renderCard={(tk) => (
          <>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {tk.ticketNumber}
            </Typography.Text>
            <div>
              <Button type="link" size="small" style={{ padding: 0, fontWeight: 500, whiteSpace: 'normal', textAlign: 'left', height: 'auto' }} onClick={() => onOpen(tk)}>
                {tk.subject}
              </Button>
            </div>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {tk.account.name}
            </Typography.Text>
            <div style={{ marginTop: 4 }}>
              <Tag color={PRIORITY_COLOR[tk.priority]}>{tEnum('ticketPriority', tk.priority)}</Tag>
              {tk.dueAt && (
                <Typography.Text type={tk.overdue ? 'danger' : 'secondary'} style={{ fontSize: 12 }} data-testid={tk.overdue ? 'ticket-card-overdue' : undefined}>
                  {fmtDateTime(tk.dueAt)}
                </Typography.Text>
              )}
            </div>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {tk.owner?.name ?? t('common.unassigned')}
            </Typography.Text>
          </>
        )}
      />
      <Modal
        title={asking ? `${tEnum('ticketStatus', asking.to)} · ${asking.ticket.ticketNumber}` : ''}
        open={asking !== null}
        onCancel={() => finish(false)}
        okText={t('common.save')}
        cancelText={t('common.cancel')}
        okButtonProps={{ disabled: !resolution.trim() }}
        onOk={async () => {
          if (!asking) return;
          try {
            await save(asking.ticket, asking.to, { resolution });
            finish(true);
          } catch {
            finish(false);
          }
        }}
      >
        <Typography.Paragraph type="secondary">{t('tickets.resolutionHint')}</Typography.Paragraph>
        <Input.TextArea aria-label={t('tickets.resolution')} rows={5} maxLength={10000} value={resolution} onChange={(e) => setResolution(e.target.value)} />
      </Modal>
    </>
  );
}
