/**
 * 客户管理页：列表、搜索、新增/编辑、详情（基本资料 / 联系人 / 跟进记录）、删除。
 * Accounts page: list, search, create/edit, detail (profile / contacts / activities), delete.
 */
'use client';

import { useListColumns } from '@/components/ColumnSettings';
import { AdvancedFilter } from '@/components/AdvancedFilter';
import { LayoutScope } from '@/components/LayoutScope';
import Link from 'next/link';
import { useCallback, useState } from 'react';
import { App, Button, Card, Descriptions, Drawer, Form, Input, Modal, Popconfirm, Select, Space, Table, Tabs, Tag } from 'antd';
import { PlusOutlined, StarFilled, StarOutlined, UploadOutlined, CopyOutlined } from '@ant-design/icons';
import { AccountDeals } from '@/components/AccountDeals';
import { PhoneLink } from '@/components/PhoneLink';
import { usePermissions } from '@/components/AuthProvider';
import { BulkBar } from '@/components/BulkBar';
import { ScoreDetail, ScoreFilters, ScoreTag, ScoringRulesModal, useScoring } from '@/components/Scoring';
import { SavedViews } from '@/components/SavedViews';
import { TagEditor, TagFilter, TagList, tagsOf } from '@/components/Tags';
import { ExportButton } from '@/components/ExportButton';
import { ImportModal } from '@/components/ImportModal';
import { RecordShareButton } from '@/components/RecordShareButton';
import { RecordLockTag, useRecordLock } from '@/components/RecordLock';
import { RecordApprovalPanel } from '@/components/RecordApproval';
import { CustomButtonsBar } from '@/components/CustomButtons';
import { FollowButton } from '@/components/FollowButton';
import { FavoriteButton } from '@/components/QuickAccess';
import { NotesPanel } from '@/components/NotesPanel';
import { AccountModuleRecords } from '@/components/AccountModuleRecords';
import { AttachmentsPanel } from '@/components/AttachmentsPanel';
import { AuditTrail } from '@/components/AuditTrail';
import { ContactsPanel } from '@/components/ContactsPanel';
import { RelatedActivities } from '@/components/RelatedActivities';
import { t, tEnum } from '@/i18n';
import { pickOptions } from '@/lib/picklists';
import { api, ClientApiError } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { toFormErrors, useOpenFromUrl, useOwners, usePagedList, useSearch, useSelection } from '@/lib/hooks';
import type { Account } from '@/lib/types';
import { CustomFieldItems, CustomFieldValues, useCustomFields } from '@/components/CustomFields';
import { FieldGuard, visibleIn } from '@/components/FieldGuard';
import { TerritoryFilter, TerritoryFormItem, TerritoryLabel, territoryFormValue, territorySubmitValue, useTerritoryOptions } from '@/components/Territories';
import { cloneValues } from '@/lib/clone';
import { LookupInput, LookupName, RelatedLookups } from '@/components/Lookup';
import { AccountHierarchy } from '@/components/AccountHierarchy';

const INDUSTRIES = ['MANUFACTURING', 'IT', 'FINANCE', 'RETAIL', 'EDUCATION', 'HEALTHCARE', 'CONSTRUCTION', 'LOGISTICS', 'GOVERNMENT', 'OTHER'];

/** 字段权限：字段是否显示 / field permissions: whether a field is shown */
const show = visibleIn('ACCOUNT');

export default function AccountsPage() {
  const { message } = App.useApp();
  const owners = useOwners();
  const perm = usePermissions();
  const search = useSearch();
  const q = search.q;
  const [tagId, setTagId] = useState<string>();
  const [industry, setIndustry] = useState<string>();
  const [territoryId, setTerritoryId] = useState<string>();
  const territoryItems = useTerritoryOptions();
  const canTerritory = perm.can('territory.manage');
  const [grade, setGrade] = useState<string>();
  const [sort, setSort] = useState<string>();
  // 高级筛选（#96，JSON 字符串）/ advanced filters (#96, a JSON string)
  const [adv, setAdv] = useState<string | undefined>();
  const { data, loading, reload, pagination } = usePagedList<Account>('/api/accounts', { q, industry, tagId, grade, sort, territoryId, adv });
  // 列表列设置（#97）/ list column settings (#97)
  const listColumns = useListColumns('accounts');
  const scoring = useScoring('account');
  const [scoringOpen, setScoringOpen] = useState(false);
  /** 套用视图（null 恢复列表默认筛选）/ apply a saved view (null resets the list filters) */
  const applyView = (f: Record<string, string> | null) => {
    setAdv(f?.adv);
    search.set(f?.q ?? '');
    setIndustry(f?.industry);
    setTagId(f?.tagId);
    setTerritoryId(f?.territoryId);
  };
  const sel = useSelection(data.items, perm.can('record.update.own') || perm.canDelete);

  const [form] = Form.useForm();
  const customDefs = useCustomFields('ACCOUNT');
  const [editing, setEditing] = useState<Account | 'new' | null>(null);
  // 复制来源（#86）/ clone source (#86)
  const [cloneFrom, setCloneFrom] = useState<Account | null>(null);
  const [saving, setSaving] = useState(false);
  const [detail, setDetail] = useState<Account | null>(null);
  // 记录锁定（#90）：锁定且不能豁免时隐藏编辑入口 / record locking (#90): hide edit actions when locked and not exempt
  const lock = useRecordLock(detail ? 'ACCOUNT' : null, detail?.id, (detail as { updatedAt?: string } | null)?.updatedAt ?? 0);
  const detailEditable = !!detail && perm.canEdit(detail, 'ACCOUNT') && lock?.canEdit !== false;
  const [importing, setImporting] = useState(false);

  const openDetail = useCallback(
    async (id: string) => {
      try {
        setDetail(await api<Account>(`/api/accounts/${id}`));
      } catch (err) {
        message.error((err as Error).message);
      }
    },
    [message],
  );

  useOpenFromUrl(openDetail);

  const openForm = (account: Account | 'new') => {
    form.resetFields();
    setCloneFrom(null);
    if (account !== 'new') form.setFieldsValue(account);
    form.setFieldsValue({ territoryId: territoryFormValue(account === 'new' ? null : account) });
    setEditing(account);
  };
  /** 复制：预填新建表单，区域按规则自动分配（#86）/ clone: prefill the create form; the territory follows the rules (#86) */
  const openClone = (account: Account) => {
    form.resetFields();
    form.setFieldsValue({ ...cloneValues('ACCOUNT', account as unknown as Record<string, unknown>, perm.canAssign), territoryId: territoryFormValue(null) });
    setCloneFrom(account);
    setEditing('new');
  };

  const save = async () => {
    const v = await form.validateFields();
    const values = 'territoryId' in v ? { ...v, territoryId: territorySubmitValue(v.territoryId) } : v;
    setSaving(true);
    try {
      const saved =
        editing === 'new'
          ? await api<Account>('/api/accounts', { method: 'POST', body: { ...values, ...(cloneFrom ? { clonedFrom: cloneFrom.id } : {}) } })
          : await api<Account>(`/api/accounts/${(editing as Account).id}`, { method: 'PATCH', body: values });
      message.success(t('common.saved'));
      setEditing(null);
      if (detail?.id === saved.id) setDetail(saved);
      void reload();
    } catch (err) {
      if (err instanceof ClientApiError) form.setFields(toFormErrors(err.details));
      message.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async (account: Account) => {
    try {
      await api(`/api/accounts/${account.id}`, { method: 'DELETE' });
      message.success(t('recycle.moved', { days: 30 }));
      if (detail?.id === account.id) setDetail(null);
      void reload();
    } catch (err) {
      message.error(err instanceof ClientApiError && err.code === 'CONFLICT' ? t(err.details?.tickets ? 'accounts.hasTickets' : 'accounts.hasDeals') : (err as Error).message);
    }
  };

  const primary = (a: Account) => a.contacts?.find((c) => c.isPrimary);

  return (
    <Card
      title={t('accounts.title')}
      extra={
        <Space>
          {perm.canCreate && (
            <Button icon={<UploadOutlined />} onClick={() => setImporting(true)}>
              {t('import.button')}
            </Button>
          )}
          <Button icon={<StarOutlined />} onClick={() => setScoringOpen(true)}>
            {t('scoring.title')}
          </Button>
          <ExportButton excel resource="accounts" filters={{ q, industry, grade, territoryId, adv }} />
          {perm.canCreate && (
            <Button type="primary" icon={<PlusOutlined />} onClick={() => openForm('new')}>
              {t('accounts.new')}
            </Button>
          )}
        </Space>
      }
    >
      <Space wrap style={{ marginBottom: 16 }}>
        <SavedViews entity="accounts" filters={{ q, industry, tagId, adv }} onApply={applyView} />
        <Input.Search allowClear placeholder={t('accounts.searchPlaceholder')} style={{ width: 320 }} {...search.inputProps} />
        <AdvancedFilter entity="ACCOUNT" value={adv} onChange={setAdv} />
        {listColumns.button}
        <TagFilter value={tagId} onChange={setTagId} onManaged={() => void reload()} />
        <Select allowClear aria-label={t('accounts.industry')} placeholder={t('accounts.industry')} style={{ width: 140 }} options={pickOptions('industry', INDUSTRIES)} value={industry} onChange={setIndustry} />
        <TerritoryFilter items={territoryItems} value={territoryId} onChange={setTerritoryId} />
        <ScoreFilters grade={grade} onGrade={setGrade} sort={sort} onSort={setSort} />
      </Space>
      <BulkBar
        path="/api/accounts"
        massEntity="ACCOUNT"
        taggable
        selected={sel.selected}
        names={Object.fromEntries(data.items.map((r) => [r.id, r.name]))}
        onDone={() => {
          sel.clear();
          void reload();
        }}
        onClear={sel.clear}
      />
      <Table<Account>
        rowKey="id"
        rowSelection={sel.rowSelection}
        loading={loading}
        dataSource={data.items}
        pagination={{ ...pagination, showTotal: (total) => t('common.total', { total }) }}
        columns={listColumns.apply<Account>([
          {
            key: 'accounts.name', title: t('accounts.name'),
            dataIndex: 'name',
            render: (v: string, r) => (
              <Button type="link" size="small" style={{ padding: 0 }} onClick={() => openDetail(r.id)}>
                {v}
              </Button>
            ),
          },
          { key: 'accounts.industry', title: t('accounts.industry'), dataIndex: 'industry', render: (v: string | null) => tEnum('industry', v) },
          { key: 'accounts.phone', title: t('accounts.phone'), render: (_, r) => <PhoneLink value={r.phone} />, hidden: !show('phone') },
          { key: 'territories.territory', title: t('territories.territory'), render: (_, r) => r.territory?.name ?? '—' },
          { key: 'accounts.contactCount', title: t('accounts.contactCount'), render: (_, r) => r._count.contacts },
          { key: 'accounts.dealCount', title: t('accounts.dealCount'), render: (_, r) => r._count.deals },
          { key: 'scoring.score', title: t('scoring.score'), dataIndex: 'score', render: (v: number) => <ScoreTag score={v} config={scoring.config} /> },
          { key: 'tags.title', title: t('tags.title'), render: (_, r) => <TagList tags={tagsOf(r)} /> },
          { key: 'common.owner', title: t('common.owner'), render: (_, r) => r.owner?.name ?? t('common.unassigned') },
          { key: 'common.createdAt', title: t('common.createdAt'), dataIndex: 'createdAt', render: fmtDateTime },
          {
            key: 'common.actions', title: t('common.actions'),
            render: (_, r) => (
              <Space>
                {perm.canEdit(r, 'ACCOUNT') && (
                  <Button type="link" size="small" onClick={() => openForm(r)}>
                    {t('common.edit')}
                  </Button>
                )}
                {perm.canDelete && (
                  <Popconfirm title={t('recycle.confirmDelete')} onConfirm={() => remove(r)}>
                    <Button type="link" size="small" danger>
                      {t('common.delete')}
                    </Button>
                  </Popconfirm>
                )}
              </Space>
            ),
          },
        ])}
      />

      <Modal
        title={editing === 'new' ? (cloneFrom ? t('clone.titleAccount') : t('accounts.new')) : t('accounts.edit')}
        open={editing !== null}
        onOk={save}
        confirmLoading={saving}
        onCancel={() => setEditing(null)}
        okText={t('common.save')}
        width={640}
        forceRender
        zIndex={1100}
      >
        <Form form={form} name="account" layout="vertical">
          <LayoutScope entity="ACCOUNT">
            <div className="form-row">
              <Form.Item
                name="name"
                label={t('accounts.name')}
                rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('accounts.name') }) }]}
              >
                <Input maxLength={200} />
              </Form.Item>
              <FieldGuard entity="ACCOUNT" field="industry">
                <Form.Item name="industry" label={t('accounts.industry')}>
                  <Select allowClear options={pickOptions('industry', INDUSTRIES, 'active', editing && editing !== 'new' ? editing.industry : null)} />
                </Form.Item>
              </FieldGuard>
            </div>
            <div className="form-row">
              <FieldGuard entity="ACCOUNT" field="phone">
                <Form.Item name="phone" label={t('accounts.phone')}>
                  <Input maxLength={50} />
                </Form.Item>
              </FieldGuard>
              <FieldGuard entity="ACCOUNT" field="website">
                <Form.Item name="website" label={t('accounts.website')}>
                  <Input maxLength={254} />
                </Form.Item>
              </FieldGuard>
              <Form.Item name="ownerId" label={t('common.owner')} extra={perm.canAssign ? undefined : t('common.ownerLocked')}>
                <Select allowClear={perm.canAssign} disabled={!perm.canAssign} options={owners.map((u) => ({ value: u.id, label: u.name }))} />
              </Form.Item>
            </div>
            <FieldGuard entity="ACCOUNT" field="address">
              <Form.Item name="address" label={t('accounts.address')}>
                <Input maxLength={500} />
              </Form.Item>
            </FieldGuard>
            {/* 上级客户（#99）/ parent account (#99) */}
            <Form.Item name="parentId" label={t('accountHierarchy.parent')}>
              <LookupInput entity="ACCOUNT" label={t('accountHierarchy.parent')} />
            </Form.Item>
            {canTerritory && <TerritoryFormItem items={territoryItems} />}
            <CustomFieldItems defs={customDefs} />
            <FieldGuard entity="ACCOUNT" field="description">
              <Form.Item name="description" label={t('common.description')}>
                <Input.TextArea rows={3} maxLength={5000} />
              </Form.Item>
            </FieldGuard>
          </LayoutScope>
        </Form>
      </Modal>

      <Drawer
        title={
          // 整页入口放在标题中，避免遮挡关闭按钮 / the full-page link sits in the title so nothing covers the close button
          <Space size={12}>
            {detail ? `${t('accounts.detail')} · ${detail.name}` : t('accounts.detail')}
            {detail && (
              <Link href={`/accounts/view?id=${detail.id}`} data-testid="open-full-page" style={{ fontSize: 14, fontWeight: 400 }}>
                {t('record.fullPage')}
              </Link>
            )}
          </Space>
        }
        size={760}
        open={detail !== null}
        onClose={() => setDetail(null)}
        extra={
          detail && (
            <Space>
              {/* 复制（#86）/ clone (#86) */}
              {perm.canCreate && (
                <Button icon={<CopyOutlined />} onClick={() => openClone(detail)} data-testid="record-clone">
                  {t('clone.action')}
                </Button>
              )}
              {detailEditable && <Button onClick={() => openForm(detail)}>{t('common.edit')}</Button>}
            </Space>
          )
        }
      >
        {/* 单条共享（#82）：放在内容顶部，标题栏放不下时会挡住关闭按钮 / manual sharing (#82): at the top of the body; in the header it would cover the close button */}
        {detail && (
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12 }}>
            <RecordLockTag status={lock} />
            <RecordShareButton entity="ACCOUNT" recordId={detail.id} />
            <FollowButton entity="ACCOUNT" recordId={detail.id} />
            {/* 自定义按钮（#103）/ custom buttons (#103) */}
            <CustomButtonsBar entity="ACCOUNT" recordId={detail.id} version={detail.updatedAt} />
            <FavoriteButton entity="ACCOUNT" recordId={detail.id} />
          </div>
        )}
        {/* 记录审批（#91）/ record approval (#91) */}
        {detail && <RecordApprovalPanel entity="ACCOUNT" recordId={detail.id} />}
        {detail && (
          <Tabs
            items={[
              {
                key: 'profile',
                label: t('accounts.tabProfile'),
                children: (
                  <>
                    <Descriptions column={2} bordered size="small">
                      <Descriptions.Item label={t('accounts.name')}>{detail.name}</Descriptions.Item>
                      <Descriptions.Item label={t('accounts.industry')}>{tEnum('industry', detail.industry)}</Descriptions.Item>
                      {show('phone') && (
                        <Descriptions.Item label={t('accounts.phone')}>
                          <PhoneLink value={detail.phone} />
                        </Descriptions.Item>
                      )}
                      {show('website') && <Descriptions.Item label={t('accounts.website')}>{detail.website}</Descriptions.Item>}
                      {show('address') && (
                        <Descriptions.Item label={t('accounts.address')} span={2}>
                          {detail.address}
                        </Descriptions.Item>
                      )}
                      <Descriptions.Item label={t('contacts.isPrimary')}>
                        {primary(detail) && (
                          <Tag icon={<StarFilled />} color="gold">
                            {primary(detail)?.name}
                          </Tag>
                        )}
                      </Descriptions.Item>
                      <Descriptions.Item label={t('common.owner')}>{detail.owner?.name ?? t('common.unassigned')}</Descriptions.Item>
                      <Descriptions.Item label={t('territories.territory')}>
                        <TerritoryLabel territory={detail.territory} manual={detail.territoryManual} />
                      </Descriptions.Item>
                      <Descriptions.Item label={t('accountHierarchy.parent')}>
                        <LookupName entity="ACCOUNT" id={detail.parentId} />
                      </Descriptions.Item>
                      <Descriptions.Item label={t('accounts.dealCount')}>{detail._count.deals}</Descriptions.Item>
                      <Descriptions.Item label={t('scoring.score')} span={2}>
                        <Space orientation="vertical" size={4}>
                          <ScoreTag score={detail.score} config={scoring.config} />
                          <ScoreDetail entity="account" id={detail.id} version={`${detail.updatedAt}:${detail.score}`} />
                        </Space>
                      </Descriptions.Item>
                      <Descriptions.Item label={t('priceBooks.accountBook')} span={2}>
                        {detail.priceBook ? (
                          <Link href={`/price-books?id=${detail.priceBook.id}`} data-testid="account-price-book">
                            {detail.priceBook.name}
                          </Link>
                        ) : (
                          t('priceBooks.none')
                        )}
                      </Descriptions.Item>
                      <Descriptions.Item label={t('common.createdAt')}>{fmtDateTime(detail.createdAt)}</Descriptions.Item>
                      <Descriptions.Item label={t('tags.title')} span={2}>
                        <TagEditor key={`tags-${detail.id}`} path="/api/accounts" record={detail} onChanged={() => void reload()} />
                      </Descriptions.Item>
                      {show('description') && (
                        <Descriptions.Item label={t('common.description')} span={2}>
                          {detail.description}
                        </Descriptions.Item>
                      )}
                    </Descriptions>
                    <CustomFieldValues defs={customDefs} values={detail.custom} record={detail} />
                    {/* 查找字段的相关列表（#87）/ lookup related lists (#87) */}
                    <RelatedLookups entity="ACCOUNT" id={detail.id} />
                  </>
                ),
              },
              {
                key: 'notes',
                label: t('notes.title'),
                children: <NotesPanel key={`notes-${detail.id}`} parent={{ accountId: detail.id }} ownerId={detail.ownerId} />,
              },
              {
                key: 'attachments',
                label: t('attachments.title'),
                children: <AttachmentsPanel key={`files-${detail.id}`} parent={{ accountId: detail.id }} ownerId={detail.ownerId} />,
              },
              {
                key: 'contacts',
                label: `${t('accounts.tabContacts')} (${detail.contacts?.length ?? 0})`,
                children: (
                  <ContactsPanel
                    editable={detailEditable}
                    accountId={detail.id}
                    contacts={detail.contacts ?? []}
                    onChanged={() => {
                      void openDetail(detail.id);
                      void reload();
                    }}
                  />
                ),
              },
              { key: 'hierarchy', label: t('accountHierarchy.tab'), children: <AccountHierarchy accountId={detail.id} version={detail.updatedAt} /> },
              { key: 'deals', label: `${t('accounts.tabDeals')} (${detail._count.deals})`, children: <AccountDeals accountId={detail.id} /> },
              { key: 'activities', label: t('accounts.tabActivities'), children: <RelatedActivities relation={{ accountId: detail.id }} /> },
              { key: 'modules', label: t('nav.group.modules'), children: <AccountModuleRecords accountId={detail.id} /> },
              { key: 'audit', label: t('audit.trail'), children: <AuditTrail entityType="account" entityId={detail.id} version={detail.updatedAt} /> },
            ]}
          />
        )}
      </Drawer>
      <ScoringRulesModal entity="account" open={scoringOpen} onClose={() => setScoringOpen(false)} config={scoring.config} canManage={perm.can('scoring.manage')} onSaved={() => { scoring.reload(); void reload(); }} />
      <ImportModal resource="accounts" open={importing} onClose={() => setImporting(false)} onImported={() => { setImporting(false); void reload(); }} />
    </Card>
  );
}
