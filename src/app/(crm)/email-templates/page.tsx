/**
 * 邮件模板页（设置 › 邮件模板，需 emailtemplate.manage）：新建、编辑、启停、删除纯文本模板；主题与正文可含合并字段。
 * Email templates page (Setup › Email templates, emailtemplate.manage): create, edit, toggle and delete plain-text
 * templates; subject and body may contain merge fields.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { App, Button, Card, Form, Input, Modal, Popconfirm, Space, Switch, Table, Typography } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { t } from '@/i18n';
import { api, ClientApiError } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';

interface Template {
  id: string;
  name: string;
  subject: string;
  body: string;
  isActive: boolean;
  updatedAt: string;
  createdBy: { id: string; name: string } | null;
}

export default function EmailTemplatesPage() {
  const { message } = App.useApp();
  const [items, setItems] = useState<Template[]>([]);
  const [mergeFields, setMergeFields] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  // 首次加载与每次保存后重新读取（加载状态只在请求结束时变化）/ reload on mount and after each save (loading changes only when a request settles)
  const [editing, setEditing] = useState<Template | 'new' | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<{ name: string; subject: string; body: string; isActive: boolean }>();
  const load = useCallback(() => {
    api<{ items: Template[]; mergeFields: string[] }>('/api/email/templates')
      .then((r) => {
        setItems(r.items);
        setMergeFields(r.mergeFields);
      })
      .catch((err: Error) => message.error(err.message))
      .finally(() => setLoading(false));
  }, [message]);
  useEffect(load, [load]);

  const openForm = (r: Template | 'new') => {
    form.resetFields();
    form.setFieldsValue(r === 'new' ? { name: '', subject: '', body: '', isActive: true } : { name: r.name, subject: r.subject, body: r.body, isActive: r.isActive });
    setEditing(r);
  };
  const save = async () => {
    const v = await form.validateFields();
    setSaving(true);
    try {
      if (editing === 'new') await api('/api/email/templates', { method: 'POST', body: v });
      else await api(`/api/email/templates/${(editing as Template).id}`, { method: 'PATCH', body: v });
      message.success(t('common.saved'));
      setEditing(null);
      load();
    } catch (err) {
      if (err instanceof ClientApiError && err.details?.name?.[0] === 'taken') form.setFields([{ name: 'name', errors: [t('email.templateTaken')] }]);
      else message.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      load();
    } catch (err) {
      message.error((err as Error).message);
    }
  };
  const required = (label: string) => [{ required: true, whitespace: true, message: t('common.required', { field: label }) }];

  return (
    <Card
      title={t('email.templates')}
      extra={
        <Button type="primary" icon={<PlusOutlined />} onClick={() => openForm('new')} data-testid="template-new">
          {t('email.newTemplate')}
        </Button>
      }
    >
      <Typography.Paragraph type="secondary">{t('email.templatesHint', { fields: mergeFields.map((f) => `{{${f}}}`).join(' ') })}</Typography.Paragraph>
      <Table<Template>
        rowKey="id"
        loading={loading}
        dataSource={items}
        pagination={false}
        locale={{ emptyText: t('email.noTemplates') }}
        columns={[
          { title: t('email.templateName'), dataIndex: 'name' },
          { title: t('email.subject'), dataIndex: 'subject' },
          { title: t('email.active'), render: (_, r) => <Switch size="small" checked={r.isActive} aria-label={`${t('email.active')} ${r.name}`} onChange={(v) => void run(() => api(`/api/email/templates/${r.id}`, { method: 'PATCH', body: { isActive: v } }))} /> },
          { title: t('common.updatedAt'), render: (_, r) => fmtDateTime(r.updatedAt) },
          {
            title: t('common.actions'),
            render: (_, r) => (
              <Space>
                <Button type="link" size="small" onClick={() => openForm(r)}>
                  {t('common.edit')}
                </Button>
                <Popconfirm title={t('common.confirmDelete')} onConfirm={() => void run(() => api(`/api/email/templates/${r.id}`, { method: 'DELETE' }))}>
                  <Button type="link" size="small" danger>
                    {t('common.delete')}
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />
      <Modal title={editing === 'new' ? t('email.newTemplate') : t('email.editTemplate')} open={editing !== null} onCancel={() => setEditing(null)} onOk={() => void save()} okText={t('common.save')} confirmLoading={saving} destroyOnHidden width={640}>
        <Form form={form} layout="vertical" name="email-template">
          <Form.Item name="name" label={t('email.templateName')} rules={required(t('email.templateName'))}>
            <Input maxLength={100} />
          </Form.Item>
          <Form.Item name="subject" label={t('email.subject')} rules={required(t('email.subject'))}>
            <Input maxLength={200} />
          </Form.Item>
          <Form.Item name="body" label={t('email.body')} rules={required(t('email.body'))}>
            <Input.TextArea rows={10} maxLength={20000} />
          </Form.Item>
          <Form.Item name="isActive" label={t('email.active')} valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  );
}
