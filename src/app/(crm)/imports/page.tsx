/**
 * 导入记录页（设置 › 导入记录，需 record.create）：列出导入批次（对象、文件、各项数量、导入人、时间、是否已撤销），
 * 7 天内可撤销新建的记录（放入回收站；联系人直接删除）。能管理用户的角色看到全组织的记录。
 * Import history (Setup › Import history, record.create): batches with entity, file, counts, importer, time and undo
 * state; created records can be undone within 7 days (into the recycle bin; contacts are deleted). User managers see
 * the organization's.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { App, Button, Card, Popconfirm, Table, Tag, Typography } from 'antd';
import { t, type MessageKey } from '@/i18n';
import { api } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';

/** 对象名称 / entity names */
const ENTITY_LABEL: Record<Batch['entity'], MessageKey> = { leads: 'nav.leads', accounts: 'nav.accounts', contacts: 'nav.contacts', deals: 'nav.deals' };

interface Batch {
  id: string;
  entity: 'leads' | 'accounts' | 'contacts' | 'deals';
  fileName: string | null;
  duplicatePolicy: 'skip' | 'create' | 'update';
  total: number;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  undoneAt: string | null;
  undoneCount: number | null;
  createdAt: string;
  canUndo: boolean;
  user: { id: string; name: string };
}

export default function ImportsPage() {
  const { message } = App.useApp();
  const [items, setItems] = useState<Batch[] | null>(null);
  const [days, setDays] = useState(7);
  const load = useCallback(() => {
    api<{ items: Batch[]; undoDays: number }>('/api/imports')
      .then((r) => {
        setItems(r.items);
        setDays(r.undoDays);
      })
      .catch((err: unknown) => message.error((err as Error).message));
  }, [message]);
  useEffect(load, [load]);

  const undo = async (b: Batch) => {
    try {
      const r = await api<{ removed: number; skipped: Record<string, number> }>(`/api/imports/${b.id}/undo`, { method: 'POST' });
      const skipped = Object.values(r.skipped).reduce((n, x) => n + x, 0);
      // 联系人没有回收站，提示为“删除” / contacts have no recycle bin, so the message says "deleted"
      const c = b.entity === 'contacts';
      message.success(skipped ? t(c ? 'imports.undoneContactsSkipped' : 'imports.undoneSkipped', { n: r.removed, m: skipped }) : t(c ? 'imports.undoneContacts' : 'imports.undone', { n: r.removed }));
      load();
    } catch (err) {
      message.error((err as Error).message);
    }
  };

  return (
    <Card title={t('imports.title')}>
      <Typography.Paragraph type="secondary">{t('imports.hint', { days })}</Typography.Paragraph>
      <Table<Batch>
        rowKey="id"
        size="small"
        loading={items === null}
        dataSource={items ?? []}
        scroll={{ x: 'max-content' }}
        locale={{ emptyText: t('imports.empty') }}
        columns={[
          { title: t('imports.time'), dataIndex: 'createdAt', render: fmtDateTime },
          { title: t('imports.entity'), render: (_, b) => t(ENTITY_LABEL[b.entity]) },
          { title: t('imports.file'), render: (_, b) => b.fileName ?? '—' },
          { title: t('imports.user'), render: (_, b) => b.user.name },
          { title: t('imports.total'), dataIndex: 'total' },
          { title: t('imports.created'), dataIndex: 'created' },
          { title: t('imports.updated'), dataIndex: 'updated' },
          { title: t('imports.skipped'), dataIndex: 'skipped' },
          { title: t('imports.failed'), dataIndex: 'failed' },
          {
            title: t('imports.state'),
            render: (_, b) =>
              b.undoneAt ? (
                <Tag>{t('imports.undoneAt', { time: fmtDateTime(b.undoneAt), n: b.undoneCount ?? 0 })}</Tag>
              ) : b.canUndo ? (
                <Popconfirm title={t(b.entity === 'contacts' ? 'imports.confirmUndoContacts' : 'imports.confirmUndo', { n: b.created })} onConfirm={() => void undo(b)}>
                  <Button size="small" danger data-testid="import-undo">
                    {t('imports.undo')}
                  </Button>
                </Popconfirm>
              ) : (
                <Typography.Text type="secondary">{b.created ? t('imports.expired') : '—'}</Typography.Text>
              ),
          },
        ]}
      />
    </Card>
  );
}
