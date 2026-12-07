/**
 * 隐私与合规页（设置 › 隐私与合规，需 privacy.manage，仅管理员）：设置线索保留期限，预览超过期限的线索数并执行
 * 匿名化（每次最多 200 条，不可恢复）；显示已匿名化的线索与联系人数量。
 * Privacy page (Setup › Privacy, privacy.manage, admins only): set the lead retention period, preview the leads past
 * it and anonymise them (up to 200 per run, irreversible); shows how many leads and contacts are anonymised.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { App, Button, Card, Descriptions, InputNumber, Popconfirm, Space, Switch, Typography } from 'antd';
import { t } from '@/i18n';
import { api } from '@/lib/api';

interface Privacy {
  leadRetentionDays: number | null;
  due: number;
  batch: number;
  anonymized: { leads: number; contacts: number };
}

export default function PrivacyPage() {
  const { message } = App.useApp();
  const [data, setData] = useState<Privacy | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [days, setDays] = useState<number>(365);
  const [busy, setBusy] = useState(false);

  const apply = useCallback((p: Privacy) => {
    setData(p);
    setEnabled(p.leadRetentionDays !== null);
    if (p.leadRetentionDays) setDays(p.leadRetentionDays);
  }, []);
  const load = useCallback(() => {
    api<Privacy>('/api/privacy')
      .then(apply)
      .catch((err: Error) => message.error(err.message));
  }, [apply, message]);
  useEffect(load, [load]);

  const save = async () => {
    setBusy(true);
    try {
      apply(await api<Privacy>('/api/privacy', { method: 'PUT', body: { leadRetentionDays: enabled ? days : null } }));
      message.success(t('common.saved'));
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const runNow = async () => {
    setBusy(true);
    try {
      const r = await api<{ anonymized: number; remaining: number }>('/api/privacy/retention', { method: 'POST' });
      message.success(t('privacy.retentionDone', { n: r.anonymized, m: r.remaining }));
      load();
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title={t('privacy.title')}>
      <Typography.Paragraph type="secondary">{t('privacy.hint')}</Typography.Paragraph>
      <Card size="small" title={t('privacy.retentionTitle')} style={{ marginBottom: 16 }}>
        <Typography.Paragraph type="secondary">{t('privacy.retentionHint')}</Typography.Paragraph>
        <Space wrap align="center" style={{ marginBottom: 12 }}>
          <Switch checked={enabled} onChange={setEnabled} aria-label={t('privacy.retentionEnabled')} />
          <Typography.Text>{t('privacy.retentionEnabled')}</Typography.Text>
          <InputNumber min={30} max={3650} precision={0} value={days} disabled={!enabled} onChange={(v) => setDays(v ?? 365)} aria-label={t('privacy.retentionDays')} addonAfter={t('privacy.days')} />
          <Button type="primary" loading={busy} onClick={() => void save()}>
            {t('common.save')}
          </Button>
        </Space>
        {data?.leadRetentionDays && (
          <Space wrap align="center" data-testid="retention-due">
            <Typography.Text>{t('privacy.due', { n: data.due, days: data.leadRetentionDays })}</Typography.Text>
            <Popconfirm title={t('privacy.runConfirm', { n: Math.min(data.due, data.batch) })} onConfirm={() => void runNow()} disabled={!data.due}>
              <Button danger disabled={!data.due} loading={busy}>
                {t('privacy.runNow')}
              </Button>
            </Popconfirm>
          </Space>
        )}
      </Card>
      <Descriptions size="small" bordered column={2} title={t('privacy.summary')}>
        <Descriptions.Item label={t('nav.leads')}>{data?.anonymized.leads ?? '—'}</Descriptions.Item>
        <Descriptions.Item label={t('nav.contacts')}>{data?.anonymized.contacts ?? '—'}</Descriptions.Item>
      </Descriptions>
    </Card>
  );
}
