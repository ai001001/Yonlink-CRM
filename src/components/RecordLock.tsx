/**
 * 记录锁定（#90）的前端：读取记录的锁定状态，显示“已锁定”标签；锁定且当前用户不能豁免时，页面隐藏编辑入口
 * （服务端同样拒绝，这里只决定显示）。
 * Record locking (#90) on the client: read a record's lock status and show a "Locked" tag; when locked and the user
 * is not exempt, pages hide their edit actions (the server refuses as well; this only decides what to show).
 */
'use client';

import { useEffect, useState } from 'react';
import { Tag, Tooltip } from 'antd';
import { LockOutlined } from '@ant-design/icons';
import { t } from '@/i18n';
import { api } from '@/lib/api';
import { RECORD_APPROVAL_CHANGED } from './RecordApproval';

/** 锁定状态 / lock status */
export interface LockStatus {
  locked: boolean;
  rule: { id: string; name: string } | null;
  /** 正在审批（#91）/ awaiting approval (#91) */
  approvalPending?: boolean;
  canEdit: boolean;
}

/**
 * 记录的锁定状态；未指定记录或读取失败时为 null（按未锁定处理，服务端仍会检查）。
 * A record's lock status; null without a record or on errors (treated as unlocked; the server still checks).
 * @param version 记录修改后递增以重新读取 / bump after edits to reload
 */
export function useRecordLock(entity: 'LEAD' | 'ACCOUNT' | 'DEAL' | null, recordId: string | null | undefined, version: number | string = 0): LockStatus | null {
  // 审批提交、审批、撤回后重新读取（#91）/ reload after approval submissions, decisions and recalls (#91)
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const bump = () => setTick((n) => n + 1);
    window.addEventListener(RECORD_APPROVAL_CHANGED, bump);
    return () => window.removeEventListener(RECORD_APPROVAL_CHANGED, bump);
  }, []);
  const key = entity && recordId ? `${entity}:${recordId}:${version}:${tick}` : null;
  const [state, setState] = useState<{ key: string; value: LockStatus | null } | null>(null);
  useEffect(() => {
    if (!key || !entity || !recordId) return;
    let alive = true;
    api<LockStatus>(`/api/record-locks/status?entity=${entity}&recordId=${encodeURIComponent(recordId)}`)
      .then((v) => alive && setState({ key, value: v }))
      .catch(() => alive && setState({ key, value: null }));
    return () => {
      alive = false;
    };
  }, [key, entity, recordId]);
  return state && state.key === key ? state.value : null;
}

/**
 * “已锁定”标签，悬停说明当前用户能否修改。
 * The "Locked" tag; the tooltip says whether the user may still edit.
 */
export function RecordLockTag({ status }: { status: LockStatus | null }) {
  if (!status?.locked || !status.rule) return null;
  return (
    <Tooltip title={t(status.canEdit ? 'recordLocks.exemptTip' : 'recordLocks.lockedTip')}>
      <Tag color="volcano" icon={<LockOutlined />} data-testid="record-locked" style={{ marginRight: 8, alignSelf: 'center' }}>
        {t('recordLocks.locked', { rule: status.rule.name })}
      </Tag>
    </Tooltip>
  );
}
