/**
 * 定时报表（#104）的界面：报表页中的“定时发送”对话框（查看、新建、修改、删除定时任务）。
 * UI for scheduled reports (#104): the "Schedule" dialog on a report (view, create, edit and delete schedules).
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { App, Button, Empty, Form, InputNumber, Modal, Popconfirm, Select, Space, Switch, Table, Tag, Typography } from 'antd';
import { ClockCircleOutlined, PlusOutlined } from '@ant-design/icons';
import { t, tEnum, type MessageKey } from '@/i18n';
import { api, ClientApiError } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { useOwners } from '@/lib/hooks';

type Frequency = 'DAILY' | 'WEEKLY' | 'MONTHLY';
interface Schedule {
  id: string;
  frequency: Frequency;
  hour: number;
  weekday: number | null;
  monthDay: number | null;
  timezone: string;
  isActive: boolean;
  nextRunAt: string;
  lastRunAt: string | null;
  recipients: { id: string; name: string; isActive: boolean }[];
}
interface Values {
  frequency: Frequency;
  hour: number;
  weekday?: number | null;
  monthDay?: number | null;
  timezone: string;
  recipientIds: string[];
  isActive: boolean;
}

const ZONES = ['Asia/Shanghai', 'Asia/Hong_Kong', 'Asia/Tokyo', 'Asia/Singapore', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'UTC'];

/** 频率说明 / describe the frequency */
function describe(s: Pick<Schedule, 'frequency' | 'hour' | 'weekday' | 'monthDay'>): string {
  const time = `${String(s.hour).padStart(2, '0')}:00`;
  if (s.frequency === 'WEEKLY') return t('reportSchedules.weeklyAt', { day: t(`reportSchedules.weekday.${s.weekday}` as MessageKey), time });
  if (s.frequency === 'MONTHLY') return t('reportSchedules.monthlyAt', { day: s.monthDay ?? 1, time });
  return t('reportSchedules.dailyAt', { time });
}

/**
 * “定时发送”按钮与对话框。
 * The "Schedule" button and dialog.
 * @param shared 报表是否共享（未共享时只能发给创建人）/ whether the report is shared (unshared ones go to the creator only)
 */
export function ReportScheduleButton({ reportId, ownerId, shared }: { reportId: string; ownerId: string; shared: boolean }) {
  const { message } = App.useApp();
  const owners = useOwners();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<{ canEdit: boolean; items: Schedule[] } | null>(null);
  const [editing, setEditing] = useState<Schedule | 'new' | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<Values>();
  const frequency = Form.useWatch('frequency', form);

  const load = useCallback(() => {
    api<{ canEdit: boolean; items: Schedule[] }>(`/api/report-schedules?reportId=${reportId}`)
      .then(setData)
      .catch((err: Error) => message.error(err.message));
  }, [reportId, message]);
  useEffect(() => {
    if (open) load();
  }, [open, load]);

  const openForm = (s: Schedule | 'new') => {
    form.resetFields();
    form.setFieldsValue(
      s === 'new'
        ? { frequency: 'WEEKLY', hour: 8, weekday: 1, monthDay: null, timezone: 'Asia/Shanghai', recipientIds: [ownerId], isActive: true }
        : { frequency: s.frequency, hour: s.hour, weekday: s.weekday, monthDay: s.monthDay, timezone: s.timezone, recipientIds: s.recipients.map((r) => r.id), isActive: s.isActive },
    );
    setEditing(s);
  };
  const save = async () => {
    const v = await form.validateFields();
    const body = { ...v, weekday: v.frequency === 'WEEKLY' ? v.weekday : null, monthDay: v.frequency === 'MONTHLY' ? v.monthDay : null };
    setSaving(true);
    try {
      if (editing === 'new') await api('/api/report-schedules', { method: 'POST', body: { reportId, ...body } });
      else await api(`/api/report-schedules/${(editing as Schedule).id}`, { method: 'PUT', body });
      message.success(t('common.saved'));
      setEditing(null);
      load();
    } catch (err) {
      const d = err instanceof ClientApiError ? err.details : undefined;
      if (d?.recipientIds?.[0] === 'not_shared') form.setFields([{ name: 'recipientIds', errors: [t('reportSchedules.notShared')] }]);
      else if (d?.schedules?.[0] === 'limit') message.error(t('reportSchedules.limit'));
      else message.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const runNow = async (id: string) => {
    try {
      const r = await api<{ snapshots: number; skipped: number }>(`/api/report-schedules/${id}/run`, { method: 'POST' });
      message.success(t('reportSchedules.sent', { n: r.snapshots, skipped: r.skipped }));
      load();
    } catch (err) {
      message.error((err as Error).message);
    }
  };
  const remove = async (id: string) => {
    try {
      await api(`/api/report-schedules/${id}`, { method: 'DELETE' });
      load();
    } catch (err) {
      message.error((err as Error).message);
    }
  };

  // 未共享的报表只能选创建人 / unshared reports can only pick the creator
  const people = owners.filter((u) => u.isActive !== false && (shared || u.id === ownerId));

  return (
    <>
      <Button icon={<ClockCircleOutlined />} onClick={() => setOpen(true)} data-testid="report-schedule-open">
        {t('reportSchedules.title')}
      </Button>
      <Modal title={t('reportSchedules.title')} open={open} onCancel={() => setOpen(false)} footer={null} width={760} destroyOnHidden>
        <Typography.Paragraph type="secondary">{t('reportSchedules.hint')}</Typography.Paragraph>
        {data?.items.length === 0 && <Empty description={t('reportSchedules.empty')} />}
        {!!data?.items.length && (
          <Table<Schedule>
            size="small"
            rowKey="id"
            pagination={false}
            dataSource={data.items}
            data-testid="report-schedules"
            columns={[
              { title: t('reportSchedules.when'), render: (_, s) => t('reportSchedules.whenZone', { when: describe(s), zone: s.timezone }) },
              { title: t('reportSchedules.recipients'), render: (_, s) => s.recipients.map((r) => <Tag key={r.id}>{r.name}</Tag>) },
              { title: t('reportSchedules.nextRun'), render: (_, s) => (s.isActive ? fmtDateTime(s.nextRunAt) : <Tag>{t('reportSchedules.paused')}</Tag>) },
              ...(data.canEdit
                ? [
                    {
                      title: t('common.actions'),
                      render: (_: unknown, s: Schedule) => (
                        <Space>
                          <Button type="link" size="small" onClick={() => void runNow(s.id)} data-testid="report-schedule-run">
                            {t('reportSchedules.runNow')}
                          </Button>
                          <Button type="link" size="small" onClick={() => openForm(s)}>
                            {t('common.edit')}
                          </Button>
                          <Popconfirm title={t('common.confirmDelete')} onConfirm={() => void remove(s.id)}>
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
        )}
        {data?.canEdit && (
          <Button style={{ marginTop: 12 }} icon={<PlusOutlined />} onClick={() => openForm('new')} data-testid="report-schedule-new">
            {t('reportSchedules.new')}
          </Button>
        )}
      </Modal>
      <Modal title={editing === 'new' ? t('reportSchedules.new') : t('reportSchedules.edit')} open={editing !== null} onCancel={() => setEditing(null)} onOk={() => void save()} okText={t('common.save')} confirmLoading={saving} destroyOnHidden>
        <Form form={form} layout="vertical" name="report-schedule">
          <Form.Item name="frequency" label={t('reportSchedules.frequency')}>
            <Select aria-label={t('reportSchedules.frequency')} options={(['DAILY', 'WEEKLY', 'MONTHLY'] as const).map((f) => ({ value: f, label: tEnum('reportFrequency', f) }))} />
          </Form.Item>
          {frequency === 'WEEKLY' && (
            <Form.Item name="weekday" label={t('reportSchedules.weekdayLabel')} rules={[{ required: true }]}>
              <Select aria-label={t('reportSchedules.weekdayLabel')} options={[1, 2, 3, 4, 5, 6, 7].map((d) => ({ value: d, label: t(`reportSchedules.weekday.${d}` as MessageKey) }))} />
            </Form.Item>
          )}
          {frequency === 'MONTHLY' && (
            <Form.Item name="monthDay" label={t('reportSchedules.monthDay')} rules={[{ required: true }]} extra={t('reportSchedules.monthDayHint')}>
              <InputNumber aria-label={t('reportSchedules.monthDay')} min={1} max={28} precision={0} />
            </Form.Item>
          )}
          <Space size="large" wrap>
            <Form.Item name="hour" label={t('reportSchedules.hour')}>
              <InputNumber aria-label={t('reportSchedules.hour')} min={0} max={23} precision={0} addonAfter=":00" />
            </Form.Item>
            <Form.Item name="timezone" label={t('reportSchedules.timezone')}>
              <Select aria-label={t('reportSchedules.timezone')} style={{ width: 200 }} options={ZONES.map((z) => ({ value: z, label: z }))} />
            </Form.Item>
            <Form.Item name="isActive" label={t('reportSchedules.active')} valuePropName="checked">
              <Switch />
            </Form.Item>
          </Space>
          <Form.Item name="recipientIds" label={t('reportSchedules.recipients')} extra={shared ? undefined : t('reportSchedules.notShared')} rules={[{ required: true, message: t('common.required', { field: t('reportSchedules.recipients') }) }]}>
            <Select mode="multiple" aria-label={t('reportSchedules.recipients')} showSearch={{ optionFilterProp: 'label' }} options={people.map((u) => ({ value: u.id, label: u.name }))} />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
