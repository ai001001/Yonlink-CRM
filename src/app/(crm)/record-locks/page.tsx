/**
 * 记录锁定规则页（设置 › 记录锁定，需 validation.manage，#90）：按对象维护“满足条件时锁定记录”的规则与豁免角色。
 * Record lock rules page (Setup › Record locking, validation.manage, #90): per-entity rules that lock records when
 * conditions hold, with exempt roles.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { App, Button, Card, Form, Input, Modal, Popconfirm, Segmented, Select, Space, Switch, Table, Tag, Typography } from 'antd';
import { DeleteOutlined, LockOutlined, PlusOutlined } from '@ant-design/icons';
import { t, tEnum, type MessageKey } from '@/i18n';
import { api, ClientApiError } from '@/lib/api';
import { pickValues } from '@/lib/picklists';

type Entity = 'LEAD' | 'ACCOUNT' | 'DEAL';
type Op = 'EQUALS' | 'NOT_EQUALS' | 'IS_EMPTY' | 'NOT_EMPTY';
type Role = 'MANAGER' | 'SALES' | 'READONLY';

const ENTITIES: Entity[] = ['LEAD', 'ACCOUNT', 'DEAL'];
const ROLES: Role[] = ['MANAGER', 'SALES', 'READONLY'];
/** 枚举值的翻译前缀 / enum translation prefixes */
const ENUM_PREFIX: Record<string, string> = { status: 'leadStatus', source: 'leadSource', stage: 'dealStage', industry: 'industry' };

/** 锁定规则 / a lock rule */
interface LockRule {
  id: string;
  name: string;
  entity: Entity;
  conditions: { field: string; op: Op; value?: string }[];
  exemptRoles: Role[];
  isActive: boolean;
}

/** 条件字段目录（与布局规则共用）/ condition catalogue (shared with layout rules) */
interface Catalog {
  conditions: Record<string, { type: string; values?: string[]; label: string | null; ops: Op[] }>;
}

/** 字段名称 / field label */
const labelOf = (cat: Catalog | null, key: string, entity: Entity) => {
  const custom = cat?.conditions[key]?.label;
  if (custom) return custom;
  if (key.startsWith('custom.')) return t('layoutRules.deletedField');
  if (key === 'name' && entity === 'ACCOUNT') return t('accounts.name');
  return t(`workflows.field.${key}` as MessageKey);
};
/** 值的名称 / value label */
const valueLabel = (key: string, v: string) => (v === 'true' ? t('common.yes') : v === 'false' ? t('common.no') : ENUM_PREFIX[key] ? tEnum(ENUM_PREFIX[key]!, v) : v);

interface FormValues {
  name: string;
  entity: Entity;
  conditions: LockRule['conditions'];
  exemptRoles: Role[];
  isActive: boolean;
}

export default function RecordLocksPage() {
  const { message } = App.useApp();
  const [entity, setEntity] = useState<Entity>('DEAL');
  const [items, setItems] = useState<LockRule[]>([]);
  const [catalogs, setCatalogs] = useState<Partial<Record<Entity, Catalog>>>({});
  const [editing, setEditing] = useState<LockRule | 'new' | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<FormValues>();
  const formEntity = (Form.useWatch('entity', form) ?? entity) as Entity;
  const conditions = (Form.useWatch('conditions', form) ?? []) as LockRule['conditions'];

  const load = useCallback(() => {
    api<{ items: LockRule[] }>(`/api/record-locks?entity=${entity}`)
      .then((r) => setItems(r.items))
      .catch((err: Error) => message.error(err.message));
  }, [entity, message]);
  useEffect(load, [load]);
  // 读取对象的条件字段（每个对象一次）/ load an entity's condition fields once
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

  const openForm = (r: LockRule | 'new') => {
    form.resetFields();
    form.setFieldsValue(r === 'new' ? { name: '', entity, conditions: [{ field: '', op: 'EQUALS' }], exemptRoles: [], isActive: true } : { name: r.name, entity: r.entity, conditions: r.conditions, exemptRoles: r.exemptRoles, isActive: r.isActive });
    setEditing(r);
  };
  const save = async () => {
    const v = await form.validateFields();
    const body = { ...v, conditions: v.conditions.map((c) => (c.op === 'IS_EMPTY' || c.op === 'NOT_EMPTY' ? { field: c.field, op: c.op } : { field: c.field, op: c.op, value: c.value })) };
    setSaving(true);
    try {
      if (editing === 'new') await api('/api/record-locks', { method: 'POST', body });
      else await api(`/api/record-locks/${(editing as LockRule).id}`, { method: 'PATCH', body: { ...body, entity: undefined } });
      message.success(t('common.saved'));
      setEditing(null);
      load();
    } catch (err) {
      if (err instanceof ClientApiError && err.details?.name?.[0] === 'taken') form.setFields([{ name: 'name', errors: [t('recordLocks.taken')] }]);
      else if (err instanceof ClientApiError && err.details?.rules?.[0] === 'limit') message.error(t('recordLocks.limit'));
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
  const conditionText = (c: LockRule['conditions'][number], e: Entity) => `${labelOf(listCat, c.field, e)} ${t(`workflows.op.${c.op}` as MessageKey)}${c.value ? ` ${valueLabel(c.field, c.value)}` : ''}`;

  return (
    <Card
      title={
        <Space>
          <LockOutlined />
          {t('recordLocks.title')}
        </Space>
      }
      extra={
        <Button type="primary" icon={<PlusOutlined />} onClick={() => openForm('new')} data-testid="record-lock-new">
          {t('recordLocks.new')}
        </Button>
      }
    >
      <Typography.Paragraph type="secondary">{t('recordLocks.hint')}</Typography.Paragraph>
      <Segmented style={{ marginBottom: 16 }} value={entity} onChange={(v) => setEntity(v as Entity)} options={ENTITIES.map((e) => ({ value: e, label: t(`layoutRules.entity.${e}` as MessageKey) }))} />
      <Table<LockRule>
        rowKey="id"
        data-testid="record-lock-table"
        dataSource={items}
        pagination={false}
        scroll={{ x: 'max-content' }}
        locale={{ emptyText: t('recordLocks.none') }}
        columns={[
          { title: t('layoutRules.name'), dataIndex: 'name' },
          { title: t('layoutRules.when'), render: (_, r) => r.conditions.map((c, i) => <div key={i}>{conditionText(c, r.entity)}</div>) },
          {
            title: t('recordLocks.exempt'),
            render: (_, r) => (
              <>
                <Tag color="blue">{t('role.ADMIN')}</Tag>
                {r.exemptRoles.map((x) => (
                  <Tag key={x} color="blue">
                    {t(`role.${x}` as MessageKey)}
                  </Tag>
                ))}
              </>
            ),
          },
          { title: t('layoutRules.active'), render: (_, r) => <Switch size="small" checked={r.isActive} aria-label={`${t('layoutRules.active')} ${r.name}`} onChange={(v) => void run(() => api(`/api/record-locks/${r.id}`, { method: 'PATCH', body: { isActive: v } }))} /> },
          {
            title: t('common.actions'),
            render: (_, r) => (
              <Space>
                <Button type="link" size="small" onClick={() => openForm(r)}>
                  {t('common.edit')}
                </Button>
                <Popconfirm title={t('common.confirmDelete')} onConfirm={() => void run(() => api(`/api/record-locks/${r.id}`, { method: 'DELETE' }))}>
                  <Button type="link" size="small" danger>
                    {t('common.delete')}
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />
      <Modal title={editing === 'new' ? t('recordLocks.new') : t('recordLocks.edit')} open={editing !== null} onCancel={() => setEditing(null)} onOk={() => void save()} okText={t('common.save')} confirmLoading={saving} destroyOnHidden width={760}>
        <Form form={form} layout="vertical" name="record-lock">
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
                onChange={() => form.setFieldsValue({ conditions: [{ field: '', op: 'EQUALS' }] })}
              />
            </Form.Item>
            <Form.Item name="isActive" label={t('layoutRules.active')} valuePropName="checked">
              <Switch />
            </Form.Item>
          </Space>
          <Typography.Title level={5}>{t('recordLocks.when')}</Typography.Title>
          <Form.List name="conditions">
            {(rows, { add, remove }) => (
              <div data-testid="lock-conditions">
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
                            next[row.name] = { field: f, op: cat?.conditions[f]?.ops[0] ?? 'IS_EMPTY' };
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
          <Form.Item name="exemptRoles" label={t('recordLocks.exempt')} extra={t('recordLocks.exemptHint')} style={{ marginTop: 16 }}>
            <Select mode="multiple" aria-label={t('recordLocks.exempt')} options={ROLES.map((r) => ({ value: r, label: t(`role.${r}` as MessageKey) }))} />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  );
}
