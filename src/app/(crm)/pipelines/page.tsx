/**
 * 销售管道页（设置 › 销售管道，需 customfield.manage）：列出管道（阶段、商机数、默认、启用），新建、编辑、设为默认、删除。
 * 阶段从组织的商机阶段中勾选（按下拉选项中的顺序），赢单与输单必选并排在最后。
 * Sales pipelines (Setup › Sales pipelines, customfield.manage): list (stages, deal count, default, active), create,
 * edit, make default and delete. Stages are ticked from the organization's deal stages (in pick-list order); won and
 * lost are required and last.
 */
'use client';

import { useState } from 'react';
import { Alert, App, Button, Card, Checkbox, Form, Input, Modal, Popconfirm, Space, Switch, Table, Tag, Typography } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { usePermissions } from '@/components/AuthProvider';
import { t, tEnum } from '@/i18n';
import { api, ClientApiError } from '@/lib/api';
import { toFormErrors } from '@/lib/hooks';
import { CLOSED_STAGES, CUSTOM_STAGES, DEAL_STAGES, usePipelines, type Pipeline } from '@/lib/pipelines';
import { pickValues, picklistOf } from '@/lib/picklists';

const ALL = DEAL_STAGES;

/** 错误提示 / error text */
function errorText(err: unknown): string {
  const d = err instanceof ClientApiError ? err.details : undefined;
  if (d?.stages?.some((x) => x.startsWith('inactive_stage:'))) return t('pipelines.inactiveStage', { list: d.stages.map((x) => tEnum('dealStage', x.slice('inactive_stage:'.length))).join(t('common.listSep')) });
  if (d?.stages?.some((x) => x.startsWith('in_use:'))) return t('pipelines.stagesInUse', { list: d.stages.map((x) => tEnum('dealStage', x.slice(7))).join(t('common.listSep')) });
  if (d?.pipeline?.[0] === 'in_use') return t('pipelines.inUse');
  if (d?.pipeline?.[0] === 'default') return t('pipelines.defaultLocked');
  if (d?.isActive?.[0] === 'default') return t('pipelines.defaultActive');
  if (d?.name?.[0] === 'taken') return t('pipelines.taken');
  if (d?.name?.[0] === 'limit_reached') return t('pipelines.limit');
  return (err as Error).message;
}

export default function PipelinesPage() {
  const { message } = App.useApp();
  const perm = usePermissions();
  const [version, setVersion] = useState(0);
  const items = usePipelines(version);
  const [editing, setEditing] = useState<Pipeline | 'new' | null>(null);
  const [form] = Form.useForm<{ name: string; stages: string[]; isActive: boolean }>();
  const reload = () => setVersion((v) => v + 1);
  // 阶段按下拉选项的顺序（含已停用的）/ stages in pick-list order (inactive ones included)
  const order = pickValues('dealStage', ALL);

  const open = (p: Pipeline | 'new') => {
    form.resetFields();
    form.setFieldsValue(p === 'new' ? { name: '', stages: order, isActive: true } : { name: p.name, stages: p.stages, isActive: p.isActive });
    setEditing(p);
  };

  const save = async () => {
    const v = await form.validateFields();
    // 按下拉选项顺序提交，已关闭的阶段由服务端排在最后 / send in pick-list order; the server puts closed stages last
    const body = { ...v, stages: order.filter((s) => v.stages.includes(s)) };
    try {
      if (editing === 'new') await api('/api/pipelines', { method: 'POST', body });
      else await api(`/api/pipelines/${(editing as Pipeline).id}`, { method: 'PATCH', body });
      message.success(t('common.saved'));
      setEditing(null);
      reload();
    } catch (err) {
      if (err instanceof ClientApiError) form.setFields(toFormErrors(err.details) as never);
      message.error(errorText(err));
    }
  };

  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      message.success(t('common.saved'));
      reload();
    } catch (err) {
      message.error(errorText(err));
    }
  };

  const canManage = perm.can('customfield.manage');
  return (
    <Card
      title={t('pipelines.title')}
      extra={
        canManage && (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => open('new')} data-testid="pipeline-new">
            {t('pipelines.new')}
          </Button>
        )
      }
    >
      <Typography.Paragraph type="secondary">{t('pipelines.hint')}</Typography.Paragraph>
      {!canManage && <Alert type="info" showIcon title={t('pipelines.readOnly')} style={{ marginBottom: 12 }} />}
      <Table<Pipeline>
        rowKey="id"
        size="small"
        pagination={false}
        dataSource={items}
        scroll={{ x: 'max-content' }}
        columns={[
          {
            title: t('pipelines.name'),
            render: (_, p) => (
              <Space>
                <span>{p.name}</span>
                {p.isDefault && <Tag color="blue">{t('pipelines.default')}</Tag>}
                {!p.isActive && <Tag>{t('pipelines.inactive')}</Tag>}
              </Space>
            ),
          },
          { title: t('pipelines.stages'), render: (_, p) => <Space size={4} wrap>{p.stages.map((s) => <Tag key={s}>{tEnum('dealStage', s)}</Tag>)}</Space> },
          { title: t('pipelines.dealCount'), render: (_, p) => p._count?.deals ?? 0 },
          {
            title: t('common.actions'),
            hidden: !canManage,
            render: (_, p) => (
              <Space>
                <Button type="link" size="small" onClick={() => open(p)}>
                  {t('common.edit')}
                </Button>
                {!p.isDefault && p.isActive && (
                  <Button type="link" size="small" onClick={() => void run(() => api(`/api/pipelines/${p.id}`, { method: 'PATCH', body: { isDefault: true } }))}>
                    {t('pipelines.makeDefault')}
                  </Button>
                )}
                {!p.isDefault && (
                  <Popconfirm title={t('pipelines.confirmDelete', { name: p.name })} onConfirm={() => void run(() => api(`/api/pipelines/${p.id}`, { method: 'DELETE' }))}>
                    <Button type="link" size="small" danger>
                      {t('common.delete')}
                    </Button>
                  </Popconfirm>
                )}
              </Space>
            ),
          },
        ]}
      />
      <Modal title={editing === 'new' ? t('pipelines.new') : t('pipelines.edit')} open={editing !== null} onOk={() => void save()} onCancel={() => setEditing(null)} okText={t('common.save')} forceRender>
        <Form form={form} layout="vertical" name="pipeline">
          <Form.Item name="name" label={t('pipelines.name')} rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('pipelines.name') }) }]}>
            <Input maxLength={50} />
          </Form.Item>
          <Form.Item
            name="stages"
            label={t('pipelines.stages')}
            extra={t('pipelines.stagesHint')}
            rules={[{ validator: (_, v: string[] = []) => (v.filter((s) => !CLOSED_STAGES.includes(s)).length >= 1 ? Promise.resolve() : Promise.reject(new Error(t('pipelines.needOpen')))) }]}
          >
            <Checkbox.Group
              options={order.map((s) => ({
                value: s,
                label: tEnum('dealStage', s),
                // 结束阶段必选；未启用的自定义阶段不能加入（#84）/ closed stages are required; disabled custom stages cannot join (#84)
                disabled: CLOSED_STAGES.includes(s) || (CUSTOM_STAGES.includes(s) && !picklistOf('DEAL_STAGE')?.find((o) => o.value === s)?.isActive),
              }))}
            />
          </Form.Item>
          <Form.Item name="isActive" label={t('pipelines.active')} valuePropName="checked" extra={editing !== 'new' && editing?.isDefault ? t('pipelines.defaultActive') : undefined}>
            <Switch disabled={editing !== 'new' && !!editing?.isDefault} />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  );
}
