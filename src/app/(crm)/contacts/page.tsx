/**
 * 联系人页：全部可见联系人（跨客户），按姓名、职位、电话、邮箱、客户搜索，按客户、负责人、是否主要联系人筛选；
 * 查看详情、新建（选择所属客户）、编辑、删除、导出。负责人与编辑权限跟随所属客户。
 * Contacts page: all visible contacts across accounts with search, account / owner / primary filters, details,
 * create (under a chosen account), edit, delete and export. Owner and edit rights follow the account.
 */
'use client';

import { FavoriteButton } from '@/components/QuickAccess';
import { LayoutScope } from '@/components/LayoutScope';
import { useCallback, useState } from 'react';
import Link from 'next/link';
import { App, Button, Card, Checkbox, Descriptions, Drawer, Form, Input, Modal, Popconfirm, Select, Space, Table, Tag, Typography } from 'antd';
import { PlusOutlined, StarFilled, StarOutlined, UploadOutlined, CopyOutlined } from '@ant-design/icons';
import { usePermissions } from '@/components/AuthProvider';
import { EmailLink, PhoneLink } from '@/components/PhoneLink';
import { ExportButton } from '@/components/ExportButton';
import { ImportModal } from '@/components/ImportModal';
import { ScoreDetail, ScoreFilters, ScoreTag, ScoringRulesModal, useScoring } from '@/components/Scoring';
import { RecordSelect } from '@/components/RecordSelect';
import { t } from '@/i18n';
import { api, ClientApiError } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { toFormErrors, useOpenFromUrl, useOwners, usePagedList, useSearch } from '@/lib/hooks';
import type { ContactRow } from '@/lib/types';
import { CustomFieldItems, CustomFieldValues, useCustomFields } from '@/components/CustomFields';
import { FieldGuard, visibleIn } from '@/components/FieldGuard';
import { ContactPortal } from '@/components/ContactPortal';
import { PrivacyControls } from '@/components/PrivacyControls';
import { cloneValues } from '@/lib/clone';
import { RelatedLookups } from '@/components/Lookup';

type Primary = 'true' | 'false';

/** 字段权限：字段是否显示 / field permissions: whether a field is shown */
const show = visibleIn('CONTACT');

export default function ContactsPage() {
  const { message } = App.useApp();
  const perm = usePermissions();
  const owners = useOwners();
  const search = useSearch();
  const [accountId, setAccountId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [ownerId, setOwnerId] = useState<string>();
  const [primary, setPrimary] = useState<Primary>();
  const [grade, setGrade] = useState<string>();
  const [sort, setSort] = useState<string>();
  const filters = { q: search.q || undefined, accountId: accountId ?? undefined, ownerId, isPrimary: primary, grade };
  const { data, loading, reload, pagination } = usePagedList<ContactRow>('/api/contacts', { ...filters, sort });
  const scoring = useScoring('contact');
  const [scoringOpen, setScoringOpen] = useState(false);
  const [detail, setDetail] = useState<ContactRow | null>(null);
  const [editing, setEditing] = useState<ContactRow | 'new' | null>(null);
  // 复制来源（#86）/ clone source (#86)
  const [cloneFrom, setCloneFrom] = useState<ContactRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();
  const customDefs = useCustomFields('CONTACT');

  const openDetail = useCallback(
    (id: string) => {
      api<ContactRow>(`/api/contacts/${id}`)
        .then(setDetail)
        .catch((err: Error) => message.error(err.message));
    },
    [message],
  );
  useOpenFromUrl(openDetail);

  /** 编辑权限跟随所属客户 / edit rights follow the account */
  const canEdit = (c: ContactRow) => perm.canEdit(c.account, 'ACCOUNT');

  const openForm = (c: ContactRow | 'new') => {
    form.resetFields();
    setCloneFrom(null);
    if (c === 'new') form.setFieldsValue({ accountId: accountId ?? undefined, isPrimary: false });
    else form.setFieldsValue({ name: c.name, title: c.title, phone: c.phone, email: c.email, isPrimary: c.isPrimary, emailOptOut: !!c.emailOptOut, custom: c.custom ?? {} });
    setEditing(c);
  };

  /** 复制：同一客户下预填新建表单，不是主要联系人（#86）/ clone: prefill the create form on the same account, not primary (#86) */
  const openClone = (c: ContactRow) => {
    form.resetFields();
    form.setFieldsValue({ ...cloneValues('CONTACT', c as unknown as Record<string, unknown>, false), accountId: c.accountId, isPrimary: false });
    setCloneFrom(c);
    setEditing('new');
  };

  const save = async () => {
    const { accountId: target, ...values } = await form.validateFields();
    setSaving(true);
    try {
      const saved =
        editing === 'new'
          ? await api<{ id: string }>(`/api/accounts/${target}/contacts`, { method: 'POST', body: { ...values, ...(cloneFrom ? { clonedFrom: cloneFrom.id } : {}) } })
          : await api<{ id: string }>(`/api/contacts/${(editing as ContactRow).id}`, { method: 'PATCH', body: values });
      message.success(t('common.saved'));
      setEditing(null);
      void reload();
      if (detail?.id === saved.id) openDetail(saved.id);
    } catch (err) {
      if (err instanceof ClientApiError) form.setFields(toFormErrors(err.details));
      message.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async (c: ContactRow) => {
    try {
      await api(`/api/contacts/${c.id}`, { method: 'DELETE' });
      message.success(t('common.deleted'));
      if (detail?.id === c.id) setDetail(null);
      void reload();
    } catch (err) {
      message.error((err as Error).message);
    }
  };

  return (
    <Card
      title={t('contacts.pageTitle')}
      extra={
        <Space>
          <Button icon={<StarOutlined />} onClick={() => setScoringOpen(true)}>
            {t('scoring.title')}
          </Button>
          {perm.canCreate && (
            <Button icon={<UploadOutlined />} onClick={() => setImporting(true)}>
              {t('import.button')}
            </Button>
          )}
          <ExportButton excel resource="contacts" filters={filters} />
          {perm.canCreate && (
            <Button type="primary" icon={<PlusOutlined />} onClick={() => openForm('new')}>
              {t('contacts.new')}
            </Button>
          )}
        </Space>
      }
    >
      <Typography.Paragraph type="secondary">{t('contacts.listHint')}</Typography.Paragraph>
      <Space wrap style={{ marginBottom: 16 }}>
        <Input.Search allowClear placeholder={t('contacts.searchPlaceholder')} style={{ width: 320 }} {...search.inputProps} />
        <div style={{ width: 220 }}>
          <RecordSelect resource="/api/accounts" value={accountId} onChange={setAccountId} placeholder={t('contacts.account')} id="contacts-account-filter" />
        </div>
        {perm.can('record.read.all') && (
          <Select
            allowClear
            aria-label={t('common.owner')}
            placeholder={t('common.owner')}
            style={{ width: 140 }}
            value={ownerId}
            onChange={setOwnerId}
            options={owners.map((u) => ({ value: u.id, label: u.name }))}
          />
        )}
        <Select<Primary>
          allowClear
          aria-label={t('contacts.primaryFilter')}
          placeholder={t('contacts.primaryFilter')}
          style={{ width: 150 }}
          value={primary}
          onChange={setPrimary}
          options={[
            { value: 'true', label: t('contacts.primaryOnly') },
            { value: 'false', label: t('contacts.nonPrimary') },
          ]}
        />
        <ScoreFilters grade={grade} onGrade={setGrade} sort={sort} onSort={setSort} />
      </Space>
      <Table<ContactRow>
        rowKey="id"
        loading={loading}
        dataSource={data.items}
        pagination={{ ...pagination, showTotal: (total) => t('common.total', { total }) }}
        scroll={{ x: 'max-content' }}
        columns={[
          {
            title: t('contacts.name'),
            dataIndex: 'name',
            render: (v: string, r) => (
              <Space size={4}>
                <Button type="link" size="small" style={{ padding: 0 }} onClick={() => openDetail(r.id)}>
                  {v}
                </Button>
                {r.isPrimary && <StarFilled style={{ color: '#faad14' }} aria-label={t('contacts.isPrimary')} />}
              </Space>
            ),
          },
          { title: t('contacts.title'), dataIndex: 'title', hidden: !show('title') },
          { title: t('contacts.phone'), render: (_, r) => <PhoneLink value={r.phone} />, hidden: !show('phone') },
          { title: t('contacts.email'), render: (_, r) => <EmailLink value={r.email} />, hidden: !show('email') },
          { title: t('contacts.account'), render: (_, r) => <Link href={`/accounts?id=${r.account.id}`}>{r.account.name}</Link> },
          { title: t('common.owner'), render: (_, r) => r.account.owner?.name ?? t('common.unassigned') },
          { title: t('scoring.score'), dataIndex: 'score', render: (v: number) => <ScoreTag score={v} config={scoring.config} /> },
          { title: t('common.createdAt'), dataIndex: 'createdAt', render: fmtDateTime },
          {
            title: t('common.actions'),
            render: (_, r) =>
              canEdit(r) && (
                <Space>
                  <Button type="link" size="small" onClick={() => openForm(r)}>
                    {t('common.edit')}
                  </Button>
                  <Popconfirm title={t('common.confirmDelete')} onConfirm={() => remove(r)}>
                    <Button type="link" size="small" danger>
                      {t('common.delete')}
                    </Button>
                  </Popconfirm>
                </Space>
              ),
          },
        ]}
      />

      <Drawer
        title={
          // 整页入口放在标题中，避免遮挡关闭按钮 / the full-page link sits in the title so nothing covers the close button
          <Space size={12}>
            {detail ? `${t('contacts.detail')} · ${detail.name}` : t('contacts.detail')}
            {detail && (
              <Link href={`/contacts/view?id=${detail.id}`} data-testid="open-full-page" style={{ fontSize: 14, fontWeight: 400 }}>
                {t('record.fullPage')}
              </Link>
            )}
          </Space>
        }
        size={560} open={detail !== null} onClose={() => setDetail(null)}>
        {detail && (
          <div data-testid="contact-detail">
            {/* 收藏与最近访问（#95）/ favorites and recent views (#95) */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
              <FavoriteButton entity="CONTACT" recordId={detail.id} />
            </div>
            {/* 隐私标记与匿名化（#83）/ privacy markers and anonymisation (#83) */}
            <div style={{ marginBottom: 12 }}>
              <PrivacyControls
                entity="CONTACT"
                record={detail}
                onDone={() => {
                  void api<ContactRow>(`/api/contacts/${detail.id}`).then(setDetail);
                  void reload();
                }}
              />
            </div>
            {(canEdit(detail) || perm.canCreate) && (
              <Space style={{ marginBottom: 16 }}>
                {canEdit(detail) && <Button onClick={() => openForm(detail)}>{t('common.edit')}</Button>}
                {/* 复制（同一客户下，不是主要联系人，#86）/ clone (same account, not primary, #86) */}
                {perm.canCreate && (
                  <Button icon={<CopyOutlined />} onClick={() => openClone(detail)} data-testid="record-clone">
                    {t('clone.action')}
                  </Button>
                )}
              </Space>
            )}
            <Descriptions column={1} bordered size="small">
              <Descriptions.Item label={t('contacts.name')}>
                <Space size={4}>
                  {detail.name}
                  {detail.isPrimary && <Tag color="gold">{t('contacts.isPrimary')}</Tag>}
                </Space>
              </Descriptions.Item>
              {show('title') && <Descriptions.Item label={t('contacts.title')}>{detail.title}</Descriptions.Item>}
              {show('phone') && (
                <Descriptions.Item label={t('contacts.phone')}>
                  <PhoneLink value={detail.phone} />
                </Descriptions.Item>
              )}
              {show('email') && (
                <Descriptions.Item label={t('contacts.email')}>
                  <EmailLink value={detail.email} />
                </Descriptions.Item>
              )}
              <Descriptions.Item label={t('contacts.account')}>
                <Link href={`/accounts?id=${detail.account.id}`}>{detail.account.name}</Link>
              </Descriptions.Item>
              <Descriptions.Item label={t('common.owner')}>{detail.account.owner?.name ?? t('common.unassigned')}</Descriptions.Item>
              <Descriptions.Item label={t('common.createdAt')}>{fmtDateTime(detail.createdAt)}</Descriptions.Item>
              <Descriptions.Item label={t('scoring.score')}>
                <Space orientation="vertical" size={4}>
                  <ScoreTag score={detail.score} config={scoring.config} />
                  <ScoreDetail entity="contact" id={detail.id} version={`${detail.updatedAt ?? ''}:${detail.score}`} />
                </Space>
              </Descriptions.Item>
            </Descriptions>
            <CustomFieldValues defs={customDefs} values={detail.custom} record={detail} />
            {/* 查找字段的相关列表（#87）/ lookup related lists (#87) */}
            <RelatedLookups entity="CONTACT" id={detail.id} />
            {perm.can('portal.manage') && <ContactPortal contactId={detail.id} />}
          </div>
        )}
      </Drawer>
      <ImportModal
        resource="contacts"
        open={importing}
        onClose={() => setImporting(false)}
        onImported={() => {
          setImporting(false);
          void reload();
        }}
      />
      <ScoringRulesModal entity="contact" open={scoringOpen} onClose={() => setScoringOpen(false)} config={scoring.config} canManage={perm.can('scoring.manage')} onSaved={() => { scoring.reload(); void reload(); }} />

      <Modal
        title={editing === 'new' ? (cloneFrom ? t('clone.titleContact') : t('contacts.new')) : t('contacts.edit')}
        open={editing !== null}
        onOk={save}
        confirmLoading={saving}
        onCancel={() => setEditing(null)}
        okText={t('common.save')}
        forceRender
        zIndex={1100}
      >
        <Form form={form} name="contact" layout="vertical">
          <LayoutScope entity="CONTACT">
            {editing === 'new' ? (
              <Form.Item name="accountId" label={t('contacts.account')} rules={[{ required: true, message: t('common.required', { field: t('contacts.account') }) }]}>
                <RecordSelect resource="/api/accounts" placeholder={t('contacts.account')} initialLabel={cloneFrom?.account.name} />
              </Form.Item>
            ) : (
              // 所属客户创建后不可更改 / the account cannot change after creation
              <Form.Item label={t('contacts.account')}>
                <Input disabled value={editing?.account.name ?? ''} />
              </Form.Item>
            )}
            <Form.Item name="name" label={t('contacts.name')} rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('contacts.name') }) }]}>
              <Input maxLength={100} />
            </Form.Item>
            <FieldGuard entity="CONTACT" field="title">
              <Form.Item name="title" label={t('contacts.title')}>
                <Input maxLength={100} />
              </Form.Item>
            </FieldGuard>
            <FieldGuard entity="CONTACT" field="phone">
              <Form.Item name="phone" label={t('contacts.phone')}>
                <Input maxLength={50} />
              </Form.Item>
            </FieldGuard>
            <FieldGuard entity="CONTACT" field="email">
              <Form.Item name="email" label={t('contacts.email')} rules={[{ type: 'email', message: t('error.VALIDATION_ERROR') }]}>
                <Input maxLength={254} />
              </Form.Item>
            </FieldGuard>
            <CustomFieldItems defs={customDefs} />
            <Form.Item name="isPrimary" valuePropName="checked">
              <Checkbox>{t('contacts.isPrimary')}</Checkbox>
            </Form.Item>
            {/* 退订邮件（#83）/ email opt-out (#83) */}
            <Form.Item name="emailOptOut" valuePropName="checked">
              <Checkbox>{t('privacy.emailOptOut')}</Checkbox>
            </Form.Item>
          </LayoutScope>
        </Form>
      </Modal>
    </Card>
  );
}
