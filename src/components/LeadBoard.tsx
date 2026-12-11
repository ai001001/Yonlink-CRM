/**
 * 线索看板（#92）：按状态分列，拖动卡片或“移动到”改变状态；“已转化”只能通过转化流程进入，已转化的线索不能移动。
 * 停用的状态没有线索时不显示该列。修改由服务端检查（权限、流程蓝图、锁定与审批），被拒时卡片恢复并提示原因。
 * Lead board (#92): columns per status; drag a card or use "Move to" to change the status. "Converted" is entered only
 * by conversion and converted leads cannot move. Inactive statuses without leads are hidden. The server checks the
 * change (permissions, blueprints, locks and approvals); refused moves are restored with the reason.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { App, Button, Spin, Typography } from 'antd';
import { t, tEnum } from '@/i18n';
import { api, qs } from '@/lib/api';
import { fmtDate } from '@/lib/format';
import { pickValues } from '@/lib/picklists';
import { usePermissions } from './AuthProvider';
import { StatusBoard, type StatusColumn } from './StatusBoard';

/** 看板卡片需要的线索字段（接口返回的与列表相同）/ lead fields the cards need (the API returns the list shape) */
export interface BoardLead {
  id: string;
  name: string;
  company: string | null;
  status: string;
  source: string | null;
  createdAt: string;
  ownerId: string | null;
  owner: { id: string; name: string } | null;
}
type Lead = BoardLead;

const STATUSES = ['NEW', 'CONTACTED', 'QUALIFIED', 'UNQUALIFIED', 'CONVERTED'] as const;
const COLOR: Record<string, string> = { NEW: '#1677ff', CONTACTED: '#13a8a8', QUALIFIED: '#52c41a', UNQUALIFIED: '#8c8c8c', CONVERTED: '#722ed1' };

interface Props {
  q?: string;
  source?: string;
  /** 变化时重新加载 / reload when it changes */
  version: number;
  onOpen: (lead: Lead) => void;
  /** 状态变化后（刷新列表）/ after a status change (refresh the list) */
  onChanged: () => void;
}

export function LeadBoard({ q, source, version, onOpen, onChanged }: Props) {
  const { message } = App.useApp();
  const perm = usePermissions();
  const [columns, setColumns] = useState<StatusColumn<Lead>[] | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ columns: { status: string; count: number; items: Lead[]; hasMore: boolean }[] }>(`/api/leads/board${qs({ q, source })}`);
      const active = new Set(pickValues('leadStatus', [...STATUSES], 'active'));
      setColumns(
        r.columns
          .filter((c) => active.has(c.status) || c.status === 'CONVERTED' || c.count > 0)
          .map((c) => ({ key: c.status, label: tEnum('leadStatus', c.status), color: COLOR[c.status] ?? '#8c8c8c', count: c.count, items: c.items, hasMore: c.hasMore, acceptsDrop: c.status !== 'CONVERTED' && active.has(c.status) })),
      );
    } catch (err) {
      message.error((err as Error).message);
    }
  }, [q, source, message]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load, version]);

  if (!columns) return <Spin />;
  return (
    <>
      <Typography.Paragraph type="secondary">{t('boards.leadHint')}</Typography.Paragraph>
      <StatusBoard<Lead>
        testId="lead"
        columns={columns}
        nameOf={(l) => l.name}
        keyOf={(l) => l.status}
        canMove={(l) => l.status !== 'CONVERTED' && perm.canEdit(l, 'LEAD')}
        onMove={async (lead, to) => {
          try {
            await api(`/api/leads/${lead.id}`, { method: 'PATCH', body: { status: to } });
            message.success(t('boards.moved', { name: lead.name, status: tEnum('leadStatus', to) }));
            return true;
          } catch (err) {
            message.error((err as Error).message);
            throw err;
          } finally {
            void load();
            onChanged();
          }
        }}
        renderCard={(l) => (
          <>
            <Button type="link" size="small" style={{ padding: 0, fontWeight: 500 }} onClick={() => onOpen(l)}>
              {l.name}
            </Button>
            {l.company && (
              <div>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {l.company}
                </Typography.Text>
              </div>
            )}
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {l.source ? tEnum('leadSource', l.source) : ''} {fmtDate(l.createdAt?.slice(0, 10))} {l.owner?.name ?? t('common.unassigned')}
            </Typography.Text>
          </>
        )}
      />
    </>
  );
}
