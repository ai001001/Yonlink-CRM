/**
 * 平台管理后台（只对平台管理员显示，服务端另行校验）：各公司概况，停用（须填原因）与启用；邀请码的生成（只显示一次）、
 * 列表与作废。不显示任何公司的业务记录内容。
 * Platform console (shown to platform admins only; checked server-side): company overview, disabling (with a
 * reason) and enabling; issuing (shown once), listing and voiding invite codes. No company's business records are shown.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, Card, DatePicker, Form, Input, InputNumber, Modal, Popconfirm, Space, Table, Tabs, Tag, Typography } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { t } from '@/i18n';
import { api } from '@/lib/api';
import { fmtDate, fmtDateTime } from '@/lib/format';

interface Org {
  id: string;
  name: string;
  isPlatform: boolean;
  createdAt: string;
  disabledAt: string | null;
  disabledReason: string | null;
  expiresAt: string | null;
  users: number;
  activeUsers: number;
  accounts: number;
  leads: number;
  deals: number;
  lastLogin: string | null;
  inviteNote: string | null;
}
interface Invite {
  id: string;
  note: string | null;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  status: 'ACTIVE' | 'USED' | 'EXPIRED';
  organization: { id: string; name: string } | null;
}

const STATUS_COLOR = { ACTIVE: 'green', USED: 'blue', EXPIRED: 'default' } as const;

export default function PlatformPage() {
  const { message } = App.useApp();
  const [orgs, setOrgs] = useState<Org[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [loading, setLoading] = useState(true);
  const [disabling, setDisabling] = useState<Org | null>(null);
  const [renewing, setRenewing] = useState<Org | null>(null);
  const [expiry, setExpiry] = useState<Dayjs | null>(null);
  const [issuing, setIssuing] = useState(false);
  const [issued, setIssued] = useState<{ code: string; note: string | null; expiresAt: string } | null>(null);
  const [disableForm] = Form.useForm<{ reason: string }>();
  const [inviteForm] = Form.useForm<{ note?: string; validDays: number }>();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [o, i] = await Promise.all([api<{ items: Org[] }>('/api/platform/organizations'), api<{ items: Invite[] }>('/api/platform/invite-codes')]);
      setOrgs(o.items);
      setInvites(i.items);
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [message]);
  useEffect(() => {
    // 进入页面时读取（load 内部设置状态）/ load on mount (load sets state)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      message.success(ok);
      await load();
    } catch (err) {
      message.error((err as Error).message);
    }
  };

  return (
    <Card title={t('platform.title')} data-testid="platform">
      <Typography.Paragraph type="secondary">{t('platform.hint')}</Typography.Paragraph>
      <Tabs
        items={[
          {
            key: 'orgs',
            label: t('platform.orgs'),
            children: (
              <Table<Org>
                rowKey="id"
                loading={loading}
                dataSource={orgs}
                pagination={false}
                scroll={{ x: 'max-content' }}
                data-testid="platform-orgs"
                columns={[
                  {
                    title: t('platform.org'),
                    render: (_, r) => (
                      <Space wrap>
                        <span>{r.name}</span>
                        {r.isPlatform && <Tag color="purple">{t('platform.platformOrg')}</Tag>}
                        {r.disabledAt ? <Tag color="red">{t('platform.disabled')}</Tag> : <Tag color="green">{t('platform.active')}</Tag>}
                      </Space>
                    ),
                  },
                  { title: t('platform.users'), render: (_, r) => `${r.activeUsers} / ${r.users}` },
                  { title: t('platform.records'), render: (_, r) => t('platform.recordCounts', { accounts: r.accounts, leads: r.leads, deals: r.deals }) },
                  {
                    title: t('platform.expiresAt'),
                    render: (_, r) => {
                      if (r.isPlatform) return '—';
                      if (!r.expiresAt) return <Tag>{t('platform.noExpiry')}</Tag>;
                      const days = Math.ceil((new Date(r.expiresAt).getTime() - Date.now()) / 86_400_000);
                      return (
                        <Space>
                          <span>{fmtDate(r.expiresAt)}</span>
                          {days <= 0 ? <Tag color="red">{t('platform.expired')}</Tag> : days <= 7 ? <Tag color="orange">{t('platform.daysLeft', { days })}</Tag> : null}
                        </Space>
                      );
                    },
                  },
                  { title: t('platform.lastLogin'), render: (_, r) => fmtDateTime(r.lastLogin) || '—' },
                  { title: t('platform.createdAt'), render: (_, r) => fmtDateTime(r.createdAt) },
                  { title: t('platform.invite'), render: (_, r) => r.inviteNote ?? '—' },
                  { title: t('platform.disabledReason'), render: (_, r) => (r.disabledAt ? `${fmtDateTime(r.disabledAt)} · ${r.disabledReason ?? ''}` : '—') },
                  {
                    title: t('common.actions'),
                    render: (_, r) =>
                      r.isPlatform ? null : (
                        <Space>
                          <Button size="small" onClick={() => { setExpiry(r.expiresAt ? dayjs(r.expiresAt) : null); setRenewing(r); }}>
                            {t('platform.setExpiry')}
                          </Button>
                          {r.disabledAt ? (
                        <Popconfirm title={t('platform.enableConfirm', { name: r.name })} onConfirm={() => run(() => api(`/api/platform/organizations/${r.id}/enable`, { method: 'POST' }), t('platform.enabledOk'))}>
                          <Button size="small">{t('platform.enable')}</Button>
                        </Popconfirm>
                      ) : (
                        <Button size="small" danger onClick={() => { disableForm.resetFields(); setDisabling(r); }}>
                          {t('platform.disable')}
                        </Button>
                          )}
                        </Space>
                      ),
                  },
                ]}
              />
            ),
          },
          {
            key: 'invites',
            label: t('platform.invites'),
            children: (
              <>
                <Button type="primary" style={{ marginBottom: 12 }} onClick={() => { inviteForm.resetFields(); setIssued(null); setIssuing(true); }}>
                  {t('platform.newInvite')}
                </Button>
                <Table<Invite>
                  rowKey="id"
                  loading={loading}
                  dataSource={invites}
                  pagination={{ pageSize: 20 }}
                  scroll={{ x: 'max-content' }}
                  data-testid="platform-invites"
                  columns={[
                    { title: t('platform.note'), render: (_, r) => r.note ?? '—' },
                    { title: t('platform.status'), render: (_, r) => <Tag color={STATUS_COLOR[r.status]}>{t(`platform.status.${r.status}`)}</Tag> },
                    { title: t('platform.createdAt'), render: (_, r) => fmtDateTime(r.createdAt) },
                    { title: t('platform.expiresAt'), render: (_, r) => fmtDateTime(r.expiresAt) },
                    { title: t('platform.usedBy'), render: (_, r) => (r.organization ? `${r.organization.name} · ${fmtDateTime(r.usedAt)}` : '—') },
                    {
                      title: t('common.actions'),
                      render: (_, r) =>
                        r.status === 'ACTIVE' ? (
                          <Popconfirm title={t('platform.revokeConfirm')} onConfirm={() => run(() => api(`/api/platform/invite-codes/${r.id}/revoke`, { method: 'POST' }), t('platform.revokedOk'))}>
                            <Button size="small" danger>
                              {t('platform.revoke')}
                            </Button>
                          </Popconfirm>
                        ) : null,
                    },
                  ]}
                />
              </>
            ),
          },
        ]}
      />

      <Modal
        title={disabling ? t('platform.disableTitle', { name: disabling.name }) : ''}
        open={!!disabling}
        onCancel={() => setDisabling(null)}
        okButtonProps={{ danger: true }}
        okText={t('platform.disable')}
        onOk={async () => {
          const v = await disableForm.validateFields();
          await run(() => api(`/api/platform/organizations/${disabling!.id}/disable`, { method: 'POST', body: { reason: v.reason } }), t('platform.disabledOk'));
          setDisabling(null);
        }}
      >
        <Alert type="warning" showIcon title={t('platform.disableWarn')} style={{ marginBottom: 12 }} />
        <Form form={disableForm} layout="vertical" name="platform-disable">
          <Form.Item name="reason" label={t('platform.disabledReason')} rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('platform.disabledReason') }) }]}>
            <Input maxLength={200} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={renewing ? t('platform.expiryTitle', { name: renewing.name }) : ''}
        open={!!renewing}
        onCancel={() => setRenewing(null)}
        okText={t('common.save')}
        onOk={async () => {
          await run(() => api(`/api/platform/organizations/${renewing!.id}/expiry`, { method: 'POST', body: { expiresAt: expiry ? expiry.endOf('day').toISOString() : null } }), t('platform.expirySaved'));
          setRenewing(null);
        }}
      >
        <Typography.Paragraph type="secondary">{t('platform.expiryHint')}</Typography.Paragraph>
        <Space direction="vertical" style={{ width: '100%' }}>
          <DatePicker value={expiry} onChange={setExpiry} allowClear aria-label={t('platform.expiresAt')} data-testid="expiry-date" style={{ width: 200 }} />
          <Space wrap>
            {[30, 90, 365].map((d) => (
              <Button key={d} size="small" onClick={() => setExpiry((expiry && expiry.isAfter(dayjs()) ? expiry : dayjs()).add(d, 'day'))}>
                {t('platform.extendDays', { days: d })}
              </Button>
            ))}
            <Button size="small" onClick={() => setExpiry(null)}>
              {t('platform.noExpiry')}
            </Button>
          </Space>
        </Space>
      </Modal>

      <Modal
        title={t('platform.newInvite')}
        open={issuing}
        onCancel={() => setIssuing(false)}
        footer={issued ? <Button type="primary" onClick={() => setIssuing(false)}>{t('common.close')}</Button> : undefined}
        okText={t('platform.issue')}
        onOk={async () => {
          const v = await inviteForm.validateFields();
          try {
            const r = await api<{ code: string; note: string | null; expiresAt: string }>('/api/platform/invite-codes', { method: 'POST', body: { note: v.note || undefined, validDays: v.validDays } });
            setIssued(r);
            void load();
          } catch (err) {
            message.error((err as Error).message);
          }
        }}
      >
        {issued ? (
          <div data-testid="invite-issued">
            <Alert type="success" showIcon title={t('platform.issuedHint')} style={{ marginBottom: 12 }} />
            <Typography.Paragraph copyable={{ text: issued.code }} style={{ fontSize: 18, fontFamily: 'monospace' }} data-testid="invite-code">
              {issued.code}
            </Typography.Paragraph>
            <Typography.Paragraph type="secondary">{t('platform.issuedMeta', { date: fmtDateTime(issued.expiresAt), url: `${window.location.origin}/register` })}</Typography.Paragraph>
          </div>
        ) : (
          <Form form={inviteForm} layout="vertical" name="platform-invite" initialValues={{ validDays: 30 }}>
            <Form.Item name="note" label={t('platform.note')} extra={t('platform.noteHint')}>
              <Input maxLength={200} />
            </Form.Item>
            <Form.Item name="validDays" label={t('platform.validDays')} rules={[{ required: true, type: 'number', min: 1, max: 365, message: t('platform.validDaysRule') }]}>
              <InputNumber min={1} max={365} precision={0} style={{ width: 160 }} />
            </Form.Item>
          </Form>
        )}
      </Modal>
    </Card>
  );
}
