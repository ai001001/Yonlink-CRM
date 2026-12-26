/**
 * 公司注册页：持有平台邀请码的人填写公司名称与管理员信息，开通一家与其他公司隔离的新公司（附带【演示】数据），
 * 成功后去登录页用刚设置的邮箱和密码登录。
 * Company registration page: someone holding a platform invite code enters the company name and admin details to
 * open a new, isolated company (with 【演示】 data), then signs in with the email and password just set.
 */
'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Alert, Button, Card, Form, Input, Result, Typography } from 'antd';
import { ContactInfo } from '@/components/ContactInfo';
import { ResendVerification } from '@/components/ResendVerification';
import { LanguageSwitch } from '@/components/LanguageSwitch';
import { t } from '@/i18n';
import { api, ClientApiError, STATIC_PREVIEW } from '@/lib/api';

interface Values {
  inviteCode: string;
  organization: string;
  name: string;
  email: string;
  password: string;
  confirm: string;
}

export default function RegisterPage() {
  const [form] = Form.useForm<Values>();
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<{ organization: string; email: string; demoData: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 挂载后再渲染：预渲染为默认语言 / render after mount (prerender uses the default locale)
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMounted(true);
  }, []);

  const submit = async (v: Values) => {
    setSubmitting(true);
    setError(null);
    try {
      const r = await api<{ organization: { name: string }; admin: { email: string }; demoData: boolean }>('/api/auth/register', {
        method: 'POST',
        body: { inviteCode: v.inviteCode, organization: v.organization, name: v.name, email: v.email, password: v.password },
      });
      setDone({ organization: r.organization.name, email: r.admin.email, demoData: r.demoData });
    } catch (err) {
      const d = err instanceof ClientApiError ? err.details : undefined;
      if (d?.inviteCode) form.setFields([{ name: 'inviteCode', errors: [t('register.error.invite')] }]);
      else if (d?.email?.[0] === 'taken') form.setFields([{ name: 'email', errors: [t('register.error.emailTaken')] }]);
      else if (d?.email?.[0] === 'global_daily_limit') setError(t('register.error.mailLimit'));
      else if (d?.email?.[0] === 'not_configured') setError(t('register.error.mailOff'));
      else setError(err instanceof ClientApiError && err.status === 429 ? t('register.error.tooMany') : (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const background = 'linear-gradient(135deg,#0f2a5a,#1f5fbf)';
  if (!mounted) return <div style={{ minHeight: '100vh', background }} />;

  return (
    <div style={{ minHeight: '100vh', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', placeItems: 'center', padding: '64px 16px 32px', background, position: 'relative' }}>
      <div style={{ position: 'absolute', top: 16, right: 16 }}>
        <LanguageSwitch />
      </div>
      <Card style={{ width: 440, maxWidth: '100%' }} data-testid="register">
        {done ? (
          <Result
            status="success"
            title={t('register.successTitle', { name: done.organization })}
            subTitle={t(done.demoData ? 'register.successHint' : 'register.successNoDemo', { email: done.email })}
            extra={<ResendVerification email={done.email} />}
          />
        ) : (
          <>
            <Typography.Title level={3} style={{ marginBottom: 4 }}>
              {t('register.title')}
            </Typography.Title>
            <Typography.Paragraph type="secondary">{t('register.hint')}</Typography.Paragraph>
            {STATIC_PREVIEW && <Alert type="warning" showIcon title={t('app.noBackend')} style={{ marginBottom: 16 }} />}
            {error && <Alert type="error" showIcon title={error} style={{ marginBottom: 16 }} />}
            <Form form={form} layout="vertical" name="register" disabled={STATIC_PREVIEW} onFinish={submit}>
              <Form.Item name="inviteCode" label={t('register.inviteCode')} rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('register.inviteCode') }) }]}>
                <Input autoComplete="off" maxLength={64} />
              </Form.Item>
              <Form.Item name="organization" label={t('register.organization')} rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('register.organization') }) }]}>
                <Input maxLength={200} />
              </Form.Item>
              <Form.Item name="name" label={t('register.name')} rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('register.name') }) }]}>
                <Input maxLength={100} autoComplete="name" />
              </Form.Item>
              <Form.Item name="email" label={t('login.email')} rules={[{ required: true, type: 'email', message: t('common.invalidEmail') }]}>
                <Input autoComplete="username" maxLength={254} />
              </Form.Item>
              <Form.Item
                name="password"
                label={t('login.password')}
                extra={t('profile.passwordRule')}
                rules={[
                  { required: true, message: t('common.required', { field: t('login.password') }) },
                  { min: 10, message: t('profile.passwordRule') },
                ]}
              >
                <Input.Password autoComplete="new-password" maxLength={200} />
              </Form.Item>
              <Form.Item
                name="confirm"
                label={t('profile.confirmPassword')}
                dependencies={['password']}
                rules={[
                  { required: true, message: t('common.required', { field: t('profile.confirmPassword') }) },
                  ({ getFieldValue }) => ({
                    validator: (_, v: string) => (!v || v === getFieldValue('password') ? Promise.resolve() : Promise.reject(new Error(t('profile.passwordMismatch')))),
                  }),
                ]}
              >
                <Input.Password autoComplete="new-password" maxLength={200} />
              </Form.Item>
              <Button type="primary" htmlType="submit" block loading={submitting}>
                {t('register.submit')}
              </Button>
              {submitting && <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>{t('register.wait')}</Typography.Paragraph>}
            </Form>
            <div style={{ marginTop: 12, textAlign: 'center' }}>
              <Link href="/login">{t('register.haveAccount')}</Link>
            </div>
          </>
        )}
        <div style={{ marginTop: 16 }}>
          <ContactInfo variant="card" />
        </div>
      </Card>
    </div>
  );
}
