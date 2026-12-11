/**
 * 按状态分列的通用看板（#92，线索与服务工单使用）：拖动卡片（或卡片上的“移动到”）改变状态；先在界面上移动，
 * 服务端拒绝时恢复并提示，完成后由调用方刷新以更新数量。
 * Generic status board (#92, used by leads and tickets): drag a card (or use its "Move to" select) to change the
 * status; the card moves optimistically, is restored when the server refuses, and the caller reloads for counts.
 */
'use client';

import { useState, type DragEvent, type ReactNode } from 'react';
import { Card, Empty, Select, Space, Tag, Typography } from 'antd';
import { t } from '@/i18n';

/** 看板列 / a board column */
export interface StatusColumn<T> {
  key: string;
  label: string;
  color: string;
  count: number;
  items: T[];
  hasMore: boolean;
  /** 能否把卡片移入（如“已转化”只能由转化流程进入）/ whether cards may be moved in (e.g. "Converted" only via conversion) */
  acceptsDrop: boolean;
}

interface Props<T extends { id: string }> {
  columns: StatusColumn<T>[];
  /** 卡片名称（无障碍标签与“移动到”）/ card name (accessible label and "Move to") */
  nameOf: (item: T) => string;
  /** 卡片当前所在列 / the card's column */
  keyOf: (item: T) => string;
  /** 当前用户能否移动该卡片 / whether the user may move the card */
  canMove: (item: T) => boolean;
  /** 卡片内容 / card body */
  renderCard: (item: T) => ReactNode;
  /** 移动；返回 false 表示取消（如未填写必需内容），抛出错误表示服务端拒绝 / move; false cancels, throwing means refused */
  onMove: (item: T, to: string) => Promise<boolean>;
  /** 测试标识前缀 / test id prefix */
  testId: string;
}

export function StatusBoard<T extends { id: string }>({ columns: initial, nameOf, keyOf, canMove, renderCard, onMove, testId }: Props<T>) {
  const [moved, setMoved] = useState<{ base: StatusColumn<T>[]; columns: StatusColumn<T>[] } | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);
  // 调用方重新加载后以新数据为准 / fresh data from the caller wins
  const columns = moved && moved.base === initial ? moved.columns : initial;

  const move = async (item: T, to: string) => {
    const from = keyOf(item);
    if (from === to || !columns.find((c) => c.key === to)?.acceptsDrop) return;
    const optimistic = columns.map((c) =>
      c.key === from ? { ...c, count: c.count - 1, items: c.items.filter((x) => x.id !== item.id) } : c.key === to ? { ...c, count: c.count + 1, items: [item, ...c.items] } : c,
    );
    setMoved({ base: initial, columns: optimistic });
    try {
      if (!(await onMove(item, to))) setMoved(null);
    } catch {
      // 调用方已提示错误 / the caller has shown the error
      setMoved(null);
    }
  };

  const onDrop = (e: DragEvent, to: string) => {
    e.preventDefault();
    setDragOver(null);
    const id = e.dataTransfer.getData('text/plain');
    const item = columns.flatMap((c) => c.items).find((x) => x.id === id);
    if (item) void move(item, to);
  };

  return (
    <div style={{ display: 'flex', gap: 12, overflowX: 'auto', paddingBottom: 8 }} data-testid={`${testId}-board`}>
      {columns.map((col) => (
        <div
          key={col.key}
          data-testid={`${testId}-col-${col.key}`}
          onDragOver={(e) => {
            if (!col.acceptsDrop) return;
            e.preventDefault();
            setDragOver(col.key);
          }}
          onDragLeave={() => setDragOver((s) => (s === col.key ? null : s))}
          onDrop={(e) => onDrop(e, col.key)}
          style={{ flex: '0 0 240px', background: dragOver === col.key ? '#e6f4ff' : '#f5f7fa', borderRadius: 8, borderTop: `3px solid ${col.color}`, padding: 8, minHeight: 320 }}
        >
          <Space style={{ justifyContent: 'space-between', width: '100%', padding: '4px 4px 8px' }}>
            <Typography.Text strong>{col.label}</Typography.Text>
            <Tag data-testid="board-col-count">{col.count}</Tag>
          </Space>
          <Space orientation="vertical" size={8} style={{ width: '100%' }}>
            {col.items.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('boards.emptyColumn')} />}
            {col.items.map((item) => {
              const movable = canMove(item);
              const targets = columns.filter((c) => c.key !== keyOf(item) && c.acceptsDrop);
              return (
                <Card
                  key={item.id}
                  size="small"
                  data-testid={`${testId}-card`}
                  aria-label={nameOf(item)}
                  draggable={movable}
                  onDragStart={(e) => e.dataTransfer.setData('text/plain', item.id)}
                  style={{ cursor: movable ? 'grab' : 'default' }}
                >
                  {renderCard(item)}
                  {movable && targets.length > 0 && (
                    <Select
                      size="small"
                      style={{ width: '100%', marginTop: 6 }}
                      aria-label={`${t('boards.moveTo')} ${nameOf(item)}`}
                      placeholder={t('boards.moveTo')}
                      value={null}
                      options={targets.map((c) => ({ value: c.key, label: c.label }))}
                      onChange={(to: string) => void move(item, to)}
                    />
                  )}
                </Card>
              );
            })}
            {col.hasMore && (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t('boards.more', { n: col.count - col.items.length })}
              </Typography.Text>
            )}
          </Space>
        </div>
      ))}
    </div>
  );
}
