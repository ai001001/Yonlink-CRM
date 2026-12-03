/**
 * 商机赢单预测界面（#76）：整页摘要中的可能性标签，与“赢单预测”页签（可能性、依据、各因素与风险提示）。
 * 预测由服务端按本组织已结束商机的统计规律计算；数据不足时如实显示，不给数值。
 * Deal win prediction UI (#76): the probability tag in the page summary and the "Win prediction" tab (probability,
 * basis, factors and risks). The server computes it from the organization's closed deals; with too little data it
 * says so instead of showing a number.
 */
'use client';

import { useEffect, useState } from 'react';
import { Alert, Descriptions, Empty, List, Progress, Space, Tag, Tooltip, Typography } from 'antd';
import { t, tEnum, type MessageKey } from '@/i18n';
import { api } from '@/lib/api';

/** 修正因素 / factor */
interface Factor {
  key: 'amount' | 'owner' | 'account' | 'campaign';
  group: string;
  rate: number;
  delta: number;
  samples: number;
}
/** 风险 / risk */
type Risk = { key: 'overdue'; days: number } | { key: 'stalled'; days: number; median: number } | { key: 'inactive'; days: number | null };
/** 预测 / prediction */
export type Prediction =
  | { status: 'closed'; stage: string }
  | { status: 'insufficient'; closed: number; won: number; required: number; risks: Risk[] }
  | { status: 'ok'; probability: number; stageRate: number; overall: number; closed: number; won: number; factors: Factor[]; risks: Risk[] };

/** 可能性颜色 / probability colour */
const color = (p: number) => (p >= 70 ? 'green' : p >= 40 ? 'gold' : 'red');

/**
 * 读取预测（version 变化时重新读取）。
 * Load the prediction (reloads when version changes).
 */
export function usePrediction(dealId: string, version: string): Prediction | null {
  const [data, setData] = useState<Prediction | null>(null);
  useEffect(() => {
    api<Prediction>(`/api/deals/${dealId}/prediction`)
      .then(setData)
      .catch(() => setData(null));
  }, [dealId, version]);
  return data;
}

/**
 * 摘要中的可能性标签（有风险时附数量）。
 * The probability tag in the summary (with the number of risks).
 */
export function PredictionTag({ dealId, version }: { dealId: string; version: string }) {
  const p = usePrediction(dealId, version);
  if (!p || p.status === 'closed') return null;
  if (p.status === 'insufficient') return <Tag data-testid="prediction-tag">{t('prediction.tagInsufficient')}</Tag>;
  return (
    <Tooltip title={p.risks.length ? t('prediction.riskCount', { n: p.risks.length }) : undefined}>
      <Tag color={color(p.probability)} data-testid="prediction-tag">
        {t('prediction.tag', { p: p.probability })}
        {p.risks.length ? ' ⚠' : ''}
      </Tag>
    </Tooltip>
  );
}

/** 风险文字 / risk text */
const riskText = (r: Risk) =>
  r.key === 'overdue' ? t('prediction.risk.overdue', { days: r.days }) : r.key === 'stalled' ? t('prediction.risk.stalled', { days: r.days, median: r.median }) : r.days === null ? t('prediction.risk.neverTouched') : t('prediction.risk.inactive', { days: r.days });

/**
 * “赢单预测”页签。
 * The "Win prediction" tab.
 */
export function PredictionPanel({ dealId, version }: { dealId: string; version: string }) {
  const p = usePrediction(dealId, version);
  if (!p) return null;
  if (p.status === 'closed') return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('prediction.closed', { stage: tEnum('dealStage', p.stage) })} />;
  const risks = p.risks.length > 0 && (
    <List
      size="small"
      header={<Typography.Text strong>{t('prediction.risks')}</Typography.Text>}
      dataSource={p.risks}
      renderItem={(r) => (
        <List.Item data-testid="prediction-risk">
          <Typography.Text type="warning">⚠ {riskText(r)}</Typography.Text>
        </List.Item>
      )}
    />
  );
  if (p.status === 'insufficient') {
    return (
      <div data-testid="prediction-panel">
        <Alert type="info" showIcon title={t('prediction.insufficient', { closed: p.closed, required: p.required })} style={{ marginBottom: 12 }} />
        {risks}
      </div>
    );
  }
  return (
    <div data-testid="prediction-panel">
      <Space align="center" size={24} wrap style={{ marginBottom: 12 }}>
        <Progress type="circle" percent={p.probability} size={96} strokeColor={{ green: '#52c41a', gold: '#faad14', red: '#ff4d4f' }[color(p.probability)]} format={(v) => `${v}%`} />
        <Descriptions size="small" column={1}>
          <Descriptions.Item label={t('prediction.stageRate')}>{p.stageRate}%</Descriptions.Item>
          <Descriptions.Item label={t('prediction.overall')}>{p.overall}%</Descriptions.Item>
          <Descriptions.Item label={t('prediction.sample')}>{t('prediction.sampleText', { closed: p.closed, won: p.won })}</Descriptions.Item>
        </Descriptions>
      </Space>
      <List
        size="small"
        header={<Typography.Text strong>{t('prediction.factors')}</Typography.Text>}
        locale={{ emptyText: t('prediction.noFactors') }}
        dataSource={p.factors}
        renderItem={(f) => (
          <List.Item data-testid="prediction-factor" extra={<Tag color={f.delta > 0 ? 'green' : f.delta < 0 ? 'red' : 'default'}>{f.delta > 0 ? `+${f.delta}` : f.delta}</Tag>}>
            {t(`prediction.factor.${f.key}.${f.group}` as MessageKey, { rate: f.rate, n: f.samples })}
          </List.Item>
        )}
      />
      {risks}
      <Typography.Paragraph type="secondary" style={{ marginTop: 12, fontSize: 12 }}>
        {t('prediction.disclaimer')}
      </Typography.Paragraph>
    </div>
  );
}
