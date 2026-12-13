/**
 * 最近访问与收藏（#95）：详情中的收藏按钮（打开详情时同时记录一次访问），以及顶部栏的“最近与收藏”弹出层。
 * Recently viewed and favorites (#95): the star button in details (opening a detail also records a view) and the
 * header's "Recent and favorites" popover.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { App, Button, Empty, List, Popover, Tabs, Tag, Tooltip, Typography } from 'antd';
import { HistoryOutlined, StarFilled, StarOutlined } from '@ant-design/icons';
import { t, type MessageKey } from '@/i18n';
import { api } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { OPEN_RECORD } from '@/lib/notifications';

type Entity = 'LEAD' | 'ACCOUNT' | 'CONTACT' | 'DEAL';
/** 收藏变化后触发，弹出层据此刷新 / fired after favorite changes so the popover reloads */
const QUICK_ACCESS_CHANGED = 'yonlink:quick-access-changed';
const PATH: Record<Entity, string> = { LEAD: '/leads', ACCOUNT: '/accounts', CONTACT: '/contacts', DEAL: '/deals' };
const COLOR: Record<Entity, string> = { LEAD: 'blue', ACCOUNT: 'green', CONTACT: 'cyan', DEAL: 'gold' };

/**
 * 详情中的收藏按钮；挂载时记录一次访问。
 * The star button in details; records a view when mounted.
 */
export function FavoriteButton({ entity, recordId }: { entity: Entity; recordId: string }) {
  const { message } = App.useApp();
  const key = `${entity}:${recordId}`;
  const [state, setState] = useState<{ key: string; favorite: boolean } | null>(null);
  const query = `entity=${entity}&recordId=${encodeURIComponent(recordId)}`;

  useEffect(() => {
    let alive = true;
    // 记录访问（失败不影响详情）/ record the view (failures do not affect the detail)
    void api('/api/recent', { method: 'POST', body: { entity, recordId } })
      .then(() => window.dispatchEvent(new Event(QUICK_ACCESS_CHANGED)))
      .catch(() => undefined);
    api<{ favorite: boolean }>(`/api/favorites/status?${query}`)
      .then((r) => alive && setState({ key, favorite: r.favorite }))
      .catch(() => alive && setState(null));
    return () => {
      alive = false;
    };
  }, [key, entity, recordId, query]);

  const current = state?.key === key ? state.favorite : null;
  if (current === null) return null;
  const toggle = async () => {
    try {
      if (current) await api(`/api/favorites?${query}`, { method: 'DELETE' });
      else await api('/api/favorites', { method: 'POST', body: { entity, recordId } });
      setState({ key, favorite: !current });
      message.success(t(current ? 'quickAccess.unstarred' : 'quickAccess.starred'));
      window.dispatchEvent(new Event(QUICK_ACCESS_CHANGED));
    } catch (err) {
      message.error((err as Error).message);
    }
  };
  return (
    <Tooltip title={t(current ? 'quickAccess.unstar' : 'quickAccess.star')}>
      <Button size="small" data-testid="record-favorite" aria-pressed={current} aria-label={t(current ? 'quickAccess.unstar' : 'quickAccess.star')} icon={current ? <StarFilled style={{ color: '#fadb14' }} /> : <StarOutlined />} onClick={() => void toggle()} style={{ marginLeft: 8 }} />
    </Tooltip>
  );
}

/** 列表项 / an entry */
interface Item {
  entity: Entity;
  recordId: string;
  name: string;
  viewedAt?: string;
  createdAt?: string;
}

/**
 * 顶部栏的“最近与收藏”。
 * The header's "Recent and favorites".
 */
export function QuickAccess() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [recent, setRecent] = useState<Item[]>([]);
  const [favorites, setFavorites] = useState<Item[]>([]);

  const load = useCallback(() => {
    void api<{ items: Item[] }>('/api/recent?limit=20')
      .then((r) => setRecent(r.items))
      .catch(() => setRecent([]));
    void api<{ items: Item[] }>('/api/favorites?limit=50')
      .then((r) => setFavorites(r.items))
      .catch(() => setFavorites([]));
  }, []);
  useEffect(() => {
    if (!open) return;
    load();
    window.addEventListener(QUICK_ACCESS_CHANGED, load);
    return () => window.removeEventListener(QUICK_ACCESS_CHANGED, load);
  }, [open, load]);

  const list = (items: Item[], empty: MessageKey, time: (i: Item) => string | undefined) => (
    <List
      size="small"
      dataSource={items}
      locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t(empty)} /> }}
      style={{ maxHeight: 360, overflowY: 'auto' }}
      renderItem={(i) => (
        <List.Item>
          <Link
            href={`${PATH[i.entity]}?id=${encodeURIComponent(i.recordId)}`}
            onClick={(e) => {
              setOpen(false);
              // 已在目标列表页时直接打开详情（页面不会重新读取地址中的 id）/ already on the list page: open the detail directly (the page does not re-read ?id=)
              if ((pathname.replace(/\/$/, '') || '/') === PATH[i.entity]) {
                e.preventDefault();
                window.dispatchEvent(new CustomEvent(OPEN_RECORD, { detail: { path: PATH[i.entity], id: i.recordId } }));
              }
            }}
            style={{ display: 'flex', gap: 8, alignItems: 'center', width: '100%' }}>
            <Tag color={COLOR[i.entity]} style={{ marginInlineEnd: 0 }}>
              {t(`quickAccess.entity.${i.entity}` as MessageKey)}
            </Tag>
            <Typography.Text ellipsis style={{ flex: 1 }}>
              {i.name}
            </Typography.Text>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {fmtDateTime(time(i))}
            </Typography.Text>
          </Link>
        </List.Item>
      )}
    />
  );

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger="click"
      placement="bottomRight"
      content={
        <div style={{ width: 360 }} data-testid="quick-access">
          <Tabs
            size="small"
            items={[
              { key: 'recent', label: t('quickAccess.recent'), children: list(recent, 'quickAccess.noRecent', (i) => i.viewedAt) },
              { key: 'favorites', label: t('quickAccess.favorites'), children: list(favorites, 'quickAccess.noFavorites', (i) => i.createdAt) },
            ]}
          />
        </div>
      }
    >
      <Tooltip title={t('quickAccess.title')}>
        <Button type="text" icon={<HistoryOutlined />} aria-label={t('quickAccess.title')} data-testid="quick-access-open" />
      </Tooltip>
    </Popover>
  );
}
