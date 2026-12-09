/**
 * 我关注的记录（#89）：按对象筛选，点击名称打开记录，可取消关注。只列出当前仍能看到的记录。
 * Records I follow (#89): filter by type, open a record by its name, unfollow. Only records still visible are listed.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { App, Button, Card, Popconfirm, Segmented, Table, Tag, Typography } from 'antd';
import { t, type MessageKey } from '@/i18n';
import { api } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';

type Entity = 'LEAD' | 'ACCOUNT' | 'DEAL';

/** 关注的记录 / a followed record */
interface Followed {
  entity: Entity;
  recordId: string;
  name: string;
  followedAt: string;
}

const PATH: Record<Entity, string> = { LEAD: '/leads', ACCOUNT: '/accounts', DEAL: '/deals' };
const COLOR: Record<Entity, string> = { LEAD: 'blue', ACCOUNT: 'green', DEAL: 'gold' };
const label = (e: Entity) => t(`notifications.entity.${e.toLowerCase()}` as MessageKey);

export default function FollowingPage() {
  const { message } = App.useApp();
  const [entity, setEntity] = useState<Entity | 'ALL'>('ALL');
  const [items, setItems] = useState<Followed[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setItems((await api<{ items: Followed[] }>(`/api/follows${entity === 'ALL' ? '' : `?entity=${entity}`}`)).items);
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [entity, message]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const unfollow = async (r: Followed) => {
    try {
      await api(`/api/follows?entity=${r.entity}&recordId=${encodeURIComponent(r.recordId)}`, { method: 'DELETE' });
      message.success(t('follow.unfollowed'));
      void load();
    } catch (err) {
      message.error((err as Error).message);
    }
  };

  return (
    <Card title={t('following.title')}>
      <Typography.Paragraph type="secondary">{t('following.hint')}</Typography.Paragraph>
      <Segmented
        style={{ marginBottom: 16 }}
        value={entity}
        onChange={(v) => setEntity(v as Entity | 'ALL')}
        options={[{ value: 'ALL', label: t('following.all') }, ...(['LEAD', 'ACCOUNT', 'DEAL'] as const).map((e) => ({ value: e, label: label(e) }))]}
      />
      <Table<Followed>
        data-testid="following-table"
        rowKey={(r) => `${r.entity}:${r.recordId}`}
        loading={loading}
        dataSource={items}
        pagination={{ pageSize: 20, hideOnSinglePage: true }}
        locale={{ emptyText: t('following.empty') }}
        scroll={{ x: 'max-content' }}
        columns={[
          { title: t('following.entity'), dataIndex: 'entity', render: (e: Entity) => <Tag color={COLOR[e]}>{label(e)}</Tag> },
          { title: t('following.name'), dataIndex: 'name', render: (name: string, r) => <Link href={`${PATH[r.entity]}?id=${encodeURIComponent(r.recordId)}`}>{name}</Link> },
          { title: t('following.followedAt'), dataIndex: 'followedAt', render: (v: string) => fmtDateTime(v) },
          {
            title: t('common.actions'),
            key: 'actions',
            render: (_, r) => (
              <Popconfirm title={t('following.unfollow')} onConfirm={() => unfollow(r)}>
                <Button type="link" size="small">
                  {t('following.unfollow')}
                </Button>
              </Popconfirm>
            ),
          },
        ]}
      />
    </Card>
  );
}
