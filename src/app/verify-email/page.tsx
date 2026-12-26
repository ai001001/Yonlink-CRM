/**
 * 注册邮箱验证页：读取链接中的令牌并提交验证；成功后去登录，失败（链接无效、已用或过期）时可以重新发送。
 * Registration email verification page: submits the token from the link; on success go to sign-in; on failure
 * (invalid, used or expired link) the email can be resent.
 */
'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Button, Card, Result, Spin, Typography } from 'antd';
import { LanguageSwitch } from '@/components/LanguageSwitch';
import { ResendVerification } from '@/components/ResendVerification';
import { t } from '@/i18n';
import { api } from '@/lib/api';

function Verify() {
  const params = useSearchParams();
  const token = params.get('token') ?? '';
  const [state, setState] = useState<'pending' | 'ok' | 'failed'>('pending');
  const [email, setEmail] = useState('');
  // 只提交一次（开发模式下效果会执行两次）/ submit once (effects run twice in development)
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    if (!token) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setState('failed');
      return;
    }
    api<{ email: string }>('/api/auth/verify-email', { method: 'POST', body: { token } })
      .then((r) => {
        setEmail(r.email);
        setState('ok');
      })
      .catch(() => setState('failed'));
  }, [token]);

  if (state === 'pending') return <Spin />;
  return state === 'ok' ? (
    <Result
      status="success"
      title={t('verify.okTitle')}
      subTitle={t('verify.okHint', { email })}
      extra={
        <Link href="/login">
          <Button type="primary">{t('register.goLogin')}</Button>
        </Link>
      }
    />
  ) : (
    <Result status="warning" title={t('verify.failedTitle')} subTitle={t('verify.failedHint')} extra={<ResendVerification />} />
  );
}

export default function VerifyEmailPage() {
  const background = 'linear-gradient(135deg,#0f2a5a,#1f5fbf)';
  return (
    <div style={{ minHeight: '100vh', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', placeItems: 'center', padding: '64px 16px 32px', background, position: 'relative' }}>
      <div style={{ position: 'absolute', top: 16, right: 16 }}>
        <LanguageSwitch />
      </div>
      <Card style={{ width: 440, maxWidth: '100%' }} data-testid="verify-email">
        <Typography.Title level={4}>{t('verify.title')}</Typography.Title>
        <Suspense fallback={<Spin />}>
          <Verify />
        </Suspense>
      </Card>
    </div>
  );
}
