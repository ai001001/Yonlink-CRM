/**
 * 商机销售团队与业绩拆分（#102）的界面：商机详情中的“销售团队”页签（查看、编辑成员、角色与拆分比例），以及商机页的
 * “业绩拆分”统计对话框。
 * UI for deal teams and revenue splits (#102): the "Sales team" tab in deal details (view and edit members, roles and
 * splits) and the "Revenue splits" statistics dialog on the deals page.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, DatePicker, Empty, InputNumber, Modal, Select, Space, Table, Tag, Typography } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import { t, tEnum } from '@/i18n';
import { api } from '@/lib/api';
import { fmtMoney } from '@/lib/format';
import { useOwners } from '@/lib/hooks';

const ROLES = ['SALES', 'PRESALES', 'ENGINEER', 'EXECUTIVE', 'OTHER'] as const;
const CURRENCIES = ['CNY', 'USD', 'EUR', 'HKD', 'JPY'];

interface Member {
  userId: string;
  name: string;
  isActive: boolean;
  role: string;
  splitPercent: string;
}
interface Team {
  owner: { id: string; name: string; splitPercent: string } | null;
  members: Member[];
  totalPercent: string;
}
type Draft = { userId?: string; role: string; splitPercent: number };

/**
 * 商机详情的销售团队页签。
 * The sales team tab in deal details.
 */
export function DealTeamPanel({ deal, editable }: { deal: { id: string; ownerId: string | null; updatedAt?: string }; editable: boolean }) {
  const { message } = App.useApp();
  const owners = useOwners();
  const [team, setTeam] = useState<Team | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Draft[]>([]);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    api<Team>(`/api/deals/${deal.id}/team`)
      .then((r) => (setTeam(r), setError(null)))
      .catch((err: Error) => setError(err.message));
  }, [deal.id]);
  useEffect(load, [load, deal.updatedAt]);

  const total = draft.reduce((n, d) => n + (d.splitPercent || 0), 0);
  const save = async () => {
    setSaving(true);
    try {
      const r = await api<Team>(`/api/deals/${deal.id}/team`, { method: 'PUT', body: { members: draft.filter((d) => d.userId).map((d) => ({ userId: d.userId, role: d.role, splitPercent: String(d.splitPercent ?? 0) })) } });
      setTeam(r);
      setEditing(false);
      message.success(t('common.saved'));
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  if (error) return <Alert type="error" title={error} />;
  if (!team) return null;
  const rows = [...(team.owner ? [{ userId: team.owner.id, name: team.owner.name, isActive: true, role: 'OWNER', splitPercent: team.owner.splitPercent }] : []), ...team.members];
  // 已选成员与负责人不能重复选择 / chosen members and the owner cannot be picked again
  const taken = new Set([deal.ownerId, ...draft.map((d) => d.userId)]);

  return (
    <div data-testid="deal-team">
      <Typography.Paragraph type="secondary">{t('dealTeam.hint')}</Typography.Paragraph>
      <Table
        size="small"
        rowKey="userId"
        pagination={false}
        dataSource={rows}
        locale={{ emptyText: t('dealTeam.empty') }}
        columns={[
          {
            title: t('dealTeam.member'),
            render: (_, r) => (
              <Space>
                {r.name}
                {!r.isActive && <Tag>{t('users.inactive')}</Tag>}
              </Space>
            ),
          },
          { title: t('dealTeam.role'), render: (_, r) => (r.role === 'OWNER' ? <Tag color="blue">{t('dealTeam.owner')}</Tag> : tEnum('dealTeamRole', r.role)) },
          { title: t('dealTeam.split'), render: (_, r) => `${Number(r.splitPercent)}%` },
        ]}
      />
      {editable && (
        <Button
          style={{ marginTop: 8 }}
          onClick={() => {
            setDraft(team.members.map((m) => ({ userId: m.userId, role: m.role, splitPercent: Number(m.splitPercent) })));
            setEditing(true);
          }}
          data-testid="deal-team-edit"
        >
          {t('dealTeam.edit')}
        </Button>
      )}
      <Modal title={t('dealTeam.edit')} open={editing} onCancel={() => setEditing(false)} onOk={() => void save()} okText={t('common.save')} okButtonProps={{ disabled: total > 100 || draft.some((d) => !d.userId) }} confirmLoading={saving} width={640} destroyOnHidden>
        <Space orientation="vertical" style={{ width: '100%' }}>
          {draft.map((d, i) => (
            <Space key={i} wrap>
              <Select
                aria-label={`${t('dealTeam.member')} ${i + 1}`}
                style={{ width: 180 }}
                showSearch={{ optionFilterProp: 'label' }}
                value={d.userId}
                onChange={(v: string) => setDraft((list) => list.map((x, j) => (j === i ? { ...x, userId: v } : x)))}
                options={owners.filter((u) => u.isActive !== false && (u.id === d.userId || !taken.has(u.id))).map((u) => ({ value: u.id, label: u.name }))}
              />
              <Select aria-label={`${t('dealTeam.role')} ${i + 1}`} style={{ width: 140 }} value={d.role} onChange={(v: string) => setDraft((list) => list.map((x, j) => (j === i ? { ...x, role: v } : x)))} options={ROLES.map((r) => ({ value: r, label: tEnum('dealTeamRole', r) }))} />
              <InputNumber aria-label={`${t('dealTeam.split')} ${i + 1}`} min={0} max={100} precision={2} addonAfter="%" value={d.splitPercent} onChange={(v) => setDraft((list) => list.map((x, j) => (j === i ? { ...x, splitPercent: v ?? 0 } : x)))} />
              <Button icon={<DeleteOutlined />} aria-label={`${t('common.delete')} ${i + 1}`} onClick={() => setDraft((list) => list.filter((_, j) => j !== i))} />
            </Space>
          ))}
          <Button icon={<PlusOutlined />} disabled={draft.length >= 10} onClick={() => setDraft((list) => [...list, { role: 'SALES', splitPercent: 0 }])} data-testid="deal-team-add">
            {t('dealTeam.add')}
          </Button>
          <Typography.Text type={total > 100 ? 'danger' : 'secondary'} data-testid="deal-team-owner-share">
            {total > 100 ? t('dealTeam.overLimit') : t('dealTeam.ownerShare', { percent: Math.round((100 - total) * 100) / 100 })}
          </Typography.Text>
        </Space>
      </Modal>
    </div>
  );
}

interface SplitStats {
  period: string;
  currency: string;
  rows: { userId: string | null; name: string | null; won: string; wonDeals: number; open: string; openDeals: number }[];
}

/**
 * 业绩拆分统计对话框。
 * The revenue split statistics dialog.
 */
export function SplitsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [month, setMonth] = useState<Dayjs>(dayjs());
  const [currency, setCurrency] = useState('CNY');
  const [stats, setStats] = useState<SplitStats | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    api<SplitStats>(`/api/deals/splits?period=${month.format('YYYY-MM')}&currency=${currency}`)
      .then((r) => alive && (setStats(r), setError(null)))
      .catch((err: Error) => alive && setError(err.message));
    return () => {
      alive = false;
    };
  }, [open, month, currency]);

  return (
    <Modal title={t('dealTeam.splitsTitle')} open={open} onCancel={onClose} footer={null} width={760} destroyOnHidden>
      <Typography.Paragraph type="secondary">{t('dealTeam.splitsHint')}</Typography.Paragraph>
      <Space style={{ marginBottom: 12 }}>
        <DatePicker picker="month" aria-label={t('dealTeam.period')} allowClear={false} value={month} onChange={(v) => v && setMonth(v)} />
        <Select aria-label={t('deals.currency')} style={{ width: 100 }} value={currency} onChange={setCurrency} options={CURRENCIES.map((c) => ({ value: c, label: c }))} />
      </Space>
      {error && <Alert type="error" title={error} />}
      {stats && stats.rows.length === 0 && <Empty description={t('dealTeam.splitsEmpty')} />}
      {stats && stats.rows.length > 0 && (
        <Table
          size="small"
          rowKey={(r) => r.userId ?? 'none'}
          pagination={false}
          dataSource={stats.rows}
          data-testid="deal-splits"
          columns={[
            { title: t('dealTeam.member'), render: (_, r) => r.name ?? t('common.unassigned') },
            { title: t('dealTeam.won'), render: (_, r) => fmtMoney(r.won, stats.currency) },
            { title: t('dealTeam.wonDeals'), dataIndex: 'wonDeals' },
            { title: t('dealTeam.open'), render: (_, r) => fmtMoney(r.open, stats.currency) },
            { title: t('dealTeam.openDeals'), dataIndex: 'openDeals' },
          ]}
        />
      )}
    </Modal>
  );
}
