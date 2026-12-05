/**
 * 跟进记录新增/编辑弹窗；可设置重复（#77：每隔 N 天、周、月、年，永不结束、到某日期结束或再重复 N 次）。
 * Create / edit activity modal, with recurrence (#77: every N days, weeks, months or years; never ending, until a
 * date, or N more times).
 */
'use client';

import { useEffect, useState } from 'react';
import { App, DatePicker, Form, Input, InputNumber, Modal, Select, Space, Switch } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { t, type MessageKey } from '@/i18n';
import { api, ClientApiError } from '@/lib/api';
import { pickOptions, pickValues } from '@/lib/picklists';
import { toFormErrors, useOwners } from '@/lib/hooks';
import type { Activity, ActivityRelation } from '@/lib/types';
import { usePermissions } from './AuthProvider';

export const ACTIVITY_TYPES = ['CALL', 'MEETING', 'VISIT', 'TASK'] as const;
/**
 * 跟进类型选项（按组织配置；筛选含已停用的，表单只含启用的并保留当前值）。
 * Activity type options (organization setup; filters include inactive ones, forms list active ones and keep the current value).
 */
export const activityTypeOptions = (mode: 'all' | 'active' = 'all', keep?: string | null) => pickOptions('activityType', ACTIVITY_TYPES, mode, keep);

/** 重复频率 / recurrence frequencies */
export const RECURRENCES = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const;

/**
 * 重复说明（如“每 2 周”“每天，至 2026-12-31”“每月，还剩 3 次”）；不重复时为空。
 * Recurrence text (e.g. "every 2 weeks", "daily until …", "monthly, 3 left"); null when not recurring.
 */
export function recurrenceText(a: Pick<Activity, 'recurFreq' | 'recurInterval' | 'recurUntil' | 'recurRemaining'>): string | null {
  if (!a.recurFreq) return null;
  const n = a.recurInterval ?? 1;
  const base = n === 1 ? t(`activities.recur.every.${a.recurFreq}` as MessageKey) : t(`activities.recur.everyN.${a.recurFreq}` as MessageKey, { n });
  if (a.recurUntil) return t('activities.recur.until', { base, date: a.recurUntil.slice(0, 10) });
  if (a.recurRemaining !== null && a.recurRemaining !== undefined) return t('activities.recur.remaining', { base, n: a.recurRemaining });
  return base;
}

interface Props {
  /** 是否打开 / open state */
  open: boolean;
  /** 编辑的记录；为空时新建 / record to edit; create when null */
  editing?: Activity | null;
  /** 固定关联（从客户/线索/商机详情中新建）/ pinned relation */
  relation?: ActivityRelation;
  /** 额外表单项（如关联对象选择）/ extra form items (e.g. relation pickers) */
  extra?: React.ReactNode;
  /** 新建时的默认截止时间（如从日历某天新建）/ default due time when creating (e.g. from a calendar day) */
  defaultDueAt?: Dayjs | null;
  onClose: () => void;
  onSaved: (activity: Activity) => void;
}

interface FormValues {
  type: Activity['type'];
  subject: string;
  content?: string;
  dueAt?: Dayjs | null;
  completed?: boolean;
  ownerId?: string | null;
  accountId?: string | null;
  leadId?: string | null;
  dealId?: string | null;
  recurFreq?: (typeof RECURRENCES)[number] | null;
  recurInterval?: number | null;
  recurEnd?: 'never' | 'until' | 'count';
  recurUntil?: Dayjs | null;
  recurRemaining?: number | null;
}

export function ActivityFormModal({ open, editing, relation, extra, defaultDueAt, onClose, onSaved }: Props) {
  const { message } = App.useApp();
  const owners = useOwners();
  const perm = usePermissions();
  const [form] = Form.useForm<FormValues>();
  const [saving, setSaving] = useState(false);
  const recurFreq = Form.useWatch('recurFreq', form);
  const recurEnd = Form.useWatch('recurEnd', form);

  useEffect(() => {
    if (!open) return;
    form.resetFields();
    if (editing)
      form.setFieldsValue({
        ...editing,
        content: editing.content ?? undefined,
        dueAt: editing.dueAt ? dayjs(editing.dueAt) : null,
        recurUntil: editing.recurUntil ? dayjs(editing.recurUntil.slice(0, 10)) : null,
        recurEnd: editing.recurUntil ? 'until' : editing.recurRemaining !== null && editing.recurRemaining !== undefined ? 'count' : 'never',
      });
    else if (defaultDueAt) form.setFieldsValue({ dueAt: defaultDueAt });
  }, [open, editing, defaultDueAt, form]);

  const save = async () => {
    const v = await form.validateFields();
    const { recurEnd: end, recurUntil, recurRemaining, recurInterval, recurFreq: freq, ...rest } = v;
    // 重复设置：不重复时清空；结束方式三选一 / recurrence: cleared when off; one of three endings
    const recurrence = freq
      ? { recurFreq: freq, recurInterval: recurInterval ?? 1, recurUntil: end === 'until' && recurUntil ? recurUntil.format('YYYY-MM-DD') : null, recurRemaining: end === 'count' ? (recurRemaining ?? 1) : null }
      : { recurFreq: null, recurInterval: null, recurUntil: null, recurRemaining: null };
    const body = { ...rest, ...recurrence, ...relation, dueAt: v.dueAt ? v.dueAt.toISOString() : null };
    setSaving(true);
    try {
      const saved = editing
        ? await api<Activity>(`/api/activities/${editing.id}`, { method: 'PATCH', body })
        : await api<Activity>('/api/activities', { method: 'POST', body });
      message.success(t('common.saved'));
      onSaved(saved);
    } catch (err) {
      if (err instanceof ClientApiError) form.setFields(toFormErrors(err.details) as never);
      message.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={editing ? t('activities.edit') : t('activities.new')}
      open={open}
      onOk={save}
      onCancel={onClose}
      confirmLoading={saving}
      okText={t('common.save')}
      width={600}
      forceRender
      zIndex={1100}
    >
      <Form form={form} name="activity" layout="vertical" initialValues={{ type: pickValues('activityType', ACTIVITY_TYPES, 'active')[0] ?? 'CALL', completed: false, recurFreq: null, recurInterval: 1, recurEnd: 'never' }}>
        <div className="form-row">
          <Form.Item name="type" label={t('activities.type')} rules={[{ required: true }]}>
            <Select options={activityTypeOptions('active', editing?.type)} />
          </Form.Item>
          <Form.Item name="dueAt" label={t('activities.dueAt')}>
            <DatePicker showTime={{ format: 'HH:mm' }} format="YYYY-MM-DD HH:mm" style={{ width: '100%' }} />
          </Form.Item>
        </div>
        <Form.Item
          name="subject"
          label={t('activities.subject')}
          rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('activities.subject') }) }]}
        >
          <Input maxLength={200} />
        </Form.Item>
        <Form.Item name="content" label={t('activities.content')}>
          <Input.TextArea rows={4} maxLength={10000} />
        </Form.Item>
        {extra}
        <Space align="start" wrap>
          <Form.Item name="recurFreq" label={t('activities.recur.label')} extra={recurFreq ? t('activities.recur.hint') : undefined}>
            <Select
              aria-label={t('activities.recur.label')}
              style={{ width: 140 }}
              options={[{ value: null, label: t('activities.recur.none') }, ...RECURRENCES.map((r) => ({ value: r, label: t(`activities.recur.every.${r}` as MessageKey) }))]}
            />
          </Form.Item>
          {recurFreq && (
            <>
              <Form.Item name="recurInterval" label={t('activities.recur.interval')}>
                <InputNumber aria-label={t('activities.recur.interval')} min={1} max={99} precision={0} style={{ width: 100 }} />
              </Form.Item>
              <Form.Item name="recurEnd" label={t('activities.recur.end')}>
                <Select
                  aria-label={t('activities.recur.end')}
                  style={{ width: 140 }}
                  options={(['never', 'until', 'count'] as const).map((e) => ({ value: e, label: t(`activities.recur.end.${e}` as MessageKey) }))}
                />
              </Form.Item>
              {recurEnd === 'until' && (
                <Form.Item name="recurUntil" label={t('activities.recur.untilDate')} rules={[{ required: true, message: t('common.required', { field: t('activities.recur.untilDate') }) }]}>
                  <DatePicker aria-label={t('activities.recur.untilDate')} />
                </Form.Item>
              )}
              {recurEnd === 'count' && (
                <Form.Item name="recurRemaining" label={t('activities.recur.times')} rules={[{ required: true, message: t('common.required', { field: t('activities.recur.times') }) }]}>
                  <InputNumber aria-label={t('activities.recur.times')} min={0} max={999} precision={0} style={{ width: 100 }} />
                </Form.Item>
              )}
            </>
          )}
        </Space>
        <div className="form-row">
          <Form.Item name="ownerId" label={t('common.owner')} extra={perm.canAssign ? undefined : t('common.ownerLocked')}>
            <Select allowClear={perm.canAssign} disabled={!perm.canAssign} options={owners.map((u) => ({ value: u.id, label: u.name }))} />
          </Form.Item>
          <Form.Item name="completed" label={t('activities.completed')} valuePropName="checked">
            <Switch />
          </Form.Item>
        </div>
      </Form>
    </Modal>
  );
}
