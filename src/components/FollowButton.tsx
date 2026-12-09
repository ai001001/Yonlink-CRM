/**
 * 关注记录（#89）：详情中的“关注 / 已关注”按钮，显示关注人数。他人修改记录或新增备注时，关注者收到通知。
 * Follow a record (#89): the "Follow / Following" button in record details, with the follower count. Followers are
 * notified when others change the record or add a note.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { App, Button, Tooltip } from 'antd';
import { StarFilled, StarOutlined } from '@ant-design/icons';
import { t } from '@/i18n';
import { api } from '@/lib/api';

interface Props {
  entity: 'LEAD' | 'ACCOUNT' | 'DEAL';
  recordId: string;
}

/** 关注状态 / follow status */
interface Status {
  following: boolean;
  followers: number;
}

export function FollowButton({ entity, recordId }: Props) {
  const { message } = App.useApp();
  const [status, setStatus] = useState<{ key: string; value: Status } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = `${entity}:${recordId}`;
  const query = `entity=${entity}&recordId=${encodeURIComponent(recordId)}`;

  const load = useCallback(async () => {
    try {
      setStatus({ key, value: await api<Status>(`/api/follows/status?${query}`) });
    } catch {
      setStatus(null);
    }
  }, [key, query]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const current = status?.key === key ? status.value : null;
  const toggle = async () => {
    if (!current) return;
    setBusy(true);
    try {
      if (current.following) {
        await api(`/api/follows?${query}`, { method: 'DELETE' });
        message.success(t('follow.unfollowed'));
      } else {
        await api('/api/follows', { method: 'POST', body: { entity, recordId } });
        message.success(t('follow.followed'));
      }
      await load();
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!current) return null;
  return (
    <Tooltip title={t('follow.hint')}>
      <Button size="small" data-testid="record-follow" aria-pressed={current.following} icon={current.following ? <StarFilled style={{ color: '#d48806' }} /> : <StarOutlined />} loading={busy} onClick={toggle}>
        {t(current.following ? 'follow.following' : 'follow.follow')}
        {current.followers > 0 && ` · ${current.followers}`}
      </Button>
    </Tooltip>
  );
}
