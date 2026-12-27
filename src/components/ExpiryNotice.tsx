/**
 * 到期提醒：公司在 7 天内到期时，系统管理员在页面顶部看到剩余天数（到期后服务端拒绝访问）。
 * Expiry reminder: admins see the days left at the top of the page in the last 7 days (afterwards the server refuses access).
 */
'use client';

import { useState } from 'react';
import { Alert } from 'antd';
import { t } from '@/i18n';
import { fmtDate } from '@/lib/format';

export function ExpiryNotice({ expiresAt, admin }: { expiresAt?: string | null; admin: boolean }) {
  // 进入页面时的时间（渲染保持纯函数）/ the time when the page opened (keeps rendering pure)
  const [now] = useState(() => Date.now());
  if (!admin || !expiresAt) return null;
  const days = Math.ceil((new Date(expiresAt).getTime() - now) / 86_400_000);
  if (days > 7) return null;
  return <Alert type="warning" showIcon style={{ marginBottom: 12 }} data-testid="expiry-notice" title={t('expiry.notice', { days: Math.max(days, 0), date: fmtDate(expiresAt) })} />;
}
