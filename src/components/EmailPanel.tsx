/**
 * 邮件界面（#64）：集成页的发送状态卡片，与线索、联系人整页的“邮件”页签（发送与已发邮件列表）。
 * - 未配置 SMTP 或 Outbox 密钥时明确显示“未配置”，不显示发送按钮，不冒充可用。
 * - 已发邮件只显示元数据与投递状态（主题与正文不保存）。
 * Email UI (#64): the sending status card on the integrations page and the "Emails" tab on lead and contact pages
 * (send and the sent list). When SMTP or the outbox keys are missing it clearly shows "not configured" and offers no
 * send button. Sent emails show metadata and delivery status only (subject and body are not stored).
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, Card, Descriptions, Form, Input, Modal, Select, Space, Table, Tag, Typography } from 'antd';
import { MailOutlined } from '@ant-design/icons';
import { usePermissions } from '@/components/AuthProvider';
import { t, tEnum, type MessageKey } from '@/i18n';
import { api, ClientApiError, qs } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';

/** 邮件状态 / email status */
export interface EmailStatus {
  configured: boolean;
  smtp: boolean;
  keys: boolean;
  from: string | null;
  sentToday: number;
  dailyLimit: number;
}

/** 模板 / template */
interface Template {
  id: string;
  name: string;
  subject: string;
  body: string;
  isActive: boolean;
}

/** 已发邮件 / a sent email */
interface Sent {
  id: string;
  recipientHint: string;
  templateName: string | null;
  createdAt: string;
  sender: { id: string; name: string };
  status: string;
  attempts: number;
  sentAt: string | null;
  failedAt: string | null;
  error: string | null;
}

/** 状态颜色 / status colour */
const STATUS_COLOR: Record<string, string> = { PENDING: 'default', PROCESSING: 'processing', RETRY_WAIT: 'warning', SENT: 'success', FAILED: 'error', CANCELLED: 'default' };

/**
 * 读取邮件状态（失败时视为未知）。
 * Load the email status (unknown on failure).
 */
export function useEmailStatus(version = 0): EmailStatus | null {
  const [status, setStatus] = useState<EmailStatus | null>(null);
  useEffect(() => {
    api<EmailStatus>('/api/email/status')
      .then(setStatus)
      .catch(() => setStatus(null));
  }, [version]);
  return status;
}

/**
 * 集成页的邮件发送状态卡片（配置只在服务器环境变量中）。
 * The email status card on the integrations page (configuration lives only in server env).
 */
export function EmailStatusCard() {
  const status = useEmailStatus();
  return (
    <Card size="small" title={t('email.title')} style={{ marginBottom: 16 }} data-testid="email-status">
      <Typography.Paragraph type="secondary">{t('email.hint')}</Typography.Paragraph>
      {status && (
        <>
          <Descriptions size="small" column={1}>
            <Descriptions.Item label={t('email.service')}>
              {status.configured ? (
                <Space>
                  <Tag color="green">{t('email.configured')}</Tag>
                  <Typography.Text code>{status.from}</Typography.Text>
                </Space>
              ) : (
                <Tag data-testid="email-not-configured">{t('email.notConfigured')}</Tag>
              )}
            </Descriptions.Item>
            <Descriptions.Item label={t('email.sentToday')}>{t('email.usage', { sent: status.sentToday, limit: status.dailyLimit })}</Descriptions.Item>
          </Descriptions>
          {!status.configured && <Alert type="info" showIcon style={{ marginTop: 12 }} title={t(status.smtp ? 'email.keysMissing' : 'email.notConfiguredHint')} />}
        </>
      )}
    </Card>
  );
}

/** 发送错误提示 / send error message */
function sendError(err: unknown): string {
  const d = err instanceof ClientApiError ? err.details : undefined;
  const code = d?.email?.[0];
  if (code) return t(`email.error.${code}` as MessageKey);
  return (err as Error).message;
}

/**
 * 记录的“邮件”页签：发送（已配置、可编辑、记录有邮箱时）与已发列表。
 * A record's "Emails" tab: send (when configured, editable and the record has an email) and the sent list.
 */
export function EmailPanel({ entity, id, email }: { entity: 'lead' | 'contact'; id: string; email: string | null | undefined }) {
  const { message } = App.useApp();
  const perm = usePermissions();
  const [version, setVersion] = useState(0);
  const status = useEmailStatus(version);
  const [items, setItems] = useState<Sent[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [mergeFields, setMergeFields] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [form] = Form.useForm<{ templateId?: string; subject: string; body: string }>();
  const load = useCallback(() => {
    api<{ items: Sent[] }>(`/api/email/messages${qs({ entity, id })}`)
      .then((r) => setItems(r.items))
      .catch(() => setItems([]));
  }, [entity, id]);
  useEffect(load, [load, version]);
  const compose = async () => {
    form.resetFields();
    setOpen(true);
    try {
      const r = await api<{ items: Template[]; mergeFields: string[] }>('/api/email/templates');
      setTemplates(r.items.filter((x) => x.isActive));
      setMergeFields(r.mergeFields);
    } catch {
      setTemplates([]);
    }
  };
  const send = async () => {
    const v = await form.validateFields();
    setSending(true);
    try {
      await api('/api/email/messages', { method: 'POST', body: { entity, id, templateId: v.templateId ?? null, subject: v.subject, body: v.body } });
      message.success(t('email.queued'));
      setOpen(false);
      setVersion((x) => x + 1);
    } catch (err) {
      message.error(sendError(err));
    } finally {
      setSending(false);
    }
  };
  // email 为 undefined 表示该字段对当前用户隐藏 / undefined email means the field is hidden from the user
  const canSend = !!status?.configured && perm.can('record.update.own') && !!email;
  return (
    <div data-testid="email-panel">
      <Space style={{ marginBottom: 12 }} wrap>
        {canSend && (
          <Button icon={<MailOutlined />} onClick={() => void compose()} data-testid="email-compose">
            {t('email.compose')}
          </Button>
        )}
        {status && !status.configured && <Typography.Text type="secondary">{t('email.notConfiguredShort')}</Typography.Text>}
        {status?.configured && email === null && <Typography.Text type="secondary">{t('email.noAddress')}</Typography.Text>}
      </Space>
      <Table<Sent>
        rowKey="id"
        size="small"
        dataSource={items}
        pagination={false}
        locale={{ emptyText: t('email.none') }}
        columns={[
          { title: t('common.createdAt'), render: (_, r) => fmtDateTime(r.createdAt) },
          { title: t('email.sender'), render: (_, r) => r.sender.name },
          { title: t('email.recipient'), dataIndex: 'recipientHint' },
          { title: t('email.template'), render: (_, r) => r.templateName ?? '—' },
          {
            title: t('email.status'),
            render: (_, r) => (
              <Space size={4}>
                <Tag color={STATUS_COLOR[r.status]}>{tEnum('emailStatus', r.status)}</Tag>
                {r.error && <Typography.Text type="secondary">{r.error}</Typography.Text>}
              </Space>
            ),
          },
        ]}
      />
      <Modal title={t('email.compose')} open={open} onCancel={() => setOpen(false)} onOk={() => void send()} okText={t('email.send')} confirmLoading={sending} destroyOnHidden width={640}>
        <Form form={form} layout="vertical" name="email-compose">
          <Form.Item label={t('email.to')}>
            <Input value={email ?? ''} disabled aria-label={t('email.to')} />
          </Form.Item>
          <Form.Item name="templateId" label={t('email.template')}>
            <Select
              allowClear
              aria-label={t('email.template')}
              options={templates.map((x) => ({ value: x.id, label: x.name }))}
              onChange={(tid?: string) => {
                const tpl = templates.find((x) => x.id === tid);
                if (tpl) form.setFieldsValue({ subject: tpl.subject, body: tpl.body });
              }}
            />
          </Form.Item>
          <Form.Item name="subject" label={t('email.subject')} rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('email.subject') }) }]}>
            <Input maxLength={200} aria-label={t('email.subject')} />
          </Form.Item>
          <Form.Item name="body" label={t('email.body')} rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('email.body') }) }]} extra={mergeFields.length ? t('email.mergeHint', { fields: mergeFields.map((f) => `{{${f}}}`).join(' ') }) : undefined}>
            <Input.TextArea rows={8} maxLength={20000} aria-label={t('email.body')} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
