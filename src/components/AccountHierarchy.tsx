/**
 * 客户层级（#99）：客户详情中的“层级”页签，以树形显示当前客户所在的整棵层级（只含可见客户），点击打开对应客户。
 * Account hierarchy (#99): the "Hierarchy" tab in account details, showing the whole tree the account belongs to
 * (visible accounts only); clicking an account opens it.
 */
'use client';

import { useEffect, useMemo, useState } from 'react';
import { Alert, Empty, Spin, Tree, Typography } from 'antd';
import type { DataNode } from 'antd/es/tree';
import { t, tEnum } from '@/i18n';
import { api } from '@/lib/api';
import { OPEN_RECORD } from '@/lib/notifications';

interface Node {
  id: string;
  name: string;
  parentId: string | null;
  industry: string | null;
  owner: { id: string; name: string } | null;
}

/**
 * 客户层级树。
 * The account hierarchy tree.
 * @param version 变化时重新读取 / reload when it changes
 */
export function AccountHierarchy({ accountId, version }: { accountId: string; version?: unknown }) {
  const [data, setData] = useState<{ key: string; nodes: Node[]; truncated: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = `${accountId}:${String(version)}`;

  useEffect(() => {
    let alive = true;
    api<{ nodes: Node[]; truncated: boolean }>(`/api/accounts/${accountId}/hierarchy`)
      .then((r) => alive && (setData({ key, ...r }), setError(null)))
      .catch((err: Error) => alive && setError(err.message));
    return () => {
      alive = false;
    };
  }, [accountId, key]);

  const tree = useMemo(() => {
    if (!data) return [];
    const kids = new Map<string | null, Node[]>();
    for (const n of data.nodes) kids.set(n.parentId, [...(kids.get(n.parentId) ?? []), n]);
    const build = (parent: string | null): DataNode[] =>
      (kids.get(parent) ?? []).map((n) => ({
        key: n.id,
        title: (
          <span data-testid={`hierarchy-${n.id}`}>
            {n.id === accountId ? (
              <Typography.Text strong>{n.name}</Typography.Text>
            ) : (
              <a onClick={() => window.dispatchEvent(new CustomEvent(OPEN_RECORD, { detail: { path: '/accounts', id: n.id } }))}>{n.name}</a>
            )}
            <Typography.Text type="secondary" style={{ marginLeft: 8 }}>
              {[n.industry ? tEnum('industry', n.industry) : null, n.owner?.name].filter(Boolean).join(' · ')}
            </Typography.Text>
          </span>
        ),
        children: build(n.id),
      }));
    return build(null);
  }, [data, accountId]);

  if (error) return <Alert type="error" title={error} />;
  if (!data || data.key !== key) return <Spin />;
  if (data.nodes.length <= 1) return <Empty description={t('accountHierarchy.empty')} />;
  return (
    <>
      <Typography.Paragraph type="secondary">{t('accountHierarchy.hint')}</Typography.Paragraph>
      {data.truncated && <Alert type="warning" style={{ marginBottom: 8 }} title={t('accountHierarchy.truncated')} />}
      <Tree data-testid="account-hierarchy" defaultExpandAll selectable={false} treeData={tree} />
    </>
  );
}
