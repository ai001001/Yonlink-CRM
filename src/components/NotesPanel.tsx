/**
 * 备注时间线（线索/客户/商机详情）：新增、编辑（仅作者）、删除（作者或有删除权限）。按纯文本显示。
 * 可提到同事（#89）：被提到的人收到通知；只能提到能看到这条记录的同事（服务端检查）。
 * Notes timeline for lead / account / deal details: add, edit (author only), delete (author or delete permission).
 * Content is rendered as plain text. Colleagues can be mentioned (#89) and are notified; only those who can see the
 * record (checked by the server).
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { App, Avatar, Button, Empty, Input, List, Popconfirm, Select, Space, Tag, Typography } from 'antd';
import { t } from '@/i18n';
import { api, ClientApiError, qs } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { useOwners } from '@/lib/hooks';
import { useAuth, usePermissions } from './AuthProvider';

/** 备注 / Note */
interface Note {
  id: string;
  content: string;
  author: { id: string; name: string };
  createdAt: string;
  editedAt: string | null;
  /** 提到的用户（#89）/ mentioned users (#89) */
  mentionedIds?: string[];
}

interface Props {
  /** 所属记录 / parent record */
  parent: { leadId: string } | { accountId: string } | { dealId: string };
  /** 所属记录的负责人（判断能否新增）/ owner of the parent (decides whether notes can be added) */
  ownerId: string | null;
}

const MAX = 5000;

export function NotesPanel({ parent, ownerId }: Props) {
  const { message } = App.useApp();
  const { me } = useAuth();
  const perm = usePermissions();
  const [items, setItems] = useState<Note[]>([]);
  const [draft, setDraft] = useState('');
  const [mentions, setMentions] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id: string; text: string; mentions: string[] } | null>(null);
  const users = useOwners();
  const userName = (id: string) => users.find((u) => u.id === id)?.name ?? t('notes.unknownUser');
  // 可提到的同事：启用的用户，不含自己 / mentionable colleagues: active users except oneself
  const mentionOptions = users.filter((u) => u.isActive !== false && u.id !== me?.id).map((u) => ({ value: u.id, label: u.name }));

  /** 显示错误；提到的人看不到记录时列出姓名 / show an error, naming mentioned users who cannot see the record */
  const showError = (err: unknown, sent: string[]) => {
    const details = err instanceof ClientApiError ? err.details : undefined;
    const bad = Object.keys(details ?? {}).filter((k) => k.startsWith('mentions.')).map((k) => sent[Number(k.slice(9))]).filter((id): id is string => !!id);
    if (bad.length) message.error(t('notes.mentionNoAccess', { names: bad.map(userName).join(t('common.listSep')) }));
    else message.error((err as Error).message);
  };
  const key = JSON.stringify(parent);
  const canAdd = perm.canEdit({ ownerId }, 'leadId' in parent ? 'LEAD' : 'accountId' in parent ? 'ACCOUNT' : 'DEAL');

  const load = useCallback(async () => {
    try {
      setItems((await api<{ items: Note[] }>(`/api/notes${qs(JSON.parse(key))}`)).items);
    } catch (err) {
      message.error((err as Error).message);
    }
  }, [key, message]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const add = async () => {
    const text = draft.trim();
    if (!text) return;
    setBusy(true);
    try {
      await api('/api/notes', { method: 'POST', body: { content: text, ...(mentions.length ? { mentions } : {}), ...JSON.parse(key) } });
      setDraft('');
      setMentions([]);
      message.success(t('notes.added'));
      void load();
    } catch (err) {
      showError(err, mentions);
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async () => {
    if (!editing || !editing.text.trim()) return;
    try {
      await api(`/api/notes/${editing.id}`, { method: 'PATCH', body: { content: editing.text, mentions: editing.mentions } });
      setEditing(null);
      message.success(t('common.saved'));
      void load();
    } catch (err) {
      showError(err, editing.mentions);
    }
  };

  const remove = async (id: string) => {
    try {
      await api(`/api/notes/${id}`, { method: 'DELETE' });
      message.success(t('common.deleted'));
      void load();
    } catch (err) {
      message.error((err as Error).message);
    }
  };

  return (
    <div data-testid="notes-panel">
      {canAdd && (
        <Space.Compact block style={{ marginBottom: 12, alignItems: 'flex-start' }}>
          <Input.TextArea
            aria-label={t('notes.add')}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t('notes.placeholder')}
            autoSize={{ minRows: 2, maxRows: 6 }}
            maxLength={MAX}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void add();
            }}
          />
          <Button type="primary" loading={busy} disabled={!draft.trim()} onClick={add}>
            {t('notes.add')}
          </Button>
        </Space.Compact>
      )}
      {canAdd && (
        <Select
          mode="multiple"
          aria-label={t('notes.mention')}
          data-testid="note-mentions"
          style={{ width: '100%', marginBottom: 12 }}
          placeholder={t('notes.mentionPlaceholder')}
          value={mentions}
          onChange={setMentions}
          maxCount={20}
          showSearch={{ optionFilterProp: 'label' }}
          options={mentionOptions}
        />
      )}
      <List
        dataSource={items}
        locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('notes.empty')} /> }}
        renderItem={(n) => {
          const mine = n.author.id === me?.id;
          const canDelete = mine || perm.canDelete;
          return (
            <List.Item
              data-testid="note-item"
              actions={[
                mine && editing?.id !== n.id && (
                  <Button key="edit" type="link" size="small" onClick={() => setEditing({ id: n.id, text: n.content, mentions: n.mentionedIds ?? [] })}>
                    {t('common.edit')}
                  </Button>
                ),
                canDelete && (
                  <Popconfirm key="del" title={t('notes.confirmDelete')} onConfirm={() => remove(n.id)}>
                    <Button type="link" size="small" danger>
                      {t('common.delete')}
                    </Button>
                  </Popconfirm>
                ),
              ].filter(Boolean)}
            >
              <List.Item.Meta
                avatar={<Avatar style={{ background: '#1f5fbf' }}>{n.author.name.slice(0, 1)}</Avatar>}
                title={
                  <Space size={8}>
                    <Typography.Text strong>{n.author.name}</Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {fmtDateTime(n.createdAt)}
                      {n.editedAt && ` · ${t('notes.edited')} ${fmtDateTime(n.editedAt)}`}
                    </Typography.Text>
                  </Space>
                }
                description={
                  editing?.id === n.id ? (
                    <Space orientation="vertical" style={{ width: '100%' }}>
                      <Input.TextArea
                        aria-label={t('common.edit')}
                        value={editing.text}
                        maxLength={MAX}
                        autoSize={{ minRows: 2, maxRows: 8 }}
                        onChange={(e) => setEditing({ ...editing, text: e.target.value })}
                      />
                      <Select
                        mode="multiple"
                        aria-label={t('notes.mention')}
                        style={{ width: '100%' }}
                        placeholder={t('notes.mentionPlaceholder')}
                        value={editing.mentions}
                        onChange={(v) => setEditing({ ...editing, mentions: v })}
                        maxCount={20}
                        showSearch={{ optionFilterProp: 'label' }}
                        options={mentionOptions}
                      />
                      <Space>
                        <Button size="small" type="primary" onClick={saveEdit} disabled={!editing.text.trim()}>
                          {t('common.save')}
                        </Button>
                        <Button size="small" onClick={() => setEditing(null)}>
                          {t('common.cancel')}
                        </Button>
                      </Space>
                    </Space>
                  ) : (
                    <>
                      <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', marginBottom: 0, color: 'inherit' }}>{n.content}</Typography.Paragraph>
                      {!!n.mentionedIds?.length && (
                        <div data-testid="note-mentioned" style={{ marginTop: 4 }}>
                          {n.mentionedIds.map((id) => (
                            <Tag key={id} color="blue">
                              @{userName(id)}
                            </Tag>
                          ))}
                        </div>
                      )}
                    </>
                  )
                }
              />
            </List.Item>
          );
        }}
      />
    </div>
  );
}
