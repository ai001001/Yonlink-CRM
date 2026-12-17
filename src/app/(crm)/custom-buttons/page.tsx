/**
 * 自定义按钮页（设置 › 自定义按钮，需 customfield.manage，#103）：为线索、客户、商机定义打开外部链接的按钮，
 * URL 模板可插入合并字段，可限定可见角色、启停与排序。
 * Custom buttons page (Setup › Custom buttons, customfield.manage, #103): define buttons opening external links for
 * leads, accounts and deals; URL templates take merge fields; roles, active flag and order are configurable.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { App, Button, Card, Form, Input, InputNumber, Modal, Popconfirm, Segmented, Select, Space, Switch, Table, Tag, Typography } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { t, tEnum, type MessageKey } from '@/i18n';
import { api, ClientApiError } from '@/lib/api';

type Entity = 'LEAD' | 'ACCOUNT' | 'DEAL';
interface Row {
  id: string;
  entity: Entity;
  label: string;
  urlTemplate: string;
  roles: string[];
  isActive: boolean;
  position: number;
}
type Values = Omit<Row, 'id' | 'entity'>;
interface MergeFields {
  standard: string[];
  custom: { field: string; label: string }[];
}

const ROLES = ['ADMIN', 'MANAGER', 'SALES', 'READONLY'];

export default function CustomButtonsPage() {
  const { message } = App.useApp();
  const [entity, setEntity] = useState<Entity>('LEAD');
  const [items, setItems] = useState<Row[]>([]);
  const [fields, setFields] = useState<MergeFields>({ standard: [], custom: [] });
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Row | 'new' | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<Values>();

  const load = useCallback(() => {
    api<{ items: Row[]; mergeFields: MergeFields }>(`/api/custom-buttons?entity=${entity}`)
      .then((r) => {
        setItems(r.items);
        setFields(r.mergeFields);
      })
      .catch((err: Error) => message.error(err.message))
      .finally(() => setLoading(false));
  }, [entity, message]);
  useEffect(load, [load]);

  const openForm = (r: Row | 'new') => {
    form.resetFields();
    form.setFieldsValue(r === 'new' ? { label: '', urlTemplate: 'https://', roles: [], isActive: true, position: items.length } : { label: r.label, urlTemplate: r.urlTemplate, roles: r.roles, isActive: r.isActive, position: r.position });
    setEditing(r);
  };
  const save = async () => {
    const v = await form.validateFields();
    setSaving(true);
    try {
      if (editing === 'new') await api('/api/custom-buttons', { method: 'POST', body: { entity, ...v } });
      else await api(`/api/custom-buttons/${(editing as Row).id}`, { method: 'PATCH', body: v });
      message.success(t('common.saved'));
      setEditing(null);
      load();
    } catch (err) {
      const d = err instanceof ClientApiError ? err.details : undefined;
      if (d?.label?.[0] === 'taken') form.setFields([{ name: 'label', errors: [t('customButtons.taken')] }]);
      else if (d?.urlTemplate?.[0]) form.setFields([{ name: 'urlTemplate', errors: [t(`customButtons.error.${d.urlTemplate[0]}` as MessageKey)] }]);
      else if (d?.buttons?.[0] === 'limit') message.error(t('customButtons.limit'));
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
  /** 在模板末尾插入合并字段 / append a merge field to the template */
  const insert = (field: string) => form.setFieldValue('urlTemplate', `${form.getFieldValue('urlTemplate') ?? ''}{{${field}}}`);

  return (
    <Card
      title={t('customButtons.title')}
      extra={
        <Button type="primary" icon={<PlusOutlined />} onClick={() => openForm('new')} data-testid="custom-button-new">
          {t('customButtons.new')}
        </Button>
      }
    >
      <Typography.Paragraph type="secondary">{t('customButtons.hint')}</Typography.Paragraph>
      <Segmented<Entity>
        style={{ marginBottom: 12 }}
        value={entity}
        onChange={(v) => {
          setLoading(true);
          setEntity(v);
        }}
        options={[
          { value: 'LEAD', label: t('nav.leads') },
          { value: 'ACCOUNT', label: t('nav.accounts') },
          { value: 'DEAL', label: t('nav.deals') },
        ]}
      />
      <Table<Row>
        rowKey="id"
        loading={loading}
        dataSource={items}
        pagination={false}
        locale={{ emptyText: t('customButtons.empty') }}
        columns={[
          { title: t('customButtons.label'), dataIndex: 'label' },
          { title: t('customButtons.url'), render: (_, r) => <Typography.Text code style={{ wordBreak: 'break-all' }}>{r.urlTemplate}</Typography.Text> },
          { title: t('customButtons.roles'), render: (_, r) => (r.roles.length ? r.roles.map((x) => <Tag key={x}>{tEnum('role', x)}</Tag>) : t('customButtons.allRoles')) },
          { title: t('customButtons.active'), render: (_, r) => <Switch size="small" checked={r.isActive} aria-label={`${t('customButtons.active')} ${r.label}`} onChange={(v) => void run(() => api(`/api/custom-buttons/${r.id}`, { method: 'PATCH', body: { isActive: v } }))} /> },
          {
            title: t('common.actions'),
            render: (_, r) => (
              <Space>
                <Button type="link" size="small" onClick={() => openForm(r)}>
                  {t('common.edit')}
                </Button>
                <Popconfirm title={t('common.confirmDelete')} onConfirm={() => void run(() => api(`/api/custom-buttons/${r.id}`, { method: 'DELETE' }))}>
                  <Button type="link" size="small" danger>
                    {t('common.delete')}
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />
      <Modal title={editing === 'new' ? t('customButtons.new') : t('customButtons.edit')} open={editing !== null} onCancel={() => setEditing(null)} onOk={() => void save()} okText={t('common.save')} confirmLoading={saving} destroyOnHidden width={680}>
        <Form form={form} layout="vertical" name="custom-button">
          <Form.Item name="label" label={t('customButtons.label')} rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('customButtons.label') }) }]}>
            <Input maxLength={40} />
          </Form.Item>
          <Form.Item name="urlTemplate" label={t('customButtons.url')} extra={t('customButtons.urlHint')} rules={[{ required: true, message: t('common.required', { field: t('customButtons.url') }) }]}>
            <Input.TextArea rows={2} maxLength={2000} />
          </Form.Item>
          <Space wrap size={[4, 4]} style={{ marginBottom: 12 }} data-testid="merge-fields">
            <Typography.Text type="secondary">{t('customButtons.insert')}</Typography.Text>
            {fields.standard.map((f) => (
              <Tag key={f} style={{ cursor: 'pointer' }} onClick={() => insert(f)}>{`{{${f}}}`}</Tag>
            ))}
            {fields.custom.map((f) => (
              <Tag key={f.field} color="blue" style={{ cursor: 'pointer' }} onClick={() => insert(f.field)}>
                {f.label}
              </Tag>
            ))}
          </Space>
          <Form.Item name="roles" label={t('customButtons.roles')} extra={t('customButtons.rolesHint')}>
            <Select mode="multiple" aria-label={t('customButtons.roles')} options={ROLES.map((r) => ({ value: r, label: tEnum('role', r) }))} />
          </Form.Item>
          <Space size="large">
            <Form.Item name="position" label={t('customButtons.position')}>
              <InputNumber min={0} max={100} precision={0} />
            </Form.Item>
            <Form.Item name="isActive" label={t('customButtons.active')} valuePropName="checked">
              <Switch />
            </Form.Item>
          </Space>
        </Form>
      </Modal>
    </Card>
  );
}
