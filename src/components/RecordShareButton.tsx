/**
 * 单条记录共享（#82）：详情中的“共享”按钮与对话框。能看到记录的人可以查看共享名单；能编辑记录的人可以添加、
 * 修改权限与取消共享；被共享人可以取消自己的共享。权限由服务端判断，这里只决定显示哪些操作。
 * Manual record sharing (#82): the "Share" button and dialog in record details. Anyone who can see the record sees
 * the list; editors add, change and remove shares; recipients may remove their own. The server enforces access; the
 * UI only decides which actions to show.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { App, Button, Modal, Popconfirm, Select, Space, Table, Typography } from 'antd';
import { ShareAltOutlined } from '@ant-design/icons';
import { useAuth } from './AuthProvider';
import { t } from '@/i18n';
import { api, ClientApiError } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { useOwners } from '@/lib/hooks';

/** 共享 / a share */
interface Share {
  id: string;
  access: 'READ' | 'READ_WRITE';
  createdAt: string;
  user: { id: string; name: string; email: string; isActive: boolean };
  sharedBy: { id: string; name: string } | null;
}

interface Props {
  entity: 'LEAD' | 'ACCOUNT' | 'DEAL';
  recordId: string;
}

const ACCESS = ['READ', 'READ_WRITE'] as const;

export function RecordShareButton({ entity, recordId }: Props) {
  const { message } = App.useApp();
  const { me } = useAuth();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<{ items: Share[]; canManage: boolean; ownerId: string | null; max: number } | null>(null);
  const [userId, setUserId] = useState<string>();
  const [access, setAccess] = useState<'READ' | 'READ_WRITE'>('READ');
  const [busy, setBusy] = useState(false);
  const users = useOwners();

  const load = useCallback(() => {
    api<{ items: Share[]; canManage: boolean; ownerId: string | null; max: number }>(`/api/record-shares?entity=${entity}&recordId=${recordId}`)
      .then(setData)
      .catch(() => setData(null));
  }, [entity, recordId]);
  useEffect(load, [load]);

  /** 服务端错误 → 提示 / server error → message */
  const fail = (err: unknown) => {
    const code = err instanceof ClientApiError ? err.details?.userId?.[0] : undefined;
    message.error(code ? t(`recordShares.error.${code}` as Parameters<typeof t>[0]) : (err as Error).message);
  };
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      message.success(ok);
      load();
      return true;
    } catch (err) {
      fail(err);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const shared = new Set(data?.items.map((s) => s.user.id));
  // 可选的用户：启用的、不是自己、不是负责人、未共享 / candidates: active, not me, not the owner, not yet shared
  const candidates = users.filter((u) => u.isActive !== false && u.id !== me?.id && u.id !== data?.ownerId && !shared.has(u.id));
  const count = data?.items.length ?? 0;

  return (
    <>
      <Button icon={<ShareAltOutlined />} onClick={() => setOpen(true)} data-testid="record-share">
        {count ? t('recordShares.buttonCount', { n: count }) : t('recordShares.button')}
      </Button>
      <Modal title={t('recordShares.title')} open={open} onCancel={() => setOpen(false)} footer={null} width={680} destroyOnHidden>
        <Typography.Paragraph type="secondary">{t('recordShares.hint')}</Typography.Paragraph>
        {data?.canManage && (
          <Space wrap style={{ marginBottom: 16 }} data-testid="record-share-add">
            <Select
              showSearch
              optionFilterProp="label"
              style={{ width: 240 }}
              placeholder={t('recordShares.user')}
              aria-label={t('recordShares.user')}
              value={userId}
              onChange={setUserId}
              options={candidates.map((u) => ({ value: u.id, label: u.name }))}
            />
            <Select style={{ width: 140 }} aria-label={t('recordShares.access')} value={access} onChange={setAccess} options={ACCESS.map((a) => ({ value: a, label: t(`recordShares.access.${a}`) }))} />
            <Button
              type="primary"
              disabled={!userId || count >= (data?.max ?? 0)}
              loading={busy}
              onClick={() =>
                void run(() => api('/api/record-shares', { method: 'POST', body: { entity, recordId, userId, access } }), t('recordShares.added')).then((ok) => {
                  if (ok) setUserId(undefined);
                })
              }
            >
              {t('recordShares.add')}
            </Button>
          </Space>
        )}
        <Table<Share>
          rowKey="id"
          size="small"
          dataSource={data?.items ?? []}
          pagination={false}
          locale={{ emptyText: t('recordShares.empty') }}
          columns={[
            { title: t('recordShares.user'), render: (_, s) => (s.user.isActive ? s.user.name : `${s.user.name}${t('recordShares.inactive')}`) },
            {
              title: t('recordShares.access'),
              render: (_, s) =>
                data?.canManage ? (
                  <Select
                    size="small"
                    style={{ width: 120 }}
                    aria-label={`${t('recordShares.access')} ${s.user.name}`}
                    value={s.access}
                    onChange={(v) => void run(() => api(`/api/record-shares/${s.id}`, { method: 'PATCH', body: { access: v } }), t('common.saved'))}
                    options={ACCESS.map((a) => ({ value: a, label: t(`recordShares.access.${a}`) }))}
                  />
                ) : (
                  t(`recordShares.access.${s.access}`)
                ),
            },
            { title: t('recordShares.sharedBy'), render: (_, s) => s.sharedBy?.name ?? '—' },
            { title: t('recordShares.sharedAt'), render: (_, s) => fmtDateTime(s.createdAt) },
            {
              title: t('common.actions'),
              render: (_, s) =>
                data?.canManage || s.user.id === me?.id ? (
                  <Popconfirm title={t('recordShares.confirmRemove', { name: s.user.name })} onConfirm={() => void run(() => api(`/api/record-shares/${s.id}`, { method: 'DELETE' }), t('recordShares.removed'))}>
                    <Button type="link" size="small" danger aria-label={`${t('recordShares.remove')} ${s.user.name}`}>
                      {t('recordShares.remove')}
                    </Button>
                  </Popconfirm>
                ) : null,
            },
          ]}
        />
      </Modal>
    </>
  );
}
