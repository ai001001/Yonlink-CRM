/**
 * 工作流规则页：规则列表（对象、触发时机、条件、动作、启停、执行次数）与新建/编辑弹窗。
 * 所有用户可查看；有 workflow.manage（管理员、经理）时可新建、编辑、启停、删除。
 * Workflow rules page: the rule list (entity, trigger, conditions, actions, on/off, runs) and the create/edit dialog.
 * Everyone can view; users with workflow.manage (admins, managers) can create, edit, toggle and delete.
 * 对象可选启用的自定义模块（#75b），其字段由模块定义生成，与服务端目录一致。
 * Active custom modules can be chosen as the entity (#75b); their fields come from the module definition, matching the
 * server catalogue.
 */
'use client';

import { useEffect, useState } from 'react';
import { App, Button, Card, DatePicker, Form, Input, InputNumber, Modal, Popconfirm, Segmented, Select, Space, Switch, Table, Tag, Typography } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { usePermissions } from '@/components/AuthProvider';
import { CampaignSelect } from '@/components/CampaignSelect';
import { RecordSelect } from '@/components/RecordSelect';
import { territoryOptions, useTerritoryOptions } from '@/components/Territories';
import { useTags } from '@/components/Tags';
import { t, tEnum, type MessageKey } from '@/i18n';
import { pickOptions, pickValues } from '@/lib/picklists';
import { api, ClientApiError } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { useOwners, usePagedList } from '@/lib/hooks';

type BuiltinEntity = 'LEAD' | 'DEAL' | 'ACCOUNT' | 'TICKET';
type Entity = BuiltinEntity | 'CUSTOM';
const ENTITIES = ['LEAD', 'DEAL', 'ACCOUNT', 'TICKET'] as const;
type Trigger = 'CREATE' | 'UPDATE' | 'CREATE_OR_UPDATE' | 'FIELD_CHANGE' | 'DATE_RELATIVE' | 'INACTIVITY';
const TRIGGERS = ['CREATE', 'UPDATE', 'CREATE_OR_UPDATE', 'FIELD_CHANGE', 'DATE_RELATIVE', 'INACTIVITY'] as const;
/** 相对日期的日期字段（与服务端一致）/ date fields for relative-date triggers (same as the server) */
const DATE_FIELDS: Record<BuiltinEntity, string[]> = { LEAD: ['createdAt'], DEAL: ['expectedCloseDate', 'createdAt'], ACCOUNT: ['createdAt'], TICKET: ['dueAt', 'createdAt'] };
type FieldType = 'enum' | 'text' | 'number' | 'id' | 'date';
/** 字段说明（自定义模块字段带名称；复选框的取值为 true/false）/ field meta (module fields carry a label; checkboxes use true/false) */
interface FieldMeta {
  type: FieldType;
  enumPrefix?: string;
  values?: string[];
  label?: string;
  checkbox?: boolean;
}

/** 条件字段（与服务端一致）/ condition fields (same as the server) */
const FIELDS: Record<BuiltinEntity, Record<string, FieldMeta>> = {
  LEAD: {
    status: { type: 'enum', enumPrefix: 'leadStatus', values: ['NEW', 'CONTACTED', 'QUALIFIED', 'UNQUALIFIED', 'CONVERTED'] },
    source: { type: 'enum', enumPrefix: 'leadSource', values: ['WEBSITE', 'REFERRAL', 'EXHIBITION', 'COLD_CALL', 'ADVERTISEMENT', 'SOCIAL_MEDIA', 'OTHER'] },
    name: { type: 'text' },
    company: { type: 'text' },
    title: { type: 'text' },
    email: { type: 'text' },
    phone: { type: 'text' },
    description: { type: 'text' },
    score: { type: 'number' },
    ownerId: { type: 'id' },
    campaignId: { type: 'id' },
  },
  DEAL: {
    stage: { type: 'enum', enumPrefix: 'dealStage', values: ['QUALIFICATION', 'NEEDS_ANALYSIS', 'PROPOSAL', 'NEGOTIATION', 'CLOSED_WON', 'CLOSED_LOST'] },
    currency: { type: 'enum', values: ['CNY', 'USD', 'EUR', 'HKD', 'JPY'] },
    name: { type: 'text' },
    description: { type: 'text' },
    amount: { type: 'number' },
    score: { type: 'number' },
    ownerId: { type: 'id' },
    campaignId: { type: 'id' },
  },
  ACCOUNT: {
    industry: { type: 'enum', enumPrefix: 'industry', values: ['MANUFACTURING', 'IT', 'FINANCE', 'RETAIL', 'EDUCATION', 'HEALTHCARE', 'CONSTRUCTION', 'LOGISTICS', 'GOVERNMENT', 'OTHER'] },
    name: { type: 'text' },
    phone: { type: 'text' },
    website: { type: 'text' },
    address: { type: 'text' },
    description: { type: 'text' },
    score: { type: 'number' },
    ownerId: { type: 'id' },
    territoryId: { type: 'id' },
  },
  TICKET: {
    status: { type: 'enum', enumPrefix: 'ticketStatus', values: ['OPEN', 'IN_PROGRESS', 'WAITING_CUSTOMER', 'RESOLVED', 'CLOSED'] },
    priority: { type: 'enum', enumPrefix: 'ticketPriority', values: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] },
    type: { type: 'enum', enumPrefix: 'ticketType', values: ['QUESTION', 'PROBLEM', 'FEATURE_REQUEST'] },
    channel: { type: 'enum', enumPrefix: 'ticketChannel', values: ['PHONE', 'EMAIL', 'WEB', 'ONSITE', 'OTHER', 'PORTAL'] },
    subject: { type: 'text' },
    description: { type: 'text' },
    ownerId: { type: 'id' },
    accountId: { type: 'id' },
  },
};
const TRIGGER_FIELDS: Record<BuiltinEntity, string[]> = {
  LEAD: ['status', 'source', 'ownerId', 'campaignId'],
  DEAL: ['stage', 'amount', 'currency', 'ownerId', 'expectedCloseDate'],
  ACCOUNT: ['industry', 'ownerId', 'territoryId'],
  TICKET: ['status', 'priority', 'ownerId'],
};
const UPDATE_FIELDS: Record<BuiltinEntity, Record<string, { enumPrefix?: string; values: string[]; checkbox?: boolean }>> = {
  LEAD: {
    status: { enumPrefix: 'leadStatus', values: ['NEW', 'CONTACTED', 'QUALIFIED', 'UNQUALIFIED'] },
    source: { enumPrefix: 'leadSource', values: FIELDS.LEAD.source!.values! },
  },
  DEAL: { stage: { enumPrefix: 'dealStage', values: FIELDS.DEAL.stage!.values! } },
  ACCOUNT: { industry: { enumPrefix: 'industry', values: FIELDS.ACCOUNT.industry!.values! } },
  // 已解决、已关闭需要处理结果，不能由工作流设置 / resolved and closed need a resolution
  TICKET: { status: { enumPrefix: 'ticketStatus', values: ['OPEN', 'IN_PROGRESS', 'WAITING_CUSTOMER'] }, priority: { enumPrefix: 'ticketPriority', values: FIELDS.TICKET.priority!.values! } },
};
const OPS: Record<FieldType, string[]> = {
  enum: ['EQUALS', 'NOT_EQUALS'],
  text: ['EQUALS', 'CONTAINS', 'STARTS_WITH', 'ENDS_WITH', 'IS_EMPTY', 'NOT_EMPTY'],
  number: ['GTE', 'LTE'],
  id: ['EQUALS', 'IS_EMPTY', 'NOT_EMPTY'],
  date: ['IS_EMPTY', 'NOT_EMPTY', 'GTE', 'LTE'],
};

/** 自定义模块定义 / a custom module definition */
interface ModuleDef {
  id: string;
  name: string;
  fields: { key: string; label: string; type: string; options: string[]; isActive: boolean }[];
}
/** 规则可用的字段目录（与服务端一致）/ the field catalogue of a rule (same as the server) */
interface Catalog {
  fields: Record<string, FieldMeta>;
  triggers: string[];
  dates: string[];
  updates: Record<string, { enumPrefix?: string; values: string[]; checkbox?: boolean }>;
}
/** 复选框取值 / checkbox values */
const CHECKBOX = ['true', 'false'];

/**
 * 目录：内置对象为固定字段；自定义模块为名称、负责人、关联客户与启用的模块字段。
 * The catalogue: fixed fields for built-ins; name, owner, account and the active module fields for custom modules.
 */
function catalogOf(entity: Entity, moduleId: string | null | undefined, modules: ModuleDef[]): Catalog {
  if (entity !== 'CUSTOM') return { fields: FIELDS[entity], triggers: TRIGGER_FIELDS[entity], dates: DATE_FIELDS[entity], updates: UPDATE_FIELDS[entity] };
  const cat: Catalog = { fields: { name: { type: 'text' }, ownerId: { type: 'id' }, accountId: { type: 'id' } }, triggers: ['ownerId', 'accountId'], dates: ['createdAt'], updates: {} };
  for (const f of modules.find((m) => m.id === moduleId)?.fields.filter((x) => x.isActive) ?? []) {
    const key = `custom.${f.key}`;
    cat.triggers.push(key);
    if (f.type === 'NUMBER') cat.fields[key] = { type: 'number', label: f.label };
    else if (f.type === 'DATE') {
      cat.fields[key] = { type: 'date', label: f.label };
      cat.dates.push(key);
    } else if (f.type === 'PICKLIST') {
      cat.fields[key] = { type: 'enum', values: f.options, label: f.label };
      cat.updates[key] = { values: f.options };
    } else if (f.type === 'CHECKBOX') {
      cat.fields[key] = { type: 'enum', values: CHECKBOX, label: f.label, checkbox: true };
      cat.updates[key] = { values: CHECKBOX, checkbox: true };
    } else cat.fields[key] = { type: 'text', label: f.label };
  }
  return cat;
}

/** 枚举值的显示（下拉翻译、复选框是/否、模块选项原样）/ display an enum value */
const enumText = (def: { enumPrefix?: string; checkbox?: boolean } | undefined, v: string) => (def?.checkbox ? t(v === 'true' ? 'common.yes' : 'common.no') : def?.enumPrefix ? tEnum(def.enumPrefix, v) : v);

/** 对象选择框的值：自定义模块为 CUSTOM:<模块 ID> / entity select value: CUSTOM:<module id> for custom modules */
const entityValue = (e: Entity, moduleId?: string | null) => (e === 'CUSTOM' ? `CUSTOM:${moduleId ?? ''}` : e);
const NO_VALUE = new Set(['IS_EMPTY', 'NOT_EMPTY']);
const ACTION_TYPES = ['UPDATE_FIELD', 'ASSIGN_OWNER', 'CREATE_TASK', 'NOTIFY', 'ADD_TAG', 'WEBHOOK'] as const;

interface Condition {
  field: string;
  op: string;
  value?: string;
}
interface Action {
  type: (typeof ACTION_TYPES)[number];
  field?: string;
  value?: string;
  userId?: string;
  subject?: string;
  dueInDays?: number;
  assignTo?: string;
  recipient?: string;
  message?: string;
  tagId?: string;
  webhookId?: string;
}
interface Rule {
  id: string;
  name: string;
  entity: Entity;
  moduleId: string | null;
  module: { id: string; name: string } | null;
  trigger: Trigger;
  triggerField: string | null;
  triggerDays: number | null;
  conditions: Condition[];
  actions: Action[];
  isActive: boolean;
  runCount: number;
  lastRunAt: string | null;
  createdBy: { id: string; name: string } | null;
}
type FormValues = Omit<Rule, 'id' | 'runCount' | 'lastRunAt' | 'createdBy' | 'module'> & { direction?: 'before' | 'after'; offset?: number };

/** 字段名称 / field label */
/** 与对象有关的字段名称（工单的状态、类型）/ entity-specific labels (ticket status and type) */
const ENTITY_LABELS: Partial<Record<string, MessageKey>> = { 'TICKET.status': 'tickets.status', 'TICKET.type': 'tickets.type', 'ACCOUNT.name': 'accounts.name' };
const fieldLabel = (f: string, e?: Entity, cat?: Catalog) => cat?.fields[f]?.label ?? (f.startsWith('custom.') ? t('workflows.deletedField') : t((e && ENTITY_LABELS[`${e}.${f}`]) ?? (`workflows.field.${f}` as MessageKey)));
/** 各对象可用的触发时机与动作（工单与自定义模块没有跟进记录与标签）/ triggers and actions per entity (tickets and custom modules have no activities or tags) */
const triggersOf = (e: Entity) => TRIGGERS.filter((x) => !((e === 'TICKET' || e === 'CUSTOM') && x === 'INACTIVITY'));
const actionsOf = (e: Entity) => ACTION_TYPES.filter((x) => !((e === 'TICKET' || e === 'CUSTOM') && x === 'ADD_TAG'));

/**
 * 日期条件的取值（表单中存为 YYYY-MM-DD）。
 * The value of a date condition (stored as YYYY-MM-DD in the form).
 */
function DateValue({ value, onChange, ...rest }: { value?: string; onChange?: (v: string | undefined) => void; 'aria-label'?: string }) {
  return <DatePicker {...rest} style={{ width: '100%' }} value={value ? dayjs(value) : null} onChange={(d) => onChange?.(d ? d.format('YYYY-MM-DD') : undefined)} />;
}

export default function WorkflowsPage() {
  const { message } = App.useApp();
  const perm = usePermissions();
  const canManage = perm.can('workflow.manage');
  const owners = useOwners();
  const [tags] = useTags();
  const [webhooks, setWebhooks] = useState<{ id: string; name: string; isActive: boolean }[]>([]);
  useEffect(() => {
    if (!canManage) return;
    api<{ items: { id: string; name: string; isActive: boolean }[] }>('/api/webhooks')
      .then((r) => setWebhooks(r.items))
      .catch(() => setWebhooks([]));
  }, [canManage]);
  // 启用的自定义模块与字段 / active custom modules with their fields
  const [modules, setModules] = useState<ModuleDef[]>([]);
  useEffect(() => {
    api<{ items: { id: string }[] }>('/api/custom-modules?active=true')
      .then((r) => Promise.all(r.items.map((m) => api<ModuleDef>(`/api/custom-modules/${m.id}`))))
      .then(setModules)
      .catch(() => setModules([]));
  }, []);
  const [entity, setEntity] = useState<'ALL' | Entity>('ALL');
  const { data, loading, reload, pagination } = usePagedList<Rule>('/api/workflows', { entity: entity === 'ALL' ? undefined : entity });
  const [editing, setEditing] = useState<Rule | 'new' | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<FormValues>();
  const formEntity = (Form.useWatch('entity', form) ?? 'LEAD') as Entity;
  const formModule = Form.useWatch('moduleId', form) as string | null | undefined;
  const formCat = catalogOf(formEntity, formModule, modules);
  const catOf = (r: Pick<Rule, 'entity' | 'moduleId'>) => catalogOf(r.entity, r.moduleId, modules);
  const trigger = Form.useWatch('trigger', form) as Trigger | undefined;
  const conditions = (Form.useWatch('conditions', form) ?? []) as Condition[];
  const territories = useTerritoryOptions();
  const actions = (Form.useWatch('actions', form) ?? []) as Action[];

  const userName = (id?: string) => owners.find((u) => u.id === id)?.name ?? t('workflows.unknownUser');
  /** 值的显示 / display a value */
  const valueText = (cat: Catalog, field: string, v?: string) => {
    const def = cat.fields[field];
    if (!v) return '';
    if (def?.type === 'enum') return enumText(def, v);
    if (field === 'ownerId') return userName(v);
    if (field === 'territoryId') return territories.find((x) => x.id === v)?.name ?? v.slice(0, 8);
    if (def?.type === 'text') return t('assignment.quoted', { value: v });
    return v;
  };
  const conditionText = (r: Pick<Rule, 'entity' | 'moduleId'>, c: Condition) => {
    const cat = catOf(r);
    return `${fieldLabel(c.field, r.entity, cat)} ${t(`workflows.op.${c.op}` as MessageKey)}${NO_VALUE.has(c.op) ? '' : ` ${valueText(cat, c.field, c.value)}`}`;
  };
  const actionText = (r: Pick<Rule, 'entity' | 'moduleId'>, a: Action) => {
    const cat = catOf(r);
    switch (a.type) {
      case 'UPDATE_FIELD':
        return t('workflows.actionText.UPDATE_FIELD', { field: fieldLabel(a.field ?? '', r.entity, cat), value: enumText(cat.updates[a.field ?? ''], a.value ?? '') });
      case 'ASSIGN_OWNER':
        return t('workflows.actionText.ASSIGN_OWNER', { user: userName(a.userId) });
      case 'CREATE_TASK':
        return t('workflows.actionText.CREATE_TASK', { subject: a.subject ?? '', days: a.dueInDays ?? 0, user: a.assignTo === 'OWNER' ? t('workflows.recordOwner') : userName(a.assignTo) });
      case 'NOTIFY':
        return t('workflows.actionText.NOTIFY', { user: a.recipient === 'OWNER' ? t('workflows.recordOwner') : userName(a.recipient), message: a.message ?? '' });
      case 'ADD_TAG':
        return t('workflows.actionText.ADD_TAG', { tag: tags.find((x) => x.id === a.tagId)?.name ?? t('workflows.deletedTag') });
      case 'WEBHOOK':
        return t('workflows.actionText.WEBHOOK', { name: webhooks.find((x) => x.id === a.webhookId)?.name ?? t('workflows.webhookHidden') });
    }
  };
  const triggerText = (r: Pick<Rule, 'trigger' | 'triggerField' | 'triggerDays' | 'entity' | 'moduleId'>) => {
    if (r.trigger === 'FIELD_CHANGE') return t('workflows.trigger.fieldChanged', { field: fieldLabel(r.triggerField ?? '', r.entity, catOf(r)) });
    if (r.trigger === 'DATE_RELATIVE') {
      const days = r.triggerDays ?? 0;
      const field = fieldLabel(r.triggerField ?? '', r.entity, catOf(r));
      return days === 0 ? t('workflows.trigger.onDate', { field }) : t(days < 0 ? 'workflows.trigger.beforeDate' : 'workflows.trigger.afterDate', { field, n: Math.abs(days) });
    }
    if (r.trigger === 'INACTIVITY') return t('workflows.trigger.idleDays', { n: r.triggerDays ?? 0 });
    return t(`workflows.trigger.${r.trigger}` as MessageKey);
  };

  const openForm = (r: Rule | 'new') => {
    form.resetFields();
    form.setFieldsValue(
      r === 'new'
        ? { name: '', entity: 'LEAD', moduleId: null, trigger: 'CREATE', triggerField: null, triggerDays: null, direction: 'before', offset: 3, conditions: [], actions: [{ type: 'NOTIFY', recipient: 'OWNER', message: '' }], isActive: true }
        : {
            name: r.name,
            entity: r.entity,
            moduleId: r.moduleId,
            trigger: r.trigger,
            triggerField: r.triggerField,
            triggerDays: r.trigger === 'INACTIVITY' ? r.triggerDays : null,
            // 相对日期：带符号天数拆成“之前/之后 + 天数” / relative dates: signed days split into direction + days
            direction: (r.triggerDays ?? 0) < 0 ? 'before' : 'after',
            offset: Math.abs(r.triggerDays ?? 0),
            conditions: r.conditions,
            actions: r.actions,
            isActive: r.isActive,
          },
    );
    setEditing(r);
  };

  const save = async () => {
    const v = await form.validateFields();
    const { direction, offset, ...rest } = v;
    const body = {
      ...rest,
      triggerField: v.trigger === 'FIELD_CHANGE' || v.trigger === 'DATE_RELATIVE' ? v.triggerField : null,
      triggerDays: v.trigger === 'DATE_RELATIVE' ? (direction === 'before' ? -1 : 1) * (offset ?? 0) : v.trigger === 'INACTIVITY' ? v.triggerDays : null,
      conditions: (v.conditions ?? []).map((c) => (NO_VALUE.has(c.op) ? { field: c.field, op: c.op } : { field: c.field, op: c.op, value: String(c.value ?? '') })),
      actions: (v.actions ?? []).map((a) => {
        switch (a.type) {
          case 'UPDATE_FIELD':
            return { type: a.type, field: a.field, value: a.value };
          case 'ASSIGN_OWNER':
            return { type: a.type, userId: a.userId };
          case 'CREATE_TASK':
            return { type: a.type, subject: a.subject, dueInDays: a.dueInDays ?? 0, assignTo: a.assignTo ?? 'OWNER' };
          case 'NOTIFY':
            return { type: a.type, recipient: a.recipient ?? 'OWNER', message: a.message };
          case 'ADD_TAG':
            return { type: a.type, tagId: a.tagId };
          case 'WEBHOOK':
            return { type: a.type, webhookId: a.webhookId };
        }
      }),
    };
    setSaving(true);
    try {
      if (editing === 'new') await api('/api/workflows', { method: 'POST', body });
      else await api(`/api/workflows/${(editing as Rule).id}`, { method: 'PATCH', body });
      message.success(t('common.saved'));
      setEditing(null);
      void reload();
    } catch (err) {
      if (err instanceof ClientApiError && err.details?.name?.[0] === 'taken') form.setFields([{ name: 'name', errors: [t('workflows.error.taken')] }]);
      else message.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (r: Rule, isActive: boolean) => {
    try {
      await api(`/api/workflows/${r.id}`, { method: 'PATCH', body: { isActive } });
      void reload();
    } catch (err) {
      message.error((err as Error).message);
    }
  };

  const remove = async (r: Rule) => {
    try {
      await api(`/api/workflows/${r.id}`, { method: 'DELETE' });
      message.success(t('common.deleted'));
      void reload();
    } catch (err) {
      message.error((err as Error).message);
    }
  };

  const required = (key: MessageKey) => [{ required: true, message: t('common.required', { field: t(key) }) }];
  const userOptions = owners.map((u) => ({ value: u.id, label: u.name }));
  const ownerOrUser = [{ value: 'OWNER', label: t('workflows.recordOwner') }, ...userOptions];

  return (
    <Card
      title={t('workflows.title')}
      extra={
        canManage && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => openForm('new')}>
            {t('workflows.new')}
          </Button>
        )
      }
    >
      <Typography.Paragraph type="secondary">{t('workflows.hint')}</Typography.Paragraph>
      <Segmented
        style={{ marginBottom: 16 }}
        value={entity}
        onChange={(v) => setEntity(v as 'ALL' | Entity)}
        options={[
          { value: 'ALL', label: t('workflows.all') },
          { value: 'LEAD', label: t('workflows.entity.LEAD') },
          { value: 'DEAL', label: t('workflows.entity.DEAL') },
          { value: 'ACCOUNT', label: t('workflows.entity.ACCOUNT') },
          { value: 'TICKET', label: t('workflows.entity.TICKET') },
          { value: 'CUSTOM', label: t('workflows.entity.CUSTOM') },
        ]}
      />
      <Table<Rule>
        rowKey="id"
        loading={loading}
        dataSource={data.items}
        scroll={{ x: 'max-content' }}
        pagination={{ ...pagination, showTotal: (total) => t('common.total', { total }) }}
        columns={[
          { title: t('workflows.name'), dataIndex: 'name' },
          { title: t('workflows.entityLabel'), render: (_, r) => <Tag>{r.entity === 'CUSTOM' ? (r.module?.name ?? '—') : t(`workflows.entity.${r.entity}`)}</Tag> },
          { title: t('workflows.triggerLabel'), render: (_, r) => triggerText(r) },
          {
            title: t('workflows.conditions'),
            render: (_, r) => (r.conditions.length ? r.conditions.map((c, i) => <div key={i}>{conditionText(r, c)}</div>) : <Typography.Text type="secondary">{t('workflows.always')}</Typography.Text>),
          },
          { title: t('workflows.actions'), render: (_, r) => r.actions.map((a, i) => <div key={i}>{actionText(r, a)}</div>) },
          {
            title: t('workflows.active'),
            render: (_, r) => <Switch size="small" checked={r.isActive} disabled={!canManage} aria-label={`${t('workflows.active')} ${r.name}`} onChange={(v) => void toggle(r, v)} />,
          },
          { title: t('workflows.runCount'), dataIndex: 'runCount', align: 'right' },
          { title: t('workflows.lastRunAt'), render: (_, r) => fmtDateTime(r.lastRunAt) || '—' },
          ...(canManage
            ? [
                {
                  title: t('common.actions'),
                  render: (_: unknown, r: Rule) => (
                    <Space>
                      <Button type="link" size="small" onClick={() => openForm(r)}>
                        {t('common.edit')}
                      </Button>
                      <Popconfirm title={t('workflows.confirmDelete', { name: r.name })} onConfirm={() => void remove(r)}>
                        <Button type="link" size="small" danger>
                          {t('common.delete')}
                        </Button>
                      </Popconfirm>
                    </Space>
                  ),
                },
              ]
            : []),
        ]}
      />

      <Modal
        title={editing === 'new' ? t('workflows.new') : t('workflows.edit')}
        open={editing !== null}
        onCancel={() => setEditing(null)}
        onOk={save}
        okText={t('common.save')}
        cancelText={t('common.cancel')}
        confirmLoading={saving}
        width={900}
        forceRender
        destroyOnHidden
      >
        <Form form={form} name="workflow" layout="vertical">
          <Space align="start" wrap>
            <Form.Item name="name" label={t('workflows.name')} rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('workflows.name') }) }]}>
              <Input maxLength={100} style={{ width: 260 }} />
            </Form.Item>
            <Form.Item name="entity" hidden>
              <Input />
            </Form.Item>
            <Form.Item name="moduleId" hidden>
              <Input />
            </Form.Item>
            <Form.Item label={t('workflows.entityLabel')}>
              <Select
                aria-label={t('workflows.entityLabel')}
                style={{ width: 180 }}
                disabled={editing !== 'new'}
                value={entityValue(formEntity, formModule)}
                options={[...ENTITIES.map((e) => ({ value: e, label: t(`workflows.entity.${e}`) })), ...modules.map((m) => ({ value: `CUSTOM:${m.id}`, label: m.name }))]}
                onChange={(v: string) => {
                  const custom = v.startsWith('CUSTOM:');
                  const e: Entity = custom ? 'CUSTOM' : (v as BuiltinEntity);
                  const moduleId = custom ? v.slice('CUSTOM:'.length) : null;
                  const trig = form.getFieldValue('trigger') as Trigger;
                  form.setFieldsValue({
                    entity: e,
                    moduleId,
                    // 新对象不支持无跟进时改为新建时 / fall back to "on create" when inactivity is not supported
                    trigger: triggersOf(e).includes(trig) ? trig : 'CREATE',
                    triggerDays: triggersOf(e).includes(trig) ? form.getFieldValue('triggerDays') : null,
                    triggerField: trig === 'DATE_RELATIVE' ? catalogOf(e, moduleId, modules).dates[0]! : null,
                    conditions: [],
                    actions: [{ type: 'NOTIFY', recipient: 'OWNER', message: '' }],
                  });
                }}
              />
            </Form.Item>
            <Form.Item name="trigger" label={t('workflows.triggerLabel')}>
              <Select
                style={{ width: 180 }}
                options={triggersOf(formEntity).map((x) => ({ value: x, label: t(`workflows.trigger.${x}`) }))}
                onChange={(x: Trigger) => form.setFieldsValue({ triggerField: x === 'DATE_RELATIVE' ? formCat.dates[0]! : null, triggerDays: x === 'INACTIVITY' ? 7 : null })}
              />
            </Form.Item>
            {trigger === 'FIELD_CHANGE' && (
              <Form.Item name="triggerField" label={t('workflows.triggerField')} rules={required('workflows.triggerField')}>
                <Select aria-label={t('workflows.triggerField')} style={{ width: 160 }} options={formCat.triggers.map((f) => ({ value: f, label: fieldLabel(f, formEntity, formCat) }))} />
              </Form.Item>
            )}
            {trigger === 'DATE_RELATIVE' && (
              <>
                <Form.Item name="triggerField" label={t('workflows.dateField')} rules={required('workflows.dateField')}>
                  <Select aria-label={t('workflows.dateField')} style={{ width: 140 }} options={formCat.dates.map((f) => ({ value: f, label: fieldLabel(f, formEntity, formCat) }))} />
                </Form.Item>
                <Form.Item name="direction" label={t('workflows.direction')}>
                  <Select style={{ width: 100 }} options={(['before', 'after'] as const).map((d) => ({ value: d, label: t(`workflows.direction.${d}`) }))} />
                </Form.Item>
                <Form.Item name="offset" label={t('workflows.offsetDays')} rules={required('workflows.offsetDays')}>
                  <InputNumber min={0} max={365} precision={0} suffix={t('workflows.days')} style={{ width: 120 }} />
                </Form.Item>
              </>
            )}
            {trigger === 'INACTIVITY' && (
              <Form.Item name="triggerDays" label={t('workflows.idleDays')} rules={required('workflows.idleDays')}>
                <InputNumber min={1} max={365} precision={0} suffix={t('workflows.days')} style={{ width: 120 }} />
              </Form.Item>
            )}
            <Form.Item name="isActive" label={t('workflows.active')} valuePropName="checked">
              <Switch />
            </Form.Item>
          </Space>

          <Typography.Title level={5}>{t('workflows.conditionsTitle')}</Typography.Title>
          <Form.List name="conditions">
            {(rows, { add, remove: drop }) => (
              <div data-testid="workflow-conditions">
                {!rows.length && <Typography.Paragraph type="secondary">{t('workflows.always')}</Typography.Paragraph>}
                {rows.map((row, i) => {
                  const c = conditions[row.name];
                  const def = c ? formCat.fields[c.field] : undefined;
                  const label = `${i + 1}`;
                  return (
                    <Space key={row.key} align="start" wrap style={{ display: 'flex' }}>
                      <Form.Item name={[row.name, 'field']} style={{ width: 150 }} rules={required('workflows.field')}>
                        <Select
                          aria-label={`${t('workflows.field')} ${label}`}
                          options={Object.keys(formCat.fields).map((f) => ({ value: f, label: fieldLabel(f, formEntity, formCat) }))}
                          onChange={(f: string) => {
                            const next = [...(form.getFieldValue('conditions') as Condition[])];
                            next[row.name] = { field: f, op: OPS[formCat.fields[f]!.type][0]!, value: undefined };
                            form.setFieldValue('conditions', next);
                          }}
                        />
                      </Form.Item>
                      <Form.Item name={[row.name, 'op']} style={{ width: 120 }}>
                        <Select aria-label={`${t('workflows.op')} ${label}`} options={(def ? OPS[def.type] : []).map((o) => ({ value: o, label: t(`workflows.op.${o}` as MessageKey) }))} />
                      </Form.Item>
                      {def && !NO_VALUE.has(c!.op) && (
                        <Form.Item name={[row.name, 'value']} style={{ width: 240 }} rules={required('workflows.value')}>
                          {def.type === 'enum' ? (
                            <Select aria-label={`${t('workflows.value')} ${label}`} options={(def.enumPrefix ? pickValues(def.enumPrefix, def.values!) : def.values!).map((v) => ({ value: v, label: enumText(def, v) }))} />
                          ) : def.type === 'date' ? (
                            <DateValue aria-label={`${t('workflows.value')} ${label}`} />
                          ) : def.type === 'number' ? (
                            <Input aria-label={`${t('workflows.value')} ${label}`} inputMode="decimal" maxLength={19} />
                          ) : c!.field === 'ownerId' ? (
                            <Select aria-label={`${t('workflows.value')} ${label}`} options={userOptions} />
                          ) : c!.field === 'campaignId' ? (
                            <CampaignSelect aria-label={`${t('workflows.value')} ${label}`} />
                          ) : c!.field === 'territoryId' ? (
                            <Select aria-label={`${t('workflows.value')} ${label}`} options={territoryOptions(territories)} />
                          ) : c!.field === 'accountId' ? (
                            <RecordSelect resource="/api/accounts" />
                          ) : (
                            <Input aria-label={`${t('workflows.value')} ${label}`} maxLength={200} />
                          )}
                        </Form.Item>
                      )}
                      <Button icon={<DeleteOutlined />} aria-label={`${t('workflows.removeCondition')} ${label}`} onClick={() => drop(row.name)} />
                    </Space>
                  );
                })}
                {rows.length < 5 && (
                  <Button size="small" type="dashed" icon={<PlusOutlined />} data-testid="workflow-add-condition" onClick={() => add({ field: Object.keys(formCat.fields)[0], op: OPS[Object.values(formCat.fields)[0]!.type][0] })}>
                    {t('workflows.addCondition')}
                  </Button>
                )}
              </div>
            )}
          </Form.List>

          <Typography.Title level={5} style={{ marginTop: 16 }}>
            {t('workflows.actionsTitle')}
          </Typography.Title>
          <Form.List name="actions">
            {(rows, { add, remove: drop }) => (
              <div data-testid="workflow-actions">
                {rows.map((row, i) => {
                  const a = actions[row.name];
                  const label = `${i + 1}`;
                  return (
                    <Space key={row.key} align="start" wrap style={{ display: 'flex' }}>
                      <Form.Item name={[row.name, 'type']} style={{ width: 150 }}>
                        <Select
                          aria-label={`${t('workflows.actionType')} ${label}`}
                          // 没有可更新字段的模块不提供“更新字段” / modules without updatable fields do not offer field updates
                          options={actionsOf(formEntity)
                            .filter((x) => x !== 'UPDATE_FIELD' || Object.keys(formCat.updates).length > 0)
                            .map((x) => ({ value: x, label: t(`workflows.action.${x}`) }))}
                          onChange={(type: Action['type']) => {
                            const next = [...(form.getFieldValue('actions') as Action[])];
                            next[row.name] =
                              type === 'CREATE_TASK' ? { type, dueInDays: 1, assignTo: 'OWNER' } : type === 'NOTIFY' ? { type, recipient: 'OWNER' } : type === 'UPDATE_FIELD' ? { type, field: Object.keys(formCat.updates)[0] } : { type };
                            form.setFieldValue('actions', next);
                          }}
                        />
                      </Form.Item>
                      {a?.type === 'UPDATE_FIELD' && (
                        <>
                          <Form.Item name={[row.name, 'field']} style={{ width: 130 }}>
                            <Select aria-label={`${t('workflows.field')} ${t('workflows.action.UPDATE_FIELD')} ${label}`} options={Object.keys(formCat.updates).map((f) => ({ value: f, label: fieldLabel(f, formEntity, formCat) }))} />
                          </Form.Item>
                          <Form.Item name={[row.name, 'value']} style={{ width: 160 }} rules={required('workflows.value')}>
                            <Select
                              aria-label={`${t('workflows.newValue')} ${label}`}
                              options={(() => {
                                const u = formCat.updates[a.field ?? ''];
                                if (!u) return [];
                                return u.enumPrefix ? pickOptions(u.enumPrefix, u.values) : u.values.map((v) => ({ value: v, label: enumText(u, v) }));
                              })()}
                            />
                          </Form.Item>
                        </>
                      )}
                      {a?.type === 'ASSIGN_OWNER' && (
                        <Form.Item name={[row.name, 'userId']} style={{ width: 200 }} rules={required('workflows.user')}>
                          <Select aria-label={`${t('workflows.user')} ${label}`} options={userOptions} />
                        </Form.Item>
                      )}
                      {a?.type === 'CREATE_TASK' && (
                        <>
                          <Form.Item name={[row.name, 'subject']} style={{ width: 240 }} rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('workflows.taskSubject') }) }]}>
                            <Input aria-label={`${t('workflows.taskSubject')} ${label}`} placeholder={t('workflows.taskSubject')} maxLength={200} />
                          </Form.Item>
                          <Form.Item name={[row.name, 'dueInDays']}>
                            <InputNumber aria-label={`${t('workflows.dueInDays')} ${label}`} min={0} max={365} precision={0} suffix={t('workflows.daysLater')} />
                          </Form.Item>
                          <Form.Item name={[row.name, 'assignTo']} style={{ width: 160 }}>
                            <Select aria-label={`${t('workflows.assignTo')} ${label}`} options={ownerOrUser} />
                          </Form.Item>
                        </>
                      )}
                      {a?.type === 'NOTIFY' && (
                        <>
                          <Form.Item name={[row.name, 'recipient']} style={{ width: 160 }}>
                            <Select aria-label={`${t('workflows.recipient')} ${label}`} options={ownerOrUser} />
                          </Form.Item>
                          <Form.Item name={[row.name, 'message']} style={{ width: 300 }} rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('workflows.message') }) }]}>
                            <Input aria-label={`${t('workflows.message')} ${label}`} placeholder={t('workflows.message')} maxLength={150} />
                          </Form.Item>
                        </>
                      )}
                      {a?.type === 'WEBHOOK' && (
                        <Form.Item name={[row.name, 'webhookId']} style={{ width: 220 }} rules={required('workflows.webhook')}>
                          <Select aria-label={`${t('workflows.webhook')} ${label}`} options={webhooks.map((x) => ({ value: x.id, label: x.isActive ? x.name : t('workflows.webhookInactive', { name: x.name }) }))} />
                        </Form.Item>
                      )}
                      {a?.type === 'ADD_TAG' && (
                        <Form.Item name={[row.name, 'tagId']} style={{ width: 200 }} rules={required('workflows.tag')}>
                          <Select aria-label={`${t('workflows.tag')} ${label}`} options={tags.map((x) => ({ value: x.id, label: x.name }))} />
                        </Form.Item>
                      )}
                      <Button icon={<DeleteOutlined />} disabled={rows.length === 1} aria-label={`${t('workflows.removeAction')} ${label}`} onClick={() => drop(row.name)} />
                    </Space>
                  );
                })}
                {rows.length < 5 && (
                  <Button size="small" type="dashed" icon={<PlusOutlined />} data-testid="workflow-add-action" onClick={() => add({ type: 'NOTIFY', recipient: 'OWNER' })}>
                    {t('workflows.addAction')}
                  </Button>
                )}
              </div>
            )}
          </Form.List>
        </Form>
      </Modal>
    </Card>
  );
}
