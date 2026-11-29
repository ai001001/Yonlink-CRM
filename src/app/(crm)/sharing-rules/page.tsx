/**
 * 共享规则页（设置 › 共享规则，需 user.manage）：列出规则（模块、来源、目标、访问级别、状态），新建、编辑、删除。
 * 来源为某用户（含其下属）或某角色负责的记录，目标为某用户或某角色。
 * Sharing rules (Setup › Sharing rules, user.manage): list (module, source, target, access, status), create, edit and
 * delete. The source is the records owned by a user (and their reports) or a role; the target is a user or a role.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, Card, Form, Input, Modal, Popconfirm, Radio, Select, Space, Switch, Table, Tag, Typography } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { usePermissions } from '@/components/AuthProvider';
import { t, tEnum, type MessageKey } from '@/i18n';
import { api, ClientApiError } from '@/lib/api';
import { toFormErrors } from '@/lib/hooks';

type Entity = 'LEAD' | 'ACCOUNT' | 'DEAL';
type Role = 'ADMIN' | 'MANAGER' | 'SALES' | 'READONLY';
interface Rule {
  id: string;
  name: string;
  entity: Entity;
  sourceUserId: string | null;
  sourceRole: Role | null;
  targetUserId: string | null;
  targetRole: Role | null;
  access: 'READ' | 'READ_WRITE';
  isActive: boolean;
  sourceUser: { id: string; name: string } | null;
  targetUser: { id: string; name: string } | null;
}
interface FormValues {
  name: string;
  entity: Entity;
  sourceKind: 'USER' | 'ROLE';
  sourceUserId?: string;
  sourceRole?: Role;
  targetKind: 'USER' | 'ROLE';
  targetUserId?: string;
  targetRole?: Role;
  access: 'READ' | 'READ_WRITE';
  isActive: boolean;
}

const ENTITIES: Entity[] = ['LEAD', 'ACCOUNT', 'DEAL'];
const SOURCE_ROLES: Role[] = ['ADMIN', 'MANAGER', 'SALES', 'READONLY'];
const TARGET_ROLES: Role[] = ['MANAGER', 'SALES', 'READONLY'];

/** 来源或目标的显示 / display of a source or target */
const party = (user: { name: string } | null, role: Role | null, withReports: boolean) =>
  user ? (withReports ? t('sharing.userAndReports', { name: user.name }) : user.name) : t('sharing.roleUsers', { role: tEnum('role', role ?? '') });

export default function SharingRulesPage() {
  const { message } = App.useApp();
  const perm = usePermissions();
  const [items, setItems] = useState<Rule[] | null>(null);
  const [users, setUsers] = useState<{ id: string; name: string }[]>([]);
  const [editing, setEditing] = useState<Rule | 'new' | null>(null);
  const [form] = Form.useForm<FormValues>();
  const sourceKind = Form.useWatch('sourceKind', form);
  const targetKind = Form.useWatch('targetKind', form);

  const load = useCallback(() => {
    api<{ items: Rule[] }>('/api/sharing-rules')
      .then((r) => setItems(r.items))
      .catch((err: unknown) => message.error((err as Error).message));
  }, [message]);
  useEffect(() => {
    if (!perm.can('user.manage')) return;
    load();
    api<{ items: { id: string; name: string }[] }>('/api/users')
      .then((r) => setUsers(r.items))
      .catch(() => setUsers([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  const open = (r: Rule | 'new') => {
    form.resetFields();
    if (r !== 'new') {
      form.setFieldsValue({
        name: r.name,
        entity: r.entity,
        sourceKind: r.sourceUserId ? 'USER' : 'ROLE',
        sourceUserId: r.sourceUserId ?? undefined,
        sourceRole: r.sourceRole ?? undefined,
        targetKind: r.targetUserId ? 'USER' : 'ROLE',
        targetUserId: r.targetUserId ?? undefined,
        targetRole: r.targetRole ?? undefined,
        access: r.access,
        isActive: r.isActive,
      });
    }
    setEditing(r);
  };

  const save = async () => {
    const v = await form.validateFields();
    const body = {
      name: v.name,
      entity: v.entity,
      sourceUserId: v.sourceKind === 'USER' ? v.sourceUserId : null,
      sourceRole: v.sourceKind === 'ROLE' ? v.sourceRole : null,
      targetUserId: v.targetKind === 'USER' ? v.targetUserId : null,
      targetRole: v.targetKind === 'ROLE' ? v.targetRole : null,
      access: v.access,
      isActive: v.isActive,
    };
    try {
      if (editing === 'new') await api('/api/sharing-rules', { method: 'POST', body });
      else await api(`/api/sharing-rules/${(editing as Rule).id}`, { method: 'PATCH', body });
      message.success(t('common.saved'));
      setEditing(null);
      load();
    } catch (err) {
      if (err instanceof ClientApiError) form.setFields(toFormErrors(err.details) as never);
      message.error((err as Error).message);
    }
  };

  const remove = async (r: Rule) => {
    try {
      await api(`/api/sharing-rules/${r.id}`, { method: 'DELETE' });
      message.success(t('common.deleted'));
      load();
    } catch (err) {
      message.error((err as Error).message);
    }
  };

  if (!perm.can('user.manage')) return <Alert type="warning" showIcon title={t('error.FORBIDDEN')} />;

  const required = (key: MessageKey) => [{ required: true, message: t('common.required', { field: t(key) }) }];
  const userOptions = users.map((u) => ({ value: u.id, label: u.name }));
  return (
    <Card
      title={t('sharing.title')}
      extra={
        <Button type="primary" icon={<PlusOutlined />} onClick={() => open('new')} data-testid="sharing-new">
          {t('sharing.new')}
        </Button>
      }
    >
      <Typography.Paragraph type="secondary">{t('sharing.hint')}</Typography.Paragraph>
      <Table<Rule>
        rowKey="id"
        size="small"
        loading={items === null}
        dataSource={items ?? []}
        pagination={false}
        scroll={{ x: 'max-content' }}
        locale={{ emptyText: t('sharing.empty') }}
        columns={[
          { title: t('sharing.name'), dataIndex: 'name' },
          { title: t('sharing.entity'), render: (_, r) => t(`customFields.entity.${r.entity}` as MessageKey) },
          { title: t('sharing.source'), render: (_, r) => party(r.sourceUser, r.sourceRole, true) },
          { title: t('sharing.target'), render: (_, r) => party(r.targetUser, r.targetRole, false) },
          { title: t('sharing.access'), render: (_, r) => <Tag color={r.access === 'READ_WRITE' ? 'orange' : 'blue'}>{t(`sharing.access.${r.access}` as MessageKey)}</Tag> },
          { title: t('sharing.status'), render: (_, r) => (r.isActive ? <Tag color="green">{t('sharing.active')}</Tag> : <Tag>{t('sharing.inactive')}</Tag>) },
          {
            title: t('common.actions'),
            render: (_, r) => (
              <Space>
                <Button type="link" size="small" onClick={() => open(r)}>
                  {t('common.edit')}
                </Button>
                <Popconfirm title={t('sharing.confirmDelete', { name: r.name })} onConfirm={() => void remove(r)}>
                  <Button type="link" size="small" danger>
                    {t('common.delete')}
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />
      <Modal title={editing === 'new' ? t('sharing.new') : t('sharing.edit')} open={editing !== null} onOk={() => void save()} onCancel={() => setEditing(null)} okText={t('common.save')} forceRender>
        <Form form={form} name="sharing" layout="vertical" initialValues={{ entity: 'ACCOUNT', sourceKind: 'USER', targetKind: 'USER', access: 'READ', isActive: true }}>
          <Form.Item name="name" label={t('sharing.name')} rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('sharing.name') }) }]}>
            <Input maxLength={100} />
          </Form.Item>
          <Form.Item name="entity" label={t('sharing.entity')}>
            <Select options={ENTITIES.map((e) => ({ value: e, label: t(`customFields.entity.${e}` as MessageKey) }))} />
          </Form.Item>
          <Form.Item name="sourceKind" label={t('sharing.source')} extra={t('sharing.sourceHint')}>
            <Radio.Group options={[{ value: 'USER', label: t('sharing.kind.userAndReports') }, { value: 'ROLE', label: t('sharing.kind.role') }]} />
          </Form.Item>
          {sourceKind === 'ROLE' ? (
            <Form.Item name="sourceRole" label={t('sharing.sourceRole')} rules={required('sharing.sourceRole')}>
              <Select options={SOURCE_ROLES.map((r) => ({ value: r, label: tEnum('role', r) }))} />
            </Form.Item>
          ) : (
            <Form.Item name="sourceUserId" label={t('sharing.sourceUser')} rules={required('sharing.sourceUser')}>
              <Select showSearch optionFilterProp="label" options={userOptions} />
            </Form.Item>
          )}
          <Form.Item name="targetKind" label={t('sharing.target')}>
            <Radio.Group options={[{ value: 'USER', label: t('sharing.kind.user') }, { value: 'ROLE', label: t('sharing.kind.role') }]} />
          </Form.Item>
          {targetKind === 'ROLE' ? (
            <Form.Item name="targetRole" label={t('sharing.targetRole')} rules={required('sharing.targetRole')}>
              <Select options={TARGET_ROLES.map((r) => ({ value: r, label: tEnum('role', r) }))} />
            </Form.Item>
          ) : (
            <Form.Item name="targetUserId" label={t('sharing.targetUser')} rules={required('sharing.targetUser')}>
              <Select showSearch optionFilterProp="label" options={userOptions} />
            </Form.Item>
          )}
          <Form.Item name="access" label={t('sharing.access')} extra={t('sharing.accessHint')}>
            <Radio.Group options={(['READ', 'READ_WRITE'] as const).map((a) => ({ value: a, label: t(`sharing.access.${a}` as MessageKey) }))} />
          </Form.Item>
          <Form.Item name="isActive" label={t('sharing.status')} valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  );
}
