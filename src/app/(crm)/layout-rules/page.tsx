/**
 * 布局规则页（设置 › 布局规则，需 validation.manage）：按对象维护“满足条件时显示 / 必填哪些字段”的规则。
 * Layout rules page (Setup › Layout rules, validation.manage): per-entity rules of which fields to show or require when
 * conditions hold.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { App, Button, Card, Form, Input, Modal, Popconfirm, Segmented, Select, Space, Switch, Table, Tag, Typography } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { t, tEnum, type MessageKey } from '@/i18n';
import { api, ClientApiError } from '@/lib/api';
import { clearLayoutRules, type LayoutEntity, type LayoutRule } from '@/lib/layout-rules';
import { pickValues } from '@/lib/picklists';

const ENTITIES: LayoutEntity[] = ['LEAD', 'ACCOUNT', 'CONTACT', 'DEAL'];
/** 枚举值的翻译前缀 / enum translation prefixes */
const ENUM_PREFIX: Record<string, string> = { status: 'leadStatus', source: 'leadSource', stage: 'dealStage', industry: 'industry' };

/** 字段目录 / catalogue */
interface Catalog {
  conditions: Record<string, { type: string; values?: string[]; label: string | null; ops: string[] }>;
  targets: { key: string; label: string | null }[];
}

/** 字段名称（自定义字段用名称，其余用工作流字段名）/ field label */
const labelOf = (cat: Catalog | null, key: string, entity: LayoutEntity) => {
  const custom = cat?.conditions[key]?.label ?? cat?.targets.find((x) => x.key === key)?.label;
  if (custom) return custom;
  if (key.startsWith('custom.')) return t('layoutRules.deletedField');
  if (key === 'isPrimary') return t('contacts.isPrimary');
  // 客户的名称与线索、商机不同 / the account name label differs from leads and deals
  if (key === 'name' && entity === 'ACCOUNT') return t('accounts.name');
  return t(`workflows.field.${key}` as MessageKey);
};
/** 值的名称 / value label */
const valueLabel = (key: string, v: string) => (v === 'true' ? t('common.yes') : v === 'false' ? t('common.no') : ENUM_PREFIX[key] ? tEnum(ENUM_PREFIX[key]!, v) : v);

interface FormValues {
  name: string;
  entity: LayoutEntity;
  conditions: LayoutRule['conditions'];
  showFields: string[];
  requireFields: string[];
  isActive: boolean;
}

export default function LayoutRulesPage() {
  const { message } = App.useApp();
  const [entity, setEntity] = useState<LayoutEntity>('DEAL');
  const [items, setItems] = useState<LayoutRule[]>([]);
  const [catalogs, setCatalogs] = useState<Partial<Record<LayoutEntity, Catalog>>>({});
  const [editing, setEditing] = useState<LayoutRule | 'new' | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<FormValues>();
  const formEntity = (Form.useWatch('entity', form) ?? entity) as LayoutEntity;
  const conditions = (Form.useWatch('conditions', form) ?? []) as LayoutRule['conditions'];

  const load = useCallback(() => {
    api<{ items: LayoutRule[] }>(`/api/layout-rules?entity=${entity}`)
      .then((r) => setItems(r.items))
      .catch((err: Error) => message.error(err.message));
  }, [entity, message]);
  useEffect(load, [load]);
  // 读取对象的字段目录（每个对象一次）/ load an entity's catalogue once
  useEffect(() => {
    for (const e of [entity, formEntity]) {
      if (catalogs[e]) continue;
      api<Catalog>(`/api/layout-rules/fields?entity=${e}`)
        .then((c) => setCatalogs((m) => ({ ...m, [e]: c })))
        .catch(() => undefined);
    }
  }, [entity, formEntity, catalogs]);
  const cat = catalogs[formEntity] ?? null;
  const listCat = catalogs[entity] ?? null;

  const openForm = (r: LayoutRule | 'new') => {
    form.resetFields();
    form.setFieldsValue(r === 'new' ? { name: '', entity, conditions: [{ field: '', op: 'EQUALS' }], showFields: [], requireFields: [], isActive: true } : { name: r.name, entity: r.entity, conditions: r.conditions, showFields: r.showFields, requireFields: r.requireFields, isActive: r.isActive });
    setEditing(r);
  };
  const save = async () => {
    const v = await form.validateFields();
    const body = { ...v, conditions: v.conditions.map((c) => (c.op === 'IS_EMPTY' || c.op === 'NOT_EMPTY' ? { field: c.field, op: c.op } : { field: c.field, op: c.op, value: c.value })) };
    setSaving(true);
    try {
      if (editing === 'new') await api('/api/layout-rules', { method: 'POST', body });
      else await api(`/api/layout-rules/${(editing as LayoutRule).id}`, { method: 'PATCH', body: { ...body, entity: undefined } });
      clearLayoutRules();
      message.success(t('common.saved'));
      setEditing(null);
      load();
    } catch (err) {
      if (err instanceof ClientApiError && err.details?.name?.[0] === 'taken') form.setFields([{ name: 'name', errors: [t('layoutRules.taken')] }]);
      else message.error((err as Error).message);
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
  const conditionText = (c: LayoutRule['conditions'][number], e: LayoutEntity) => `${labelOf(listCat, c.field, e)} ${t(`workflows.op.${c.op}` as MessageKey)}${c.value ? ` ${valueLabel(c.field, c.value)}` : ''}`;
  const targetOptions = (cat?.targets ?? []).filter((x) => !conditions.some((c) => c.field === x.key)).map((x) => ({ value: x.key, label: labelOf(cat, x.key, formEntity) }));

  return (
    <Card
      title={t('layoutRules.title')}
      extra={
        <Button type="primary" icon={<PlusOutlined />} onClick={() => openForm('new')} data-testid="layout-rule-new">
          {t('layoutRules.new')}
        </Button>
      }
    >
      <Typography.Paragraph type="secondary">{t('layoutRules.hint')}</Typography.Paragraph>
      <Segmented style={{ marginBottom: 16 }} value={entity} onChange={(v) => setEntity(v as LayoutEntity)} options={ENTITIES.map((e) => ({ value: e, label: t(`layoutRules.entity.${e}` as MessageKey) }))} />
      <Table<LayoutRule>
        rowKey="id"
        dataSource={items}
        pagination={false}
        locale={{ emptyText: t('layoutRules.none') }}
        columns={[
          { title: t('layoutRules.name'), dataIndex: 'name' },
          { title: t('layoutRules.when'), render: (_, r) => r.conditions.map((c, i) => <div key={i}>{conditionText(c, r.entity)}</div>) },
          { title: t('layoutRules.show'), render: (_, r) => r.showFields.map((f) => <Tag key={f}>{labelOf(listCat, f, r.entity)}</Tag>) },
          { title: t('layoutRules.require'), render: (_, r) => r.requireFields.map((f) => <Tag key={f} color="red">{labelOf(listCat, f, r.entity)}</Tag>) },
          { title: t('layoutRules.active'), render: (_, r) => <Switch size="small" checked={r.isActive} aria-label={`${t('layoutRules.active')} ${r.name}`} onChange={(v) => void run(() => api(`/api/layout-rules/${r.id}`, { method: 'PATCH', body: { isActive: v } }))} /> },
          {
            title: t('common.actions'),
            render: (_, r) => (
              <Space>
                <Button type="link" size="small" onClick={() => openForm(r)}>
                  {t('common.edit')}
                </Button>
                <Popconfirm title={t('common.confirmDelete')} onConfirm={() => void run(() => api(`/api/layout-rules/${r.id}`, { method: 'DELETE' }))}>
                  <Button type="link" size="small" danger>
                    {t('common.delete')}
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />
      <Modal title={editing === 'new' ? t('layoutRules.new') : t('layoutRules.edit')} open={editing !== null} onCancel={() => setEditing(null)} onOk={() => void save()} okText={t('common.save')} confirmLoading={saving} destroyOnHidden width={760}>
        <Form form={form} layout="vertical" name="layout-rule">
          <Space align="start" wrap>
            <Form.Item name="name" label={t('layoutRules.name')} rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('layoutRules.name') }) }]}>
              <Input maxLength={100} style={{ width: 260 }} />
            </Form.Item>
            <Form.Item name="entity" label={t('layoutRules.entityLabel')}>
              <Select
                aria-label={t('layoutRules.entityLabel')}
                style={{ width: 140 }}
                disabled={editing !== 'new'}
                options={ENTITIES.map((e) => ({ value: e, label: t(`layoutRules.entity.${e}` as MessageKey) }))}
                onChange={() => form.setFieldsValue({ conditions: [{ field: '', op: 'EQUALS' }], showFields: [], requireFields: [] })}
              />
            </Form.Item>
            <Form.Item name="isActive" label={t('layoutRules.active')} valuePropName="checked">
              <Switch />
            </Form.Item>
          </Space>
          <Typography.Title level={5}>{t('layoutRules.when')}</Typography.Title>
          <Form.List name="conditions">
            {(rows, { add, remove }) => (
              <div data-testid="layout-conditions">
                {rows.map((row, i) => {
                  const c = conditions[row.name];
                  const def = c?.field ? cat?.conditions[c.field] : undefined;
                  const label = `${i + 1}`;
                  return (
                    <Space key={row.key} align="start" wrap style={{ display: 'flex' }}>
                      <Form.Item name={[row.name, 'field']} style={{ width: 180 }} rules={[{ required: true, message: t('common.required', { field: t('layoutRules.field') }) }]}>
                        <Select
                          aria-label={`${t('layoutRules.field')} ${label}`}
                          options={Object.keys(cat?.conditions ?? {}).map((k) => ({ value: k, label: labelOf(cat, k, formEntity) }))}
                          onChange={(f: string) => {
                            const next = [...conditions];
                            next[row.name] = { field: f, op: (cat?.conditions[f]?.ops[0] ?? 'IS_EMPTY') as LayoutRule['conditions'][number]['op'] };
                            form.setFieldValue('conditions', next);
                          }}
                        />
                      </Form.Item>
                      <Form.Item name={[row.name, 'op']} style={{ width: 120 }}>
                        <Select aria-label={`${t('layoutRules.op')} ${label}`} options={(def?.ops ?? []).map((o) => ({ value: o, label: t(`workflows.op.${o}` as MessageKey) }))} />
                      </Form.Item>
                      {def && (c?.op === 'EQUALS' || c?.op === 'NOT_EQUALS') && (
                        <Form.Item name={[row.name, 'value']} style={{ width: 200 }} rules={[{ required: true, message: t('common.required', { field: t('layoutRules.value') }) }]}>
                          <Select
                            aria-label={`${t('layoutRules.value')} ${label}`}
                            // 下拉字段按组织配置显示（从未配置的自定义阶段不列出，#84）/ picklists follow the organization's setup (never-configured custom stages hidden, #84)
                            options={(ENUM_PREFIX[c.field] ? pickValues(ENUM_PREFIX[c.field]!, def.values ?? [], 'all', c.value) : (def.values ?? [])).map((v) => ({ value: v, label: valueLabel(c.field, v) }))}
                          />
                        </Form.Item>
                      )}
                      <Button icon={<DeleteOutlined />} disabled={rows.length === 1} aria-label={`${t('layoutRules.removeCondition')} ${label}`} onClick={() => remove(row.name)} />
                    </Space>
                  );
                })}
                {rows.length < 5 && (
                  <Button size="small" type="dashed" icon={<PlusOutlined />} onClick={() => add({ field: '', op: 'EQUALS' })}>
                    {t('layoutRules.addCondition')}
                  </Button>
                )}
              </div>
            )}
          </Form.List>
          <Form.Item name="showFields" label={t('layoutRules.show')} extra={t('layoutRules.showHint')} style={{ marginTop: 16 }}>
            <Select mode="multiple" aria-label={t('layoutRules.show')} options={targetOptions} />
          </Form.Item>
          <Form.Item name="requireFields" label={t('layoutRules.require')} extra={t('layoutRules.requireHint')}>
            <Select mode="multiple" aria-label={t('layoutRules.require')} options={targetOptions} />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  );
}
