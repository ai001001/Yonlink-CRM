/**
 * 登录页：邮箱密码登录；演示环境下列出演示账号，点击“登录”即可免密进入。
 * Sign-in page: email/password login; in demo environments demo accounts are listed for one-click login.
 */
'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Alert, App, Button, Card, Divider, Form, Input, Table, Tag, Typography } from 'antd';
import { useAuth } from '@/components/AuthProvider';
import { ContactInfo } from '@/components/ContactInfo';
import { LanguageSwitch } from '@/components/LanguageSwitch';
import { ResendVerification } from '@/components/ResendVerification';
import { t, tEnum } from '@/i18n';
import { api, STATIC_PREVIEW } from '@/lib/api';

/** 演示账号（不含密码）/ Demo account (no password) */
interface DemoAccount {
  id: string;
  name: string;
  email: string;
  role: string;
  organizationName: string;
}

const ROLE_COLOR: Record<string, string> = { ADMIN: 'red', MANAGER: 'purple', SALES: 'blue', READONLY: 'default' };

export default function LoginPage() {
  const { me, signIn, completeMfa, signInDemo } = useAuth();
  const router = useRouter();
  const { message } = App.useApp();
  const [submitting, setSubmitting] = useState(false);
  // 两步验证的第二步（密码通过后）/ the second step of two-step verification (after the password)
  const [challenge, setChallenge] = useState<string | null>(null);
  const [demo, setDemo] = useState<DemoAccount[]>([]);
  const [demoBusy, setDemoBusy] = useState<string | null>(null);
  // 注册邮箱未验证：显示重新发送 / registration email unverified: offer a resend
  const [unverified, setUnverified] = useState<string | null>(null);
  // 挂载后再渲染内容：预渲染为默认语言，浏览器可能是英文，避免水合不一致 / render after mount (prerender uses the default locale)
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMounted(true);
  }, []);

  useEffect(() => {
    if (me) router.replace('/');
  }, [me, router]);

  useEffect(() => {
    // 未开启演示登录时接口返回 404，列表不显示 / the endpoint is 404 when demo login is disabled
    if (STATIC_PREVIEW) return;
    api<{ items: DemoAccount[] }>('/api/auth/demo-accounts')
      .then((r) => setDemo(r.items))
      .catch(() => setDemo([]));
  }, []);

  const demoLogin = async (account: DemoAccount) => {
    setDemoBusy(account.id);
    try {
      await signInDemo(account.id);
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setDemoBusy(null);
    }
  };

  const background = 'linear-gradient(135deg,#0f2a5a,#1f5fbf)';
  if (!mounted) return <div style={{ minHeight: '100vh', background }} />;

  return (
    // 单列且可收缩，窄屏时卡片不超出屏幕 / a single shrinkable column so the card never overflows narrow screens
    <div style={{ minHeight: '100vh', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', placeItems: 'center', padding: '64px 16px 32px', background, position: 'relative' }}>
      <div style={{ position: 'absolute', top: 16, right: 16 }}>
        <LanguageSwitch />
      </div>
      <Card style={{ width: demo.length ? 560 : 380, maxWidth: '100%' }}>
        <Typography.Title level={3} style={{ marginBottom: 4 }}>
          {t('login.title')}
        </Typography.Title>
        <Typography.Paragraph type="secondary">{t('app.brand')}</Typography.Paragraph>
        {STATIC_PREVIEW && <Alert type="warning" showIcon title={t('app.noBackend')} style={{ marginBottom: 16 }} />}
        {challenge ? (
          <Form
            layout="vertical"
            data-testid="mfa-step"
            onFinish={async (v: { code: string }) => {
              setSubmitting(true);
              try {
                await completeMfa(challenge, v.code);
              } catch (err) {
                // 挑战过期或错误次数过多时回到密码步骤 / back to the password step when the challenge expired or was voided
                const details = (err as { details?: Record<string, string[]> }).details;
                if (details?.challenge) setChallenge(null);
                message.error(details?.challenge ? t('mfa.expired') : details?.code ? t('mfa.wrongCode') : details?.ip ? t('mfa.ipBlocked') : (err as Error).message);
              } finally {
                setSubmitting(false);
              }
            }}
          >
            <Typography.Paragraph>{t('mfa.loginHint')}</Typography.Paragraph>
            <Form.Item name="code" label={t('mfa.code')} rules={[{ required: true, message: t('common.required', { field: t('mfa.code') }) }]}>
              <Input autoComplete="one-time-code" inputMode="text" maxLength={20} autoFocus />
            </Form.Item>
            <Button type="primary" htmlType="submit" block loading={submitting}>
              {t('mfa.verify')}
            </Button>
            <Button type="link" block onClick={() => setChallenge(null)} style={{ marginTop: 8 }}>
              {t('mfa.backToPassword')}
            </Button>
          </Form>
        ) : (
        <Form
          layout="vertical"
          disabled={STATIC_PREVIEW}
          onFinish={async (v: { email: string; password: string }) => {
            setSubmitting(true);
            try {
              const next = await signIn(v.email, v.password);
              if (next) setChallenge(next.challenge);
            } catch (err) {
              const details = (err as { details?: Record<string, string[]> }).details;
              setUnverified(details?.email?.[0] === 'unverified' ? v.email : null);
              message.error(details?.ip ? t('mfa.ipBlocked') : details?.organization?.[0] === 'expired' ? t('login.orgExpired') : details?.organization ? t('login.orgDisabled') : details?.email ? t('login.unverified') : (err as Error).message);
            } finally {
              setSubmitting(false);
            }
          }}
        >
          <Form.Item name="email" label={t('login.email')} rules={[{ required: true, type: 'email', message: t('common.invalidEmail') }]}>
            <Input autoComplete="username" />
          </Form.Item>
          <Form.Item name="password" label={t('login.password')} rules={[{ required: true, message: t('common.required', { field: t('login.password') }) }]}>
            <Input.Password autoComplete="current-password" />
          </Form.Item>
          <Button type="primary" htmlType="submit" block loading={submitting}>
            {t('login.submit')}
          </Button>
          {unverified && (
            <div style={{ marginTop: 12 }}>
              <Alert type="warning" showIcon title={t('login.unverified')} style={{ marginBottom: 8 }} />
              <ResendVerification email={unverified} />
            </div>
          )}
          {!STATIC_PREVIEW && (
            <div style={{ marginTop: 12, textAlign: 'center' }}>
              <Link href="/register" data-testid="register-link">{t('register.link')}</Link>
            </div>
          )}
        </Form>
        )}
        <div style={{ marginTop: 16 }}>
          <ContactInfo variant="card" />
        </div>

        {demo.length > 0 && (
          <div data-testid="demo-accounts">
            <Divider />
            <Typography.Text type="secondary">{t('demo.title')}</Typography.Text>
            <Table<DemoAccount>
              rowKey="id"
              size="small"
              pagination={false}
              style={{ marginTop: 8 }}
              dataSource={demo}
              columns={[
                {
                  title: t('users.role'),
                  dataIndex: 'role',
                  render: (v: string, r) => (
                    <>
                      <Tag color={ROLE_COLOR[v]}>{tEnum('role', v)}</Tag>
                      {r.name}
                    </>
                  ),
                },
                // 手机上不显示邮箱列 / the email column is hidden on phones
                { title: t('users.email'), dataIndex: 'email', responsive: ['sm'], render: (v: string) => <Typography.Text code>{v}</Typography.Text> },
                {
                  title: '',
                  align: 'right',
                  render: (_, r) => (
                    <Button size="small" loading={demoBusy === r.id} onClick={() => demoLogin(r)} aria-label={`${t('demo.login')} ${r.name}`}>
                      {t('demo.login')}
                    </Button>
                  ),
                },
              ]}
            />
            <Alert type="info" style={{ marginTop: 12 }} title={t('demo.notice')} />
          </div>
        )}
      </Card>
    </div>
  );
}
