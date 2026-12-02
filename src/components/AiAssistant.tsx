/**
 * AI 助手界面（#63，ADR-011 只接自托管模型服务）：集成页的设置卡片，与记录上的“AI 摘要”按钮。
 * - 设置卡片显示服务器是否配置了自托管模型服务（未配置时明确显示“未配置”，不冒充可用）、开关与每人每日上限。
 * - 摘要按钮只在已配置且本组织已开启时显示；结果按纯文本显示（不渲染 HTML）。
 * AI assistant UI (#63, ADR-011: self-hosted model services only): the settings card on the integrations page and the
 * "AI summary" button on records. The card shows whether the server has a self-hosted model service (clearly "not
 * configured" otherwise), the switch and the per-user daily cap. The button appears only when configured and enabled;
 * results are shown as plain text (never rendered as HTML).
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, Card, Descriptions, Form, InputNumber, Modal, Space, Spin, Switch, Tag, Typography } from 'antd';
import { RobotOutlined } from '@ant-design/icons';
import { getLocale, t } from '@/i18n';
import { api, ClientApiError } from '@/lib/api';

/** AI 状态 / AI status */
export interface AiStatus {
  configured: boolean;
  model: string | null;
  enabled: boolean;
  dailyLimit: number;
  usedToday: number;
}

/** 可摘要的对象 / entities that can be summarized */
export type AiEntity = 'lead' | 'account' | 'contact' | 'deal' | 'ticket';

/**
 * 读取 AI 状态（失败时视为不可用）。
 * Load the AI status (unavailable on failure).
 */
export function useAiStatus(): [AiStatus | null, (s: AiStatus) => void] {
  const [status, setStatus] = useState<AiStatus | null>(null);
  useEffect(() => {
    api<AiStatus>('/api/ai/status')
      .then(setStatus)
      .catch(() => setStatus(null));
  }, []);
  return [status, setStatus];
}

/**
 * 集成页的 AI 设置卡片（管理员）。
 * The AI settings card on the integrations page (admins).
 */
export function AiSettingsCard() {
  const { message } = App.useApp();
  const [status, setStatus] = useAiStatus();
  const [form] = Form.useForm<{ enabled: boolean; dailyLimit: number }>();
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (status) form.setFieldsValue({ enabled: status.enabled, dailyLimit: status.dailyLimit });
  }, [status, form]);
  const save = async () => {
    const v = await form.validateFields();
    setSaving(true);
    try {
      setStatus(await api<AiStatus>('/api/ai/settings', { method: 'PUT', body: v }));
      message.success(t('common.saved'));
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Card size="small" title={t('ai.title')} style={{ marginBottom: 16 }} data-testid="ai-settings">
      <Typography.Paragraph type="secondary">{t('ai.hint')}</Typography.Paragraph>
      {status && (
        <>
          <Descriptions size="small" column={1} style={{ marginBottom: 12 }}>
            <Descriptions.Item label={t('ai.service')}>
              {status.configured ? (
                <Space>
                  <Tag color="green">{t('ai.configured')}</Tag>
                  <Typography.Text code>{status.model}</Typography.Text>
                </Space>
              ) : (
                <Tag data-testid="ai-not-configured">{t('ai.notConfigured')}</Tag>
              )}
            </Descriptions.Item>
            <Descriptions.Item label={t('ai.usedToday')}>{t('ai.usage', { used: status.usedToday, limit: status.dailyLimit })}</Descriptions.Item>
          </Descriptions>
          {!status.configured && <Alert type="info" showIcon style={{ marginBottom: 12 }} title={t('ai.notConfiguredHint')} />}
          <Form form={form} layout="inline" name="ai-settings">
            <Form.Item name="enabled" label={t('ai.enabled')} valuePropName="checked">
              <Switch aria-label={t('ai.enabled')} />
            </Form.Item>
            <Form.Item name="dailyLimit" label={t('ai.dailyLimit')} rules={[{ required: true, message: t('common.required', { field: t('ai.dailyLimit') }) }]}>
              <InputNumber aria-label={t('ai.dailyLimit')} min={1} max={500} precision={0} />
            </Form.Item>
            <Form.Item>
              <Button type="primary" loading={saving} onClick={() => void save()} data-testid="ai-save">
                {t('common.save')}
              </Button>
            </Form.Item>
          </Form>
        </>
      )}
    </Card>
  );
}

/** 错误提示 / error message */
function errorText(err: unknown): string {
  const code = err instanceof ClientApiError ? err.details?.ai?.[0] : undefined;
  if (code === 'daily_limit') return t('ai.error.dailyLimit');
  if (code === 'disabled') return t('ai.error.disabled');
  if (code === 'not_configured') return t('ai.notConfigured');
  if (code) return t('ai.error.failed');
  return (err as Error).message;
}

/**
 * 记录上的“AI 摘要”按钮与结果弹窗；未配置或未开启时不显示。
 * The "AI summary" button and result dialog on a record; hidden when unconfigured or disabled.
 */
export function AiSummaryButton({ entity, id }: { entity: AiEntity; id: string }) {
  const [status, setStatus] = useAiStatus();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async () => {
    setOpen(true);
    setLoading(true);
    setResult(null);
    setError(null);
    try {
      const r = await api<{ summary: string; usedToday: number; dailyLimit: number }>('/api/ai/summary', { method: 'POST', body: { entity, id, lang: getLocale() } });
      setResult(r.summary);
      if (status) setStatus({ ...status, usedToday: r.usedToday, dailyLimit: r.dailyLimit });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [entity, id, status, setStatus]);
  if (!status?.configured || !status.enabled) return null;
  return (
    <>
      <Button icon={<RobotOutlined />} onClick={() => void run()} data-testid="ai-summary">
        {t('ai.summary')}
      </Button>
      <Modal title={t('ai.summary')} open={open} onCancel={() => setOpen(false)} footer={null} destroyOnHidden>
        {loading && <Spin />}
        {error && <Alert type="error" showIcon title={error} />}
        {result && (
          <>
            {/* 纯文本显示，不渲染 HTML / plain text, never rendered as HTML */}
            <Typography.Paragraph style={{ whiteSpace: 'pre-wrap' }} data-testid="ai-summary-text">
              {result}
            </Typography.Paragraph>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t('ai.disclaimer')} · {t('ai.usage', { used: status.usedToday, limit: status.dailyLimit })}
            </Typography.Text>
          </>
        )}
      </Modal>
    </>
  );
}
