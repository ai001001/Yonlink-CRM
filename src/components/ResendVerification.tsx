/**
 * 重新发送注册验证邮件（注册成功页、验证失败页与登录页共用）。为不泄露账号是否存在，成功提示总是相同。
 * Resend the registration verification email (shared by the registration success page, the failed verification page
 * and the sign-in page). The confirmation is always the same so it never reveals whether an account exists.
 */
'use client';

import { useState } from 'react';
import { App, Button, Input, Space } from 'antd';
import { t } from '@/i18n';
import { api, ClientApiError } from '@/lib/api';

/**
 * @param email 已知的邮箱（不传时显示输入框）/ a known email (an input is shown when omitted)
 */
export function ResendVerification({ email }: { email?: string }) {
  const { message } = App.useApp();
  const [value, setValue] = useState(email ?? '');
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!value.trim()) return;
    setBusy(true);
    try {
      await api('/api/auth/verify-email/resend', { method: 'POST', body: { email: value.trim() } });
      message.success(t('verify.resent'));
    } catch (err) {
      message.error(err instanceof ClientApiError && err.status === 429 ? t('register.error.tooMany') : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Space.Compact style={{ width: '100%' }} data-testid="resend-verification">
      {!email && <Input placeholder={t('login.email')} value={value} onChange={(e) => setValue(e.target.value)} maxLength={254} aria-label={t('login.email')} />}
      <Button onClick={() => void send()} loading={busy} block={!!email}>
        {t('verify.resend')}
      </Button>
    </Space.Compact>
  );
}
