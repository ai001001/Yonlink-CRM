/**
 * 两步验证设置（个人设置页与“组织要求两步验证”时的设置页共用）：查看状态；启用（扫描二维码或手工输入密钥，输入验证码确认，
 * 显示一次性恢复码）；重新生成恢复码；关闭（需密码与验证码）。
 * Two-step verification settings (shared by the profile page and the required-setup screen): status; enabling (scan the
 * QR code or type the key, confirm with a code, show the single-use recovery codes once); regenerating recovery codes;
 * turning it off (password and code).
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, Card, Form, Input, Modal, Space, Tag, Typography } from 'antd';
import QRCode from 'qrcode';
import { t } from '@/i18n';
import { api, ClientApiError } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';

interface Status {
  enabled: boolean;
  enabledAt: string | null;
  recoveryRemaining: number;
  required: boolean;
  configured: boolean;
  demo: boolean;
}

/** 错误提示：验证码错误、密码错误优先 / error text: wrong code or password first */
const errorText = (err: unknown) => {
  const d = err instanceof ClientApiError ? err.details : undefined;
  if (d?.code) return t('mfa.wrongCode');
  if (d?.password) return t('mfa.wrongPassword');
  return (err as Error).message;
};

/**
 * @param onChanged 启用或关闭后的回调（如刷新当前用户）/ called after enabling or disabling (e.g. to refresh the user)
 */
export function MfaSettings({ onChanged }: { onChanged?: () => void }) {
  const { message } = App.useApp();
  const [status, setStatus] = useState<Status | null>(null);
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [dialog, setDialog] = useState<'disable' | 'regenerate' | null>(null);
  const [busy, setBusy] = useState(false);
  const [form] = Form.useForm<{ code: string; password?: string }>();

  const load = useCallback(() => {
    api<Status>('/api/profile/mfa')
      .then(setStatus)
      .catch((err: unknown) => message.error((err as Error).message));
  }, [message]);
  useEffect(load, [load]);

  const start = async () => {
    setBusy(true);
    try {
      const r = await api<{ secret: string; otpauthUrl: string }>('/api/profile/mfa/setup', { method: 'POST' });
      setSetup({ secret: r.secret, qr: await QRCode.toDataURL(r.otpauthUrl, { margin: 1, width: 200 }) });
    } catch (err) {
      message.error(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (v: { code: string }) => {
    setBusy(true);
    try {
      const r = await api<{ recoveryCodes: string[] }>('/api/profile/mfa/enable', { method: 'POST', body: { code: v.code } });
      setSetup(null);
      setCodes(r.recoveryCodes);
      load();
    } catch (err) {
      message.error(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const submitDialog = async () => {
    const v = await form.validateFields();
    setBusy(true);
    try {
      if (dialog === 'disable') {
        await api('/api/profile/mfa/disable', { method: 'POST', body: { password: v.password, code: v.code } });
        message.success(t('mfa.disabled'));
        onChanged?.();
      } else {
        const r = await api<{ recoveryCodes: string[] }>('/api/profile/mfa/recovery-codes', { method: 'POST', body: { code: v.code } });
        setCodes(r.recoveryCodes);
      }
      setDialog(null);
      load();
    } catch (err) {
      message.error(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const closeCodes = () => {
    setCodes(null);
    onChanged?.();
  };

  return (
    <Card title={t('mfa.title')} data-testid="mfa-card">
      {!status ? null : !status.configured ? (
        <Alert type="warning" showIcon title={t('mfa.notConfigured')} />
      ) : status.demo ? (
        <Alert type="info" showIcon title={t('mfa.demoAccount')} />
      ) : status.enabled ? (
        <Space orientation="vertical" style={{ width: '100%' }}>
          <Space wrap>
            <Tag color="green" data-testid="mfa-status">
              {t('mfa.enabled')}
            </Tag>
            {status.enabledAt && <Typography.Text type="secondary">{t('mfa.enabledAt', { time: fmtDateTime(status.enabledAt) })}</Typography.Text>}
          </Space>
          <Typography.Text>{t('mfa.recoveryRemaining', { n: status.recoveryRemaining })}</Typography.Text>
          {status.recoveryRemaining <= 3 && <Alert type="warning" showIcon title={t('mfa.recoveryLow')} />}
          <Space wrap>
            <Button
              onClick={() => {
                form.resetFields();
                setDialog('regenerate');
              }}
            >
              {t('mfa.regenerate')}
            </Button>
            <Button
              danger
              disabled={status.required}
              data-testid="mfa-disable"
              onClick={() => {
                form.resetFields();
                setDialog('disable');
              }}
            >
              {t('mfa.disable')}
            </Button>
          </Space>
          {status.required && <Typography.Text type="secondary">{t('mfa.requiredByOrg')}</Typography.Text>}
        </Space>
      ) : setup ? (
        <Space orientation="vertical" style={{ width: '100%' }}>
          <Typography.Paragraph>{t('mfa.scanHint')}</Typography.Paragraph>
          {/* eslint-disable-next-line @next/next/no-img-element -- 本地生成的二维码数据 / a locally generated QR data URL */}
          <img src={setup.qr} alt={t('mfa.qrAlt')} width={200} height={200} data-testid="mfa-qr" />
          <Typography.Text>
            {t('mfa.manualKey')}
            <Typography.Text code copyable data-testid="mfa-secret">
              {setup.secret}
            </Typography.Text>
          </Typography.Text>
          <Form layout="inline" onFinish={(v: { code: string }) => void confirm(v)}>
            <Form.Item name="code" label={t('mfa.code')} rules={[{ required: true, pattern: /^\d{6}$/, message: t('mfa.codeFormat') }]}>
              <Input autoComplete="one-time-code" maxLength={6} style={{ width: 140 }} data-testid="mfa-code" />
            </Form.Item>
            <Button type="primary" htmlType="submit" loading={busy} data-testid="mfa-confirm">
              {t('mfa.confirm')}
            </Button>
            <Button onClick={() => setSetup(null)}>{t('common.cancel')}</Button>
          </Form>
        </Space>
      ) : (
        <Space orientation="vertical">
          <Tag>{t('mfa.off')}</Tag>
          <Typography.Paragraph type="secondary">{t('mfa.intro')}</Typography.Paragraph>
          {status.required && <Alert type="warning" showIcon title={t('mfa.requiredSetup')} />}
          <Button type="primary" onClick={() => void start()} loading={busy} data-testid="mfa-start">
            {t('mfa.enable')}
          </Button>
        </Space>
      )}

      <Modal title={t('mfa.recoveryTitle')} open={!!codes} closable={false} maskClosable={false} footer={<Button type="primary" onClick={closeCodes} data-testid="mfa-done">{t('mfa.saved')}</Button>}>
        <Alert type="warning" showIcon title={t('mfa.recoveryHint')} style={{ marginBottom: 12 }} />
        <Typography.Paragraph copyable={{ text: (codes ?? []).join('\n') }}>{t('mfa.copyAll')}</Typography.Paragraph>
        <div data-testid="mfa-recovery-codes" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 4, fontFamily: 'monospace' }}>
          {(codes ?? []).map((c) => (
            <span key={c}>{c}</span>
          ))}
        </div>
      </Modal>

      <Modal title={dialog === 'disable' ? t('mfa.disable') : t('mfa.regenerate')} open={!!dialog} onOk={() => void submitDialog()} onCancel={() => setDialog(null)} okText={t('common.save')} confirmLoading={busy} forceRender>
        <Form form={form} layout="vertical" name="mfa-dialog">
          {dialog === 'disable' && (
            <Form.Item name="password" label={t('mfa.currentPassword')} rules={[{ required: true, message: t('common.required', { field: t('mfa.currentPassword') }) }]}>
              <Input.Password autoComplete="current-password" />
            </Form.Item>
          )}
          <Form.Item name="code" label={t('mfa.codeOrRecovery')} rules={[{ required: true, message: t('common.required', { field: t('mfa.codeOrRecovery') }) }]}>
            <Input autoComplete="one-time-code" maxLength={20} />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  );
}
