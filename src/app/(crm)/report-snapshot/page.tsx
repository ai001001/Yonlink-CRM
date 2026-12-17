/**
 * 定时报表结果页（#104）：/report-snapshot?id=…，显示一份发给当前用户的结果快照（按运行时的定义与当时的可见范围）；
 * 不带 id 时列出最近收到的结果。只有收件人本人能查看。
 * Scheduled report result page (#104): /report-snapshot?id=… shows one snapshot sent to the user (with the definition
 * and visibility at run time); without an id it lists recent results. Only the recipient may view it.
 */
'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Card, Empty, List, Result as AntResult, Spin, Typography } from 'antd';
import { ReportResultView, useCatalog, type Definition, type Result } from '@/components/CustomReport';
import { t } from '@/i18n';
import { api } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';

interface Snapshot {
  id: string;
  reportId: string;
  reportName: string;
  createdAt: string;
  result: { definition: Definition; result: Result };
}

function SnapshotView({ id }: { id: string }) {
  const catalog = useCatalog();
  const [snap, setSnap] = useState<Snapshot | null | 'missing'>(null);
  useEffect(() => {
    api<Snapshot>(`/api/report-snapshots/${id}`)
      .then(setSnap)
      .catch(() => setSnap('missing'));
  }, [id]);
  if (snap === 'missing') return <AntResult status="404" title={t('reportSchedules.snapshotMissing')} extra={<Link href="/report-snapshot">{t('reportSchedules.allSnapshots')}</Link>} />;
  if (!snap || !catalog) return <Spin />;
  return (
    <Card title={snap.reportName} extra={<Link href="/report-snapshot">{t('reportSchedules.allSnapshots')}</Link>} data-testid="report-snapshot">
      <Typography.Paragraph type="secondary">{t('reportSchedules.snapshotAt', { time: fmtDateTime(snap.createdAt) })}</Typography.Paragraph>
      <ReportResultView catalog={catalog} definition={snap.result.definition} result={snap.result.result} compact />
    </Card>
  );
}

function SnapshotList() {
  const [items, setItems] = useState<{ id: string; reportName: string; createdAt: string }[] | null>(null);
  useEffect(() => {
    api<{ id: string; reportName: string; createdAt: string }[]>('/api/report-snapshots')
      .then(setItems)
      .catch(() => setItems([]));
  }, []);
  return (
    <Card title={t('reportSchedules.allSnapshots')}>
      {items === null ? (
        <Spin />
      ) : items.length === 0 ? (
        <Empty description={t('reportSchedules.noSnapshots')} />
      ) : (
        <List dataSource={items} renderItem={(s) => <List.Item extra={fmtDateTime(s.createdAt)}><Link href={`/report-snapshot?id=${s.id}`}>{s.reportName}</Link></List.Item>} />
      )}
    </Card>
  );
}

function Inner() {
  const id = useSearchParams().get('id');
  return id ? <SnapshotView key={id} id={id} /> : <SnapshotList />;
}

export default function ReportSnapshotPage() {
  return (
    <Suspense>
      <Inner />
    </Suspense>
  );
}
