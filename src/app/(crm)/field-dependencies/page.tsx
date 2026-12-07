/**
 * 字段依赖页（设置 › 字段依赖，需 customfield.manage）：为父字段的每个取值指定子字段（自定义下拉）可选的项。
 * Field dependencies page (Setup › Field dependencies, customfield.manage): for each parent value, choose the options a
 * child (custom picklist) may take.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { App, Button, Card, Form, Modal, Popconfirm, Segmented, Select, Space, Switch, Table, Tag, Typography } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { t, tEnum, type MessageKey } from '@/i18n';
import { api, ClientApiError } from '@/lib/api';
import { clearLayoutRules, type FieldDependency, type LayoutEntity } from '@/lib/layout-rules';
import { pickValues } from '@/lib/picklists';

const ENTITIES: LayoutEntity[] = ['LEAD', 'ACCOUNT', 'CONTACT', 'DEAL'];
/** 标准父字段的翻译前缀 / translation prefixes of standard parents */
const ENUM_PREFIX: Record<string, string> = { status: 'leadStatus', source: 'leadSource', stage: 'dealStage', industry: 'industry' };

/** 字段目录 / catalogue */
interface Catalog {
  parents: Record<string, { values: string[]; label: string | null }>;
  children: Record<string, { options: string[]; label: string }>;
}

/** 字段名称 / field label */
const fieldLabel = (cat: Catalog | null, key: string) => cat?.parents[key]?.label ?? cat?.children[key]?.label ?? (key.startsWith('custom.') ? t('layoutRules.deletedField') : t(`workflows.field.${key}` as MessageKey));
/** 父值名称 / parent value label */
const parentValueLabel = (field: string, v: string) => (ENUM_PREFIX[field] ? tEnum(ENUM_PREFIX[field]!, v) : v);

export default function FieldDependenciesPage() {
  const { message } = App.useApp();
  const [entity, setEntity] = useState<LayoutEntity>('ACCOUNT');
  const [items, setItems] = useState<FieldDependency[]>([]);
  const [catalogs, setCatalogs] = useState<Partial<Record<LayoutEntity, Catalog>>>({});
  const [editing, setEditing] = useState<FieldDependency | 'new' | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<{ parentField?: string; childField?: string; mapping: Record<string, string[]>; isActive: boolean }>();
  const parentField = Form.useWatch('parentField', form);
  const childField = Form.useWatch('childField', form);

  const load = useCallback(() => {
    api<{ items: FieldDependency[] }>(`/api/field-dependencies?entity=${entity}`)
      .then((r) => setItems(r.items))
      .catch((err: Error) => message.error(err.message));
  }, [entity, message]);
  useEffect(load, [load]);
  useEffect(() => {
    if (catalogs[entity]) return;
    api<Catalog>(`/api/field-dependencies/fields?entity=${entity}`)
      .then((c) => setCatalogs((m) => ({ ...m, [entity]: c })))
      .catch(() => undefined);
  }, [entity, catalogs]);
  const cat = catalogs[entity] ?? null;

  const openForm = (d: FieldDependency | 'new') => {
    form.resetFields();
    form.setFieldsValue(d === 'new' ? { mapping: {}, isActive: true } : { parentField: d.parentField, childField: d.childField, mapping: d.mapping, isActive: d.isActive });
    setEditing(d);
  };
  const save = async () => {
    const v = await form.validateFields();
    // 只提交设置了可选项的父值 / only parent values with options are sent
    const mapping = Object.fromEntries(Object.entries(form.getFieldValue('mapping') ?? {}).filter(([, opts]) => Array.isArray(opts) && opts.length)) as Record<string, string[]>;
    setSaving(true);
    try {
      if (editing === 'new') await api('/api/field-dependencies', { method: 'POST', body: { entity, parentField: v.parentField, childField: v.childField, mapping, isActive: v.isActive } });
      else await api(`/api/field-dependencies/${(editing as FieldDependency).id}`, { method: 'PATCH', body: { mapping, isActive: v.isActive } });
      clearLayoutRules();
      message.success(t('common.saved'));
      setEditing(null);
      load();
    } catch (err) {
      const code = err instanceof ClientApiError ? (err.details?.childField?.[0] ?? err.details?.mapping?.[0]) : undefined;
      message.error(code === 'taken' ? t('dependencies.taken') : code === 'required' ? t('dependencies.mappingRequired') : (err as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      clearLayoutRules();
      load();
    } catch (err) {
      message.error((err as Error).message);
    }
  };
  // 父字段的取值按组织配置（从未配置的自定义阶段不列出，#84）/ parent values follow the setup (never-configured custom stages hidden, #84)
  const rawParentValues = parentField ? (cat?.parents[parentField]?.values ?? []) : [];
  const parentValues = parentField && ENUM_PREFIX[parentField] ? pickValues(ENUM_PREFIX[parentField]!, rawParentValues) : rawParentValues;
  const childOptions = childField ? (cat?.children[childField]?.options ?? []) : [];

  return (
    <Card
      title={t('dependencies.title')}
      extra={
        <Button type="primary" icon={<PlusOutlined />} onClick={() => openForm('new')} data-testid="dependency-new">
          {t('dependencies.new')}
        </Button>
      }
    >
      <Typography.Paragraph type="secondary">{t('dependencies.hint')}</Typography.Paragraph>
      <Segmented style={{ marginBottom: 16 }} value={entity} onChange={(v) => setEntity(v as LayoutEntity)} options={ENTITIES.map((e) => ({ value: e, label: t(`layoutRules.entity.${e}` as MessageKey) }))} />
      <Table<FieldDependency>
        rowKey="id"
        dataSource={items}
        pagination={false}
        locale={{ emptyText: t('dependencies.none') }}
        columns={[
          { title: t('dependencies.parent'), render: (_, d) => fieldLabel(cat, d.parentField) },
          { title: t('dependencies.child'), render: (_, d) => fieldLabel(cat, d.childField) },
          {
            title: t('dependencies.mapping'),
            render: (_, d) =>
              Object.entries(d.mapping).map(([pv, opts]) => (
                <div key={pv}>
                  {parentValueLabel(d.parentField, pv)} → {opts.map((o) => <Tag key={o}>{o}</Tag>)}
                </div>
              )),
          },
          { title: t('layoutRules.active'), render: (_, d) => <Switch size="small" checked={d.isActive} aria-label={`${t('layoutRules.active')} ${fieldLabel(cat, d.childField)}`} onChange={(v) => void run(() => api(`/api/field-dependencies/${d.id}`, { method: 'PATCH', body: { isActive: v } }))} /> },
          {
            title: t('common.actions'),
            render: (_, d) => (
              <Space>
                <Button type="link" size="small" onClick={() => openForm(d)}>
                  {t('common.edit')}
                </Button>
                <Popconfirm title={t('common.confirmDelete')} onConfirm={() => void run(() => api(`/api/field-dependencies/${d.id}`, { method: 'DELETE' }))}>
                  <Button type="link" size="small" danger>
                    {t('common.delete')}
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />
      <Modal title={editing === 'new' ? t('dependencies.new') : t('dependencies.edit')} open={editing !== null} onCancel={() => setEditing(null)} onOk={() => void save()} okText={t('common.save')} confirmLoading={saving} destroyOnHidden width={720}>
        <Form form={form} layout="vertical" name="field-dependency">
          <Space align="start" wrap>
            <Form.Item name="parentField" label={t('dependencies.parent')} rules={[{ required: true, message: t('common.required', { field: t('dependencies.parent') }) }]}>
              <Select
                aria-label={t('dependencies.parent')}
                style={{ width: 220 }}
                disabled={editing !== 'new'}
                options={Object.keys(cat?.parents ?? {}).map((k) => ({ value: k, label: fieldLabel(cat, k) }))}
                onChange={() => form.setFieldValue('mapping', {})}
              />
            </Form.Item>
            <Form.Item name="childField" label={t('dependencies.child')} rules={[{ required: true, message: t('common.required', { field: t('dependencies.child') }) }]}>
              <Select
                aria-label={t('dependencies.child')}
                style={{ width: 220 }}
                disabled={editing !== 'new'}
                options={Object.keys(cat?.children ?? {})
                  .filter((k) => k !== parentField)
                  .map((k) => ({ value: k, label: fieldLabel(cat, k) }))}
                onChange={() => form.setFieldValue('mapping', {})}
              />
            </Form.Item>
            <Form.Item name="isActive" label={t('layoutRules.active')} valuePropName="checked">
              <Switch />
            </Form.Item>
          </Space>
          {parentField && childField && (
            <>
              <Typography.Paragraph type="secondary">{t('dependencies.mappingHint')}</Typography.Paragraph>
              {parentValues.map((pv) => (
                <Form.Item key={pv} name={['mapping', pv]} label={parentValueLabel(parentField, pv)}>
                  <Select mode="multiple" allowClear aria-label={`${t('dependencies.optionsFor')} ${parentValueLabel(parentField, pv)}`} options={childOptions.map((o) => ({ value: o, label: o }))} />
                </Form.Item>
              ))}
            </>
          )}
        </Form>
      </Modal>
    </Card>
  );
}
