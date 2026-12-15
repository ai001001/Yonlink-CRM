/**
 * 打印模板页（设置 › 打印模板，需 printtemplate.manage，#100）：为报价单与发票新建、编辑、删除打印模板，设置默认模板；
 * 编辑时右侧实时预览抬头、标题、主题色、页脚与签字栏。
 * Print templates page (Setup › Print templates, printtemplate.manage, #100): create, edit and delete print templates
 * for quotes and invoices and set the default; the form previews the header, title, colour, footer and signatures.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { App, Button, Card, ColorPicker, Form, Input, Modal, Popconfirm, Segmented, Space, Switch, Table, Tag, Typography } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { accentOf, PrintFooter, PrintHeaderText, type PrintDocType, type PrintTemplate } from '@/components/PrintTemplate';
import { t } from '@/i18n';
import { api, ClientApiError } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';

type Row = PrintTemplate & { updatedAt: string };
type Values = Omit<PrintTemplate, 'id' | 'docType'>;

const TITLE_KEY = { QUOTE: 'quotes.printTitle', INVOICE: 'invoices.printTitle' } as const;
const EMPTY: Values = { name: '', isDefault: false, title: null, header: null, footer: null, accentColor: '#1677ff', showSignature: false, showNotes: true };

export default function PrintTemplatesPage() {
  const { message } = App.useApp();
  const [docType, setDocType] = useState<PrintDocType>('QUOTE');
  const [items, setItems] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Row | 'new' | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<Values>();
  const preview = Form.useWatch([], form) as Values | undefined;

  const load = useCallback(() => {
    api<Row[]>(`/api/print-templates?docType=${docType}`)
      .then(setItems)
      .catch((err: Error) => message.error(err.message))
      .finally(() => setLoading(false));
  }, [docType, message]);
  useEffect(load, [load]);

  const openForm = (r: Row | 'new') => {
    form.resetFields();
    form.setFieldsValue(r === 'new' ? EMPTY : { name: r.name, isDefault: r.isDefault, title: r.title, header: r.header, footer: r.footer, accentColor: r.accentColor, showSignature: r.showSignature, showNotes: r.showNotes });
    setEditing(r);
  };
  const save = async () => {
    const v = await form.validateFields();
    // 空文本保存为 null / blank text is saved as null
    const body = { ...v, title: v.title?.trim() || null, header: v.header?.trim() || null, footer: v.footer?.trim() || null };
    setSaving(true);
    try {
      if (editing === 'new') await api('/api/print-templates', { method: 'POST', body: { docType, ...body } });
      else await api(`/api/print-templates/${(editing as Row).id}`, { method: 'PATCH', body });
      message.success(t('common.saved'));
      setEditing(null);
      load();
    } catch (err) {
      if (err instanceof ClientApiError && err.details?.name?.[0] === 'taken') form.setFields([{ name: 'name', errors: [t('printTemplates.taken')] }]);
      else if (err instanceof ClientApiError && err.details?.templates?.[0] === 'limit') message.error(t('printTemplates.limit'));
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

  const shown: PrintTemplate | null = preview ? { id: '', docType, ...EMPTY, ...preview, accentColor: preview.accentColor || EMPTY.accentColor } : null;

  return (
    <Card
      title={t('printTemplates.title')}
      extra={
        <Button type="primary" icon={<PlusOutlined />} onClick={() => openForm('new')} data-testid="print-template-new">
          {t('printTemplates.new')}
        </Button>
      }
    >
      <Typography.Paragraph type="secondary">{t('printTemplates.hint')}</Typography.Paragraph>
      <Segmented<PrintDocType>
        style={{ marginBottom: 12 }}
        value={docType}
        onChange={(v) => {
          setLoading(true);
          setDocType(v);
        }}
        options={[
          { value: 'QUOTE', label: t('printTemplates.doc.QUOTE') },
          { value: 'INVOICE', label: t('printTemplates.doc.INVOICE') },
        ]}
      />
      <Table<Row>
        rowKey="id"
        loading={loading}
        dataSource={items}
        pagination={false}
        locale={{ emptyText: t('printTemplates.empty') }}
        columns={[
          {
            title: t('printTemplates.name'),
            render: (_, r) => (
              <Space>
                {r.name}
                {r.isDefault && <Tag color="blue">{t('printTemplates.default')}</Tag>}
              </Space>
            ),
          },
          { title: t('printTemplates.docTitle'), render: (_, r) => r.title ?? t(TITLE_KEY[r.docType]) },
          { title: t('printTemplates.color'), render: (_, r) => <Tag color={r.accentColor}>{r.accentColor}</Tag> },
          { title: t('common.updatedAt'), render: (_, r) => fmtDateTime(r.updatedAt) },
          {
            title: t('common.actions'),
            render: (_, r) => (
              <Space>
                <Button type="link" size="small" onClick={() => openForm(r)}>
                  {t('common.edit')}
                </Button>
                {!r.isDefault && (
                  <Button type="link" size="small" onClick={() => void run(() => api(`/api/print-templates/${r.id}`, { method: 'PATCH', body: { isDefault: true } }))}>
                    {t('printTemplates.makeDefault')}
                  </Button>
                )}
                <Popconfirm title={t('common.confirmDelete')} onConfirm={() => void run(() => api(`/api/print-templates/${r.id}`, { method: 'DELETE' }))}>
                  <Button type="link" size="small" danger>
                    {t('common.delete')}
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />
      <Modal
        title={editing === 'new' ? t('printTemplates.new') : t('printTemplates.edit')}
        open={editing !== null}
        onCancel={() => setEditing(null)}
        onOk={() => void save()}
        okText={t('common.save')}
        confirmLoading={saving}
        destroyOnHidden
        width={960}
      >
        <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
          <Form form={form} layout="vertical" name="print-template" style={{ flex: '1 1 360px' }}>
            <Form.Item name="name" label={t('printTemplates.name')} rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('printTemplates.name') }) }]}>
              <Input maxLength={100} />
            </Form.Item>
            <Form.Item name="title" label={t('printTemplates.docTitle')} extra={t('printTemplates.docTitleHint')}>
              <Input maxLength={60} placeholder={t(TITLE_KEY[docType])} />
            </Form.Item>
            <Form.Item name="header" label={t('printTemplates.header')} extra={t('printTemplates.headerHint')}>
              <Input.TextArea rows={3} maxLength={1000} />
            </Form.Item>
            <Form.Item name="footer" label={t('printTemplates.footer')} extra={t('printTemplates.footerHint')}>
              <Input.TextArea rows={4} maxLength={3000} />
            </Form.Item>
            <Form.Item name="accentColor" label={t('printTemplates.color')} getValueFromEvent={(c: { toHexString: () => string }) => c.toHexString()}>
              <ColorPicker disabledAlpha showText />
            </Form.Item>
            <Space size="large" wrap>
              <Form.Item name="showNotes" label={t('printTemplates.showNotes')} valuePropName="checked">
                <Switch />
              </Form.Item>
              <Form.Item name="showSignature" label={t('printTemplates.showSignature')} valuePropName="checked">
                <Switch />
              </Form.Item>
              <Form.Item name="isDefault" label={t('printTemplates.default')} valuePropName="checked">
                <Switch />
              </Form.Item>
            </Space>
          </Form>
          {/* 预览 / preview */}
          <div style={{ flex: '1 1 360px', border: '1px solid #f0f0f0', padding: 16, background: '#fff' }} data-testid="print-template-preview">
            <Typography.Text type="secondary">{t('printTemplates.preview')}</Typography.Text>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginTop: 8 }}>
              <div>
                <Typography.Title level={5} style={{ margin: 0 }}>
                  {t('printTemplates.previewCompany')}
                </Typography.Title>
                <PrintHeaderText template={shown} />
              </div>
              <Typography.Title level={4} style={{ margin: 0, color: accentOf(shown) }}>
                {shown?.title?.trim() || t(TITLE_KEY[docType])}
              </Typography.Title>
            </div>
            <div style={{ height: 60, margin: '12px 0', background: '#fafafa', border: '1px dashed #d9d9d9' }} />
            <PrintFooter template={shown} />
          </div>
        </div>
      </Modal>
    </Card>
  );
}
