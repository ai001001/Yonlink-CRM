/**
 * 仪表盘页（分析 › 仪表盘）：选择自己的或共享的仪表盘，按组件显示报表结果或关键指标；新建、编辑（创建人）、复制、删除。
 * 组件引用已保存的自定义报表，结果以当前用户身份计算。
 * Dashboards (Analytics › Dashboards): pick an own or shared dashboard; components show report results or key figures;
 * create, edit (creator), copy and delete. Components reference saved custom reports; results are computed for the
 * current user.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Alert, App, Button, Card, Col, Empty, Form, Input, Modal, Popconfirm, Row, Select, Space, Spin, Statistic, Switch, Tag, Typography } from 'antd';
import { ArrowDownOutlined, ArrowUpOutlined, CopyOutlined, DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons';
import { usePermissions } from '@/components/AuthProvider';
import { measureLabel, ReportResultView, reportFields, useCatalog, type Definition, type Result } from '@/components/CustomReport';
import { t, type MessageKey } from '@/i18n';
import { api, ClientApiError } from '@/lib/api';
import { fmtMoney } from '@/lib/format';

type Metric = 'COUNT' | 'MEASURE_0' | 'MEASURE_1' | 'MEASURE_2';
interface Component {
  id?: string;
  type: 'REPORT' | 'KPI';
  reportId: string;
  title: string | null;
  width: 1 | 2;
  metric: Metric;
}
interface Dashboard {
  id: string;
  name: string;
  description: string | null;
  shared: boolean;
  components: Component[];
  mine: boolean;
  owner: { id: string; name: string };
}
type ComponentData =
  | { id: string; ok: true; report: { id: string; name: string; definition: Definition }; result?: Result; value?: string | number | null; currency?: string | null }
  | { id: string; ok: false; error: 'report_unavailable' | 'field_hidden' | 'metric_unavailable' | 'failed' };
interface ReportOption {
  id: string;
  name: string;
  shared: boolean;
  groupBy: unknown;
  measures: Definition['measures'];
  entity: Definition['entity'];
  moduleId: string | null;
}

/** 记住最近查看的仪表盘（仅本浏览器）/ remember the last viewed dashboard (this browser only) */
const LAST_KEY = 'yonlink-crm.dashboard';
const readLast = () => {
  try {
    return localStorage.getItem(LAST_KEY);
  } catch {
    return null;
  }
};
const writeLast = (id: string) => {
  try {
    localStorage.setItem(LAST_KEY, id);
  } catch {
    // 存储不可用时忽略 / ignore unavailable storage
  }
};

/** 错误提示 / error text */
function errorText(err: unknown): string {
  const d = err instanceof ClientApiError ? err.details : undefined;
  if (d?.name?.[0] === 'taken') return t('dashboards.taken');
  if (d?.name?.[0] === 'limit_reached') return t('dashboards.limit');
  if (d && Object.values(d).some((v) => v.includes('report_not_shared'))) return t('dashboards.reportNotShared');
  return (err as Error).message;
}

export default function DashboardsPage() {
  const { message } = App.useApp();
  const perm = usePermissions();
  const catalog = useCatalog();
  const [list, setList] = useState<Dashboard[] | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [data, setData] = useState<{ dashboard: Dashboard; components: ComponentData[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [reports, setReports] = useState<ReportOption[]>([]);
  const [editing, setEditing] = useState<Dashboard | 'new' | null>(null);
  const [draft, setDraft] = useState<Component[]>([]);
  const [form] = Form.useForm<{ name: string; description?: string; shared: boolean }>();

  const loadList = useCallback(async (select?: string) => {
    const r = await api<{ items: Dashboard[] }>('/api/dashboards');
    setList(r.items);
    const wanted = select ?? readLast();
    setCurrent(r.items.find((d) => d.id === wanted)?.id ?? r.items[0]?.id ?? null);
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 初次读取 / initial load
    loadList().catch((err: unknown) => message.error((err as Error).message));
    api<{ items: ReportOption[] }>('/api/custom-reports')
      .then((r) => setReports(r.items))
      .catch(() => setReports([]));
  }, [loadList, message]);

  const loadData = useCallback(() => {
    if (!current) {
      setData(null);
      return;
    }
    writeLast(current);
    setLoading(true);
    api<{ dashboard: Dashboard; components: ComponentData[] }>(`/api/dashboards/${current}/data`)
      .then(setData)
      .catch((err: unknown) => message.error((err as Error).message))
      .finally(() => setLoading(false));
  }, [current, message]);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(loadData, [loadData]);

  const open = (d: Dashboard | 'new') => {
    form.resetFields();
    form.setFieldsValue(d === 'new' ? { name: '', description: '', shared: false } : { name: d.name, description: d.description ?? '', shared: d.shared });
    setDraft(d === 'new' ? [] : d.components.map((c) => ({ ...c })));
    setEditing(d);
  };

  const save = async () => {
    const v = await form.validateFields();
    const body = { ...v, description: v.description || null, components: draft.map((c) => ({ ...c, title: c.title || null })) };
    try {
      const d = editing === 'new' ? await api<Dashboard>('/api/dashboards', { method: 'POST', body }) : await api<Dashboard>(`/api/dashboards/${(editing as Dashboard).id}`, { method: 'PATCH', body });
      message.success(t('common.saved'));
      setEditing(null);
      await loadList(d.id);
      loadData();
    } catch (err) {
      message.error(errorText(err));
    }
  };

  const dashboard = list?.find((d) => d.id === current) ?? null;
  const reportOf = (id: string) => reports.find((r) => r.id === id);
  const set = (i: number, patch: Partial<Component>) => setDraft((list) => list.map((c, k) => (k === i ? { ...c, ...patch } : c)));
  const move = (i: number, d: -1 | 1) =>
    setDraft((list) => {
      const next = [...list];
      [next[i], next[i + d]] = [next[i + d]!, next[i]!];
      return next;
    });

  /** 组件内容 / component body */
  const body = (c: Component, cd: ComponentData | undefined) => {
    if (!cd) return null;
    if (!cd.ok) return <Alert type="warning" showIcon title={t(`dashboards.error.${cd.error}` as MessageKey)} />;
    if (c.type === 'KPI') {
      const m = c.metric === 'COUNT' ? null : cd.report.definition.measures[Number(c.metric.slice(8))];
      const amount = m && (catalog ? reportFields(catalog, cd.report.definition)[m.field] : undefined)?.type === 'amount';
      const shown = cd.value === null || cd.value === undefined ? '—' : amount ? fmtMoney(String(cd.value), cd.currency ?? undefined) : String(cd.value);
      return <Statistic title={m ? measureLabel((catalog ? reportFields(catalog, cd.report.definition)[m.field] : undefined), m) : t('dashboards.metric.COUNT')} value={shown} data-testid="kpi-value" />;
    }
    return catalog && cd.result ? <ReportResultView catalog={catalog} definition={cd.report.definition} result={cd.result} compact /> : null;
  };

  return (
    <Card
      title={t('dashboards.title')}
      extra={
        <Space wrap>
          <Select
            style={{ minWidth: 220 }}
            aria-label={t('dashboards.title')}
            data-testid="dashboard-select"
            value={current ?? undefined}
            placeholder={t('dashboards.none')}
            onChange={setCurrent}
            options={[
              { label: t('dashboards.mine'), options: (list ?? []).filter((d) => d.mine).map((d) => ({ value: d.id, label: d.name })) },
              { label: t('dashboards.shared'), options: (list ?? []).filter((d) => !d.mine).map((d) => ({ value: d.id, label: `${d.name} · ${d.owner.name}` })) },
            ]}
          />
          <Button icon={<PlusOutlined />} onClick={() => open('new')} data-testid="dashboard-new">
            {t('dashboards.new')}
          </Button>
          {dashboard?.mine && (
            <Button icon={<EditOutlined />} onClick={() => open(dashboard)} data-testid="dashboard-edit">
              {t('common.edit')}
            </Button>
          )}
          {dashboard && !dashboard.mine && (
            <Button
              icon={<CopyOutlined />}
              data-testid="dashboard-clone"
              onClick={async () => {
                try {
                  const d = await api<Dashboard>(`/api/dashboards/${dashboard.id}/clone`, { method: 'POST', body: { name: t('dashboards.copyName', { name: dashboard.name }) } });
                  message.success(t('dashboards.cloned'));
                  await loadList(d.id);
                } catch (err) {
                  message.error(errorText(err));
                }
              }}
            >
              {t('dashboards.clone')}
            </Button>
          )}
          {dashboard && (dashboard.mine || (dashboard.shared && perm.can('view.share'))) && (
            <Popconfirm
              title={t('dashboards.confirmDelete', { name: dashboard.name })}
              onConfirm={async () => {
                try {
                  await api(`/api/dashboards/${dashboard.id}`, { method: 'DELETE' });
                  message.success(t('common.deleted'));
                  await loadList();
                } catch (err) {
                  message.error(errorText(err));
                }
              }}
            >
              <Button danger icon={<DeleteOutlined />}>
                {t('common.delete')}
              </Button>
            </Popconfirm>
          )}
        </Space>
      }
    >
      {list && !list.length && <Empty description={t('dashboards.empty')} />}
      {dashboard?.description && <Typography.Paragraph type="secondary">{dashboard.description}</Typography.Paragraph>}
      <Spin spinning={loading}>
        <Row gutter={[16, 16]} data-testid="dashboard-grid">
          {(data?.dashboard.id === current ? data.dashboard.components : []).map((c, i) => {
            const cd = data!.components[i];
            const name = c.title || (cd && cd.ok ? cd.report.name : t('dashboards.component'));
            return (
              <Col key={c.id} xs={24} lg={c.width === 2 ? 24 : 12}>
                <Card size="small" title={name} data-testid="dashboard-component" extra={cd && cd.ok ? <Link href={`/custom-reports?id=${cd.report.id}`}>{t('dashboards.openReport')}</Link> : null}>
                  {body(c, cd)}
                </Card>
              </Col>
            );
          })}
        </Row>
        {data && data.dashboard.id === current && !data.dashboard.components.length && <Empty description={t('dashboards.noComponents')} />}
      </Spin>

      <Modal title={editing === 'new' ? t('dashboards.new') : t('dashboards.edit')} open={editing !== null} onOk={() => void save()} onCancel={() => setEditing(null)} okText={t('common.save')} width={760} forceRender>
        <Form form={form} layout="vertical" name="dashboard">
          <Form.Item name="name" label={t('dashboards.name')} rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('dashboards.name') }) }]}>
            <Input maxLength={100} />
          </Form.Item>
          <Form.Item name="description" label={t('dashboards.description')}>
            <Input maxLength={500} />
          </Form.Item>
          <Form.Item name="shared" label={t('dashboards.shareLabel')} valuePropName="checked" extra={t('dashboards.shareHint')}>
            <Switch disabled={!perm.can('view.share')} />
          </Form.Item>
        </Form>
        <Typography.Text strong>{t('dashboards.components')}</Typography.Text>
        {!reports.length && <Alert type="info" showIcon title={t('dashboards.noReports')} style={{ margin: '8px 0' }} />}
        <div data-testid="component-editor">
          {draft.map((c, i) => {
            const r = reportOf(c.reportId);
            const measures = r?.groupBy ? r.measures : [];
            return (
              <Space key={c.id ?? `new-${i}`} wrap style={{ display: 'flex', margin: '8px 0', paddingBottom: 8, borderBottom: '1px solid #f0f2f5' }} data-testid="component-row">
                <Select
                  style={{ width: 110 }}
                  aria-label={t('dashboards.type')}
                  value={c.type}
                  onChange={(v) => set(i, { type: v, metric: 'COUNT' })}
                  options={(['REPORT', 'KPI'] as const).map((x) => ({ value: x, label: t(`dashboards.type.${x}` as MessageKey) }))}
                />
                <Select
                  style={{ width: 220 }}
                  aria-label={t('dashboards.report')}
                  value={c.reportId || undefined}
                  placeholder={t('dashboards.report')}
                  showSearch
                  optionFilterProp="label"
                  onChange={(v) => set(i, { reportId: v, metric: 'COUNT' })}
                  options={reports.map((x) => ({ value: x.id, label: x.shared ? x.name : `${x.name}${t('common.parens', { text: t('dashboards.private') })}` }))}
                />
                {c.type === 'KPI' && (
                  <Select
                    style={{ width: 180 }}
                    aria-label={t('dashboards.metric')}
                    value={c.metric}
                    onChange={(v) => set(i, { metric: v })}
                    options={[
                      { value: 'COUNT', label: t('dashboards.metric.COUNT') },
                      ...measures.map((m, k) => ({ value: `MEASURE_${k}`, label: catalog && r ? measureLabel(reportFields(catalog, r)[m.field], m) : m.field })),
                    ]}
                  />
                )}
                <Select style={{ width: 100 }} aria-label={t('dashboards.width')} value={c.width} onChange={(v) => set(i, { width: v })} options={[{ value: 1, label: t('dashboards.width.1') }, { value: 2, label: t('dashboards.width.2') }]} />
                <Input style={{ width: 150 }} aria-label={t('dashboards.componentTitle')} placeholder={t('dashboards.componentTitle')} maxLength={60} value={c.title ?? ''} onChange={(e) => set(i, { title: e.target.value })} />
                <Button size="small" icon={<ArrowUpOutlined />} disabled={i === 0} onClick={() => move(i, -1)} aria-label={t('dashboards.up')} />
                <Button size="small" icon={<ArrowDownOutlined />} disabled={i === draft.length - 1} onClick={() => move(i, 1)} aria-label={t('dashboards.down')} />
                <Button size="small" danger icon={<DeleteOutlined />} onClick={() => setDraft((list) => list.filter((_, k) => k !== i))} aria-label={t('common.delete')} />
                {r && !r.shared && form.getFieldValue('shared') && <Tag color="orange">{t('dashboards.reportNotShared')}</Tag>}
              </Space>
            );
          })}
        </div>
        <Button
          icon={<PlusOutlined />}
          disabled={draft.length >= 12 || !reports.length}
          onClick={() => setDraft((list) => [...list, { type: 'REPORT', reportId: reports[0]?.id ?? '', title: null, width: 1, metric: 'COUNT' }])}
          data-testid="component-add"
        >
          {t('dashboards.addComponent')}
        </Button>
      </Modal>
    </Card>
  );
}
