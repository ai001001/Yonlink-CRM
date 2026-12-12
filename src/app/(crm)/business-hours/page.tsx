/**
 * 工作时间与节假日页（设置 › 工作时间，#93）：所有人可查看；有 sla.manage（管理员、经理）时可修改时区、每周工作时间，
 * 以及添加、删除节假日和调休上班日。工单 SLA 勾选“按工作时间计算”后按这里的设置计算处理期限。
 * Business hours and holidays page (Setup › Business hours, #93): everyone views; with sla.manage (admins, managers)
 * the time zone, weekly hours, holidays and make-up workdays can be changed. Ticket SLAs counting business hours use
 * these settings.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { App, Button, Card, DatePicker, Form, Input, Modal, Popconfirm, Segmented, Select, Space, Switch, Table, Tag, Typography } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { usePermissions } from '@/components/AuthProvider';
import { t, type MessageKey } from '@/i18n';
import { api, ClientApiError } from '@/lib/api';

/** 一天的上下班时间 / one day's hours */
interface Window {
  start: string;
  end: string;
}
/** 节假日 / a holiday */
interface Holiday {
  id: string;
  date: string;
  name: string;
  kind: 'OFF' | 'WORKDAY';
  start: string | null;
  end: string | null;
}

const DAYS = [0, 1, 2, 3, 4, 5, 6];
/** 常用时区 / common time zones */
const ZONES = ['Asia/Shanghai', 'Asia/Hong_Kong', 'Asia/Singapore', 'Asia/Tokyo', 'Asia/Dubai', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'UTC'];
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const END = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;

export default function BusinessHoursPage() {
  const { message } = App.useApp();
  const perm = usePermissions();
  const canManage = perm.can('sla.manage');
  const [timezone, setTimezone] = useState('Asia/Shanghai');
  const [week, setWeek] = useState<(Window | null)[]>([]);
  const [saving, setSaving] = useState(false);
  const [year, setYear] = useState(new Date().getFullYear());
  const [items, setItems] = useState<Holiday[]>([]);
  const [adding, setAdding] = useState(false);
  const [form] = Form.useForm<{ date: { format: (f: string) => string }; name: string; kind: 'OFF' | 'WORKDAY'; start?: string; end?: string }>();
  const kind = Form.useWatch('kind', form);

  useEffect(() => {
    api<{ timezone: string; week: (Window | null)[] }>('/api/business-hours')
      .then((r) => {
        setTimezone(r.timezone);
        setWeek(r.week);
      })
      .catch((err: Error) => message.error(err.message));
  }, [message]);

  const loadHolidays = useCallback(() => {
    api<{ items: Holiday[] }>(`/api/holidays?year=${year}`)
      .then((r) => setItems(r.items))
      .catch((err: Error) => message.error(err.message));
  }, [year, message]);
  useEffect(loadHolidays, [loadHolidays]);

  const setDay = (i: number, w: Window | null) => setWeek((list) => list.map((x, j) => (j === i ? w : x)));
  const invalid = week.some((w) => w && (!TIME.test(w.start) || !END.test(w.end) || w.start >= w.end));

  const saveHours = async () => {
    setSaving(true);
    try {
      await api('/api/business-hours', { method: 'PUT', body: { timezone, week } });
      message.success(t('common.saved'));
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const addHoliday = async () => {
    const v = await form.validateFields();
    try {
      await api('/api/holidays', { method: 'POST', body: { date: v.date.format('YYYY-MM-DD'), name: v.name, kind: v.kind, ...(v.kind === 'WORKDAY' ? { start: v.start, end: v.end } : {}) } });
      message.success(t('common.saved'));
      setAdding(false);
      loadHolidays();
    } catch (err) {
      if (err instanceof ClientApiError && err.details?.date?.[0] === 'taken') form.setFields([{ name: 'date', errors: [t('businessHours.dateTaken')] }]);
      else message.error((err as Error).message);
    }
  };

  const remove = async (h: Holiday) => {
    try {
      await api(`/api/holidays/${h.id}`, { method: 'DELETE' });
      loadHolidays();
    } catch (err) {
      message.error((err as Error).message);
    }
  };

  return (
    <Card title={t('businessHours.title')}>
      <Typography.Paragraph type="secondary">{t('businessHours.hint')}</Typography.Paragraph>
      <Card size="small" title={t('businessHours.weekly')} style={{ marginBottom: 16 }} data-testid="business-week">
        <Space style={{ marginBottom: 12 }} wrap>
          <Typography.Text>{t('businessHours.timezone')}</Typography.Text>
          <Select
            showSearch
            aria-label={t('businessHours.timezone')}
            style={{ width: 240 }}
            disabled={!canManage}
            value={timezone}
            onChange={setTimezone}
            options={[...new Set([timezone, ...ZONES])].map((z) => ({ value: z, label: z }))}
          />
        </Space>
        {week.map((w, i) => (
          <Space key={i} style={{ display: 'flex', marginBottom: 8 }} wrap>
            <Typography.Text style={{ display: 'inline-block', width: 56 }}>{t(`businessHours.day.${DAYS[i]}` as MessageKey)}</Typography.Text>
            <Switch
              size="small"
              aria-label={`${t('businessHours.open')} ${t(`businessHours.day.${DAYS[i]}` as MessageKey)}`}
              disabled={!canManage}
              checked={!!w}
              onChange={(on) => setDay(i, on ? { start: '09:00', end: '18:00' } : null)}
            />
            {w ? (
              <>
                <Input
                  size="small"
                  style={{ width: 80 }}
                  aria-label={`${t('businessHours.start')} ${t(`businessHours.day.${DAYS[i]}` as MessageKey)}`}
                  disabled={!canManage}
                  value={w.start}
                  status={TIME.test(w.start) ? undefined : 'error'}
                  onChange={(e) => setDay(i, { ...w, start: e.target.value })}
                />
                –
                <Input
                  size="small"
                  style={{ width: 80 }}
                  aria-label={`${t('businessHours.end')} ${t(`businessHours.day.${DAYS[i]}` as MessageKey)}`}
                  disabled={!canManage}
                  value={w.end}
                  status={END.test(w.end) && w.start < w.end ? undefined : 'error'}
                  onChange={(e) => setDay(i, { ...w, end: e.target.value })}
                />
              </>
            ) : (
              <Tag>{t('businessHours.closed')}</Tag>
            )}
          </Space>
        ))}
        {canManage && (
          <Button type="primary" loading={saving} disabled={invalid} onClick={() => void saveHours()} data-testid="business-hours-save">
            {t('common.save')}
          </Button>
        )}
      </Card>
      <Card
        size="small"
        title={t('businessHours.holidays')}
        extra={
          <Space>
            <Segmented value={year} onChange={(v) => setYear(Number(v))} options={[year - 1, year, year + 1].map((y) => ({ value: y, label: String(y) }))} />
            {canManage && (
              <Button
                size="small"
                icon={<PlusOutlined />}
                onClick={() => {
                  form.resetFields();
                  form.setFieldsValue({ kind: 'OFF' });
                  setAdding(true);
                }}
                data-testid="holiday-new"
              >
                {t('businessHours.addHoliday')}
              </Button>
            )}
          </Space>
        }
      >
        <Table<Holiday>
          rowKey="id"
          size="small"
          data-testid="holiday-table"
          dataSource={items}
          pagination={false}
          locale={{ emptyText: t('businessHours.noHolidays') }}
          columns={[
            { title: t('businessHours.date'), dataIndex: 'date' },
            { title: t('businessHours.name'), dataIndex: 'name' },
            { title: t('businessHours.kind'), render: (_, h) => (h.kind === 'OFF' ? <Tag color="red">{t('businessHours.kindOff')}</Tag> : <Tag color="blue">{t('businessHours.kindWorkday', { start: h.start ?? '', end: h.end ?? '' })}</Tag>) },
            ...(canManage
              ? [
                  {
                    title: t('common.actions'),
                    render: (_: unknown, h: Holiday) => (
                      <Popconfirm title={t('common.confirmDelete')} onConfirm={() => void remove(h)}>
                        <Button type="link" size="small" danger>
                          {t('common.delete')}
                        </Button>
                      </Popconfirm>
                    ),
                  },
                ]
              : []),
          ]}
        />
      </Card>
      <Modal title={t('businessHours.addHoliday')} open={adding} onCancel={() => setAdding(false)} onOk={() => void addHoliday()} okText={t('common.save')} destroyOnHidden>
        <Form form={form} layout="vertical" name="holiday">
          <Form.Item name="date" label={t('businessHours.date')} rules={[{ required: true, message: t('common.required', { field: t('businessHours.date') }) }]}>
            <DatePicker style={{ width: 200 }} />
          </Form.Item>
          <Form.Item name="name" label={t('businessHours.name')} rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('businessHours.name') }) }]}>
            <Input maxLength={50} />
          </Form.Item>
          <Form.Item name="kind" label={t('businessHours.kind')}>
            <Segmented
              options={[
                { value: 'OFF', label: t('businessHours.kindOff') },
                { value: 'WORKDAY', label: t('businessHours.kindWorkdayShort') },
              ]}
            />
          </Form.Item>
          {kind === 'WORKDAY' && (
            <Space>
              <Form.Item name="start" label={t('businessHours.start')} initialValue="09:00" rules={[{ pattern: TIME, message: t('businessHours.timeFormat') }]}>
                <Input style={{ width: 100 }} />
              </Form.Item>
              <Form.Item name="end" label={t('businessHours.end')} initialValue="18:00" rules={[{ pattern: END, message: t('businessHours.timeFormat') }]}>
                <Input style={{ width: 100 }} />
              </Form.Item>
            </Space>
          )}
        </Form>
      </Modal>
    </Card>
  );
}
