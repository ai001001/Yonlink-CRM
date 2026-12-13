/**
 * 工单分配规则弹窗（#94）：按顺序列出规则（名称、启用、分配方式、条件、负责人），可上下调整顺序。
 * 所有用户可查看；有 assignment.manage 时可编辑并保存（整体替换，保存后轮转从头开始）。
 * Ticket assignment rules dialog (#94): rules in order (name, active, strategy, conditions, users) with move up/down.
 * Everyone can view; users with assignment.manage can edit and save (replaces all, restarts rotation).
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, Card, Form, Input, Modal, Select, Space, Switch, Typography } from 'antd';
import { ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { t, tEnum } from '@/i18n';
import { api } from '@/lib/api';
import { useOwners } from '@/lib/hooks';

/** 条件字段 / condition fields */
const FIELDS = ['priority', 'type', 'channel', 'account', 'subject', 'description'] as const;
type Field = (typeof FIELDS)[number];
/** 文本比较方式 / text operators */
const TEXT_OPS = ['EQUALS', 'CONTAINS', 'STARTS_WITH', 'ENDS_WITH'] as const;
/** 枚举字段的值 / values of enum fields */
const ENUMS = {
  priority: { prefix: 'ticketPriority', values: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] },
  type: { prefix: 'ticketType', values: ['QUESTION', 'PROBLEM', 'FEATURE_REQUEST'] },
  channel: { prefix: 'ticketChannel', values: ['PHONE', 'EMAIL', 'WEB', 'ONSITE', 'OTHER', 'PORTAL'] },
} as const;
const STRATEGIES = ['ROUND_ROBIN', 'LEAST_OPEN'] as const;

/** 条件 / condition */
interface Condition {
  field: Field;
  op: string;
  value: string;
}

/** 服务端返回的规则 / rule from the server */
interface Rule {
  id: string;
  name: string;
  isActive: boolean;
  strategy: (typeof STRATEGIES)[number];
  cursor: number;
  conditions: Condition[];
  users: { id: string; name: string; isActive: boolean }[];
}

/** 分配规则设置 / assignment setup */
interface AssignmentSetup {
  rules: Rule[];
  names: { account: Record<string, string> };
}

/** 表单中的规则 / rule in the form */
interface RuleForm {
  name: string;
  isActive: boolean;
  strategy: (typeof STRATEGIES)[number];
  conditions: Condition[];
  userIds: string[];
  cursor?: number;
}

/** 是否为“等于”专用字段 / fields that only support "equals" */
const equalsOnly = (f: Field | undefined) => f === 'priority' || f === 'type' || f === 'channel' || f === 'account';

/** 客户选项（最近 100 个，加上规则中已引用的）/ account options (latest 100 plus those referenced) */
function useAccounts(open: boolean, names: Record<string, string> | undefined) {
  const [items, setItems] = useState<{ value: string; label: string }[]>([]);
  useEffect(() => {
    if (!open) return;
    api<{ items: { id: string; name: string }[] }>('/api/accounts?pageSize=100')
      .then((r) => setItems(r.items.map((a) => ({ value: a.id, label: a.name }))))
      .catch(() => setItems([]));
  }, [open]);
  return [...items, ...Object.entries(names ?? {}).filter(([id]) => !items.some((x) => x.value === id)).map(([value, label]) => ({ value, label }))];
}

/**
 * 读取分配规则。
 * Load the assignment rules.
 */
function useTicketAssignmentRules() {
  const [setup, setSetup] = useState<AssignmentSetup | null>(null);
  const reload = useCallback(() => {
    api<AssignmentSetup>('/api/tickets/assignment-rules')
      .then(setSetup)
      .catch(() => setSetup(null));
  }, []);
  useEffect(reload, [reload]);
  return { setup, reload };
}

export function TicketAssignmentRulesModal({ open, onClose, canManage }: { open: boolean; onClose: () => void; canManage: boolean }) {
  const { message } = App.useApp();
  const { setup, reload } = useTicketAssignmentRules();
  const owners = useOwners();
  const accounts = useAccounts(open, setup?.names.account);
  const [form] = Form.useForm<{ rules: RuleForm[] }>();
  const [saving, setSaving] = useState(false);
  const rules = Form.useWatch('rules', form) ?? [];

  useEffect(() => {
    if (open) reload();
  }, [open, reload]);
  useEffect(() => {
    if (open && setup) form.setFieldsValue({ rules: setup.rules.map((r) => ({ name: r.name, isActive: r.isActive, strategy: r.strategy, conditions: r.conditions, userIds: r.users.map((u) => u.id), cursor: r.cursor })) });
  }, [open, setup, form]);

  // 已停用的负责人也要能显示名称 / show names of inactive users too
  const userOptions = [
    ...owners.map((u) => ({ value: u.id, label: u.name })),
    ...(setup?.rules.flatMap((r) => r.users.filter((u) => !owners.some((o) => o.id === u.id)).map((u) => ({ value: u.id, label: t('assignment.inactiveUser', { name: u.name }) }))) ?? []),
  ].filter((o, i, all) => all.findIndex((x) => x.value === o.value) === i);

  const save = async () => {
    const v = await form.validateFields();
    setSaving(true);
    try {
      await api('/api/tickets/assignment-rules', {
        method: 'PUT',
        body: { rules: (v.rules ?? []).map((r) => ({ name: r.name, isActive: r.isActive ?? true, strategy: r.strategy ?? 'ROUND_ROBIN', conditions: r.conditions ?? [], userIds: r.userIds })) },
      });
      message.success(t('assignment.saved'));
      reload();
      onClose();
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={t('ticketAssignment.title')}
      open={open}
      onCancel={onClose}
      width={880}
      forceRender
      zIndex={1100}
      footer={
        canManage
          ? [
              <Button key="cancel" onClick={onClose}>
                {t('common.cancel')}
              </Button>,
              <Button key="save" type="primary" loading={saving} onClick={save}>
                {t('common.save')}
              </Button>,
            ]
          : [
              <Button key="close" onClick={onClose}>
                {t('common.close')}
              </Button>,
            ]
      }
    >
      <Alert type="info" showIcon title={t('ticketAssignment.hint')} style={{ marginBottom: 16 }} />
      <Form form={form} name="ticket-assignment" layout="vertical" disabled={!canManage}>
        <Form.List name="rules">
          {(rows, { add, remove, move }) => (
            <div data-testid="ticket-assignment-rules">
              {!rows.length && <Typography.Paragraph type="secondary">{t('assignment.noRules')}</Typography.Paragraph>}
              {rows.map((row, i) => {
                const conditions = rules[row.name]?.conditions ?? [];
                return (
                  <Card
                    key={row.key}
                    size="small"
                    style={{ marginBottom: 12 }}
                    data-testid="assignment-rule"
                    title={t('assignment.ruleN', { n: i + 1 })}
                    extra={
                      <Space>
                        <Typography.Text type="secondary">{t('assignment.cursor', { n: rules[row.name]?.cursor ?? 0 })}</Typography.Text>
                        <Button size="small" icon={<ArrowUpOutlined />} disabled={i === 0} aria-label={`${t('assignment.up')} ${i + 1}`} onClick={() => move(i, i - 1)} />
                        <Button size="small" icon={<ArrowDownOutlined />} disabled={i === rows.length - 1} aria-label={`${t('assignment.down')} ${i + 1}`} onClick={() => move(i, i + 1)} />
                        <Button size="small" danger icon={<DeleteOutlined />} aria-label={`${t('common.delete')} ${i + 1}`} onClick={() => remove(row.name)} />
                      </Space>
                    }
                  >
                    {/* 已分配次数只用于显示；注册为隐藏字段，useWatch 才能读到 / display only; registered so useWatch returns it */}
                    <Form.Item name={[row.name, 'cursor']} hidden noStyle>
                      <input type="hidden" />
                    </Form.Item>
                    <Space align="start" wrap style={{ display: 'flex' }}>
                      <Form.Item name={[row.name, 'name']} label={t('assignment.name')} rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('assignment.name') }) }]}>
                        <Input maxLength={100} style={{ width: 220 }} aria-label={`${t('assignment.name')} ${i + 1}`} />
                      </Form.Item>
                      <Form.Item name={[row.name, 'isActive']} label={t('assignment.active')} valuePropName="checked">
                        <Switch aria-label={`${t('assignment.active')} ${i + 1}`} />
                      </Form.Item>
                      <Form.Item name={[row.name, 'strategy']} label={t('ticketAssignment.strategy')}>
                        <Select style={{ width: 180 }} aria-label={`${t('ticketAssignment.strategy')} ${i + 1}`} options={STRATEGIES.map((x) => ({ value: x, label: t(`ticketAssignment.strategy.${x}`) }))} />
                      </Form.Item>
                      <Form.Item name={[row.name, 'userIds']} label={t('ticketAssignment.users')} rules={[{ required: true, message: t('common.required', { field: t('ticketAssignment.users') }) }]}>
                        <Select mode="multiple" maxCount={20} style={{ width: 360 }} options={userOptions} optionFilterProp="label" aria-label={`${t('ticketAssignment.users')} ${i + 1}`} />
                      </Form.Item>
                    </Space>
                    <Typography.Text strong>{t('assignment.conditions')}</Typography.Text>
                    <Form.List name={[row.name, 'conditions']}>
                      {(conds, ops) => (
                        <div style={{ marginTop: 8 }}>
                          {!conds.length && <Typography.Paragraph type="secondary">{t('assignment.matchAll')}</Typography.Paragraph>}
                          {conds.map((cond, j) => {
                            const field = conditions[cond.name]?.field;
                            const label = `${i + 1}.${j + 1}`;
                            return (
                              <Space key={cond.key} align="start" wrap style={{ display: 'flex' }}>
                                <Form.Item name={[cond.name, 'field']} style={{ width: 140 }} rules={[{ required: true, message: t('common.required', { field: t('assignment.field') }) }]}>
                                  <Select
                                    aria-label={`${t('assignment.field')} ${label}`}
                                    options={FIELDS.map((f) => ({ value: f, label: t(`ticketAssignment.field.${f}`) }))}
                                    onChange={(f: Field) => {
                                      const next = [...(form.getFieldValue(['rules', row.name, 'conditions']) as Condition[])];
                                      next[cond.name] = { field: f, op: equalsOnly(f) ? 'EQUALS' : 'CONTAINS', value: '' };
                                      form.setFieldValue(['rules', row.name, 'conditions'], next);
                                    }}
                                  />
                                </Form.Item>
                                <Form.Item name={[cond.name, 'op']} style={{ width: 120 }}>
                                  <Select
                                    aria-label={`${t('assignment.op')} ${label}`}
                                    disabled={!canManage || equalsOnly(field)}
                                    options={(equalsOnly(field) ? (['EQUALS'] as const) : TEXT_OPS).map((o) => ({ value: o, label: t(`assignment.op.${o}`) }))}
                                  />
                                </Form.Item>
                                <Form.Item name={[cond.name, 'value']} style={{ width: 240 }} rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('assignment.value') }) }]}>
                                  {field === 'priority' || field === 'type' || field === 'channel' ? (
                                    <Select aria-label={`${t('assignment.value')} ${label}`} options={ENUMS[field].values.map((v) => ({ value: v, label: tEnum(ENUMS[field].prefix, v) }))} />
                                  ) : field === 'account' ? (
                                    <Select showSearch={{ optionFilterProp: 'label' }} aria-label={`${t('assignment.value')} ${label}`} options={accounts} />
                                  ) : (
                                    <Input maxLength={200} aria-label={`${t('assignment.value')} ${label}`} />
                                  )}
                                </Form.Item>
                                <Button icon={<DeleteOutlined />} aria-label={`${t('assignment.removeCondition')} ${label}`} onClick={() => ops.remove(cond.name)} />
                              </Space>
                            );
                          })}
                          {canManage && conds.length < 5 && (
                            <Button size="small" type="dashed" icon={<PlusOutlined />} data-testid="assignment-add-condition" onClick={() => ops.add({ field: 'priority', op: 'EQUALS', value: '' })}>
                              {t('assignment.addCondition')}
                            </Button>
                          )}
                        </div>
                      )}
                    </Form.List>
                  </Card>
                );
              })}
              {canManage && rows.length < 50 && (
                <Button type="dashed" block icon={<PlusOutlined />} data-testid="assignment-add" onClick={() => add({ name: '', isActive: true, strategy: 'ROUND_ROBIN', conditions: [], userIds: [] })}>
                  {t('assignment.add')}
                </Button>
              )}
            </div>
          )}
        </Form.List>
      </Form>
    </Modal>
  );
}
