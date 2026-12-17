/**
 * 自定义按钮与链接（#103）：记录详情中显示管理员定义的按钮，链接由服务端按字段权限生成，在新窗口打开。
 * Custom buttons and links (#103): admin-defined buttons in record details; links are built server-side under field
 * security and open in a new window.
 */
'use client';

import { useEffect, useState } from 'react';
import { Button } from 'antd';
import { LinkOutlined } from '@ant-design/icons';
import { api } from '@/lib/api';

/**
 * 记录的自定义按钮（没有可用按钮时不显示）。
 * A record's custom buttons (nothing when none apply).
 * @param version 变化时重新生成（记录修改后字段可能变化）/ rebuild when it changes (fields may change after edits)
 */
export function CustomButtonsBar({ entity, recordId, version }: { entity: 'LEAD' | 'ACCOUNT' | 'DEAL'; recordId: string; version?: unknown }) {
  const [state, setState] = useState<{ key: string; items: { id: string; label: string; url: string }[] } | null>(null);
  const key = `${entity}:${recordId}:${String(version)}`;
  useEffect(() => {
    let alive = true;
    api<{ id: string; label: string; url: string }[]>(`/api/custom-buttons/render?entity=${entity}&recordId=${recordId}`)
      .then((items) => alive && setState({ key, items }))
      // 生成失败时不显示按钮 / show nothing when building fails
      .catch(() => alive && setState({ key, items: [] }));
    return () => {
      alive = false;
    };
  }, [entity, recordId, key]);
  if (!state || state.key !== key) return null;
  return (
    <>
      {state.items.map((b) => (
        <Button key={b.id} icon={<LinkOutlined />} href={b.url} target="_blank" rel="noopener noreferrer" data-testid="custom-button">
          {b.label}
        </Button>
      ))}
    </>
  );
}
