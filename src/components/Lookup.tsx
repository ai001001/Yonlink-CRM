/**
 * 查找字段（#85）的输入与显示：输入为远程搜索选择器（当前值的名称经 /api/lookup 解析）；显示为指向记录的链接。
 * 看不到或已删除的记录显示“已删除或无权查看”。
 * Lookup fields (#85): the input is a remote-search select (the current value's name resolved through /api/lookup);
 * the display links to the record. Invisible or deleted records show "deleted or not visible".
 */
'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Typography } from 'antd';
import { RecordSelect } from './RecordSelect';
import { t } from '@/i18n';
import { api } from '@/lib/api';

/** 可关联的对象 / linkable entities */
export type LookupEntity = 'LEAD' | 'ACCOUNT' | 'CONTACT' | 'DEAL';

const RESOURCE = { LEAD: '/api/leads', ACCOUNT: '/api/accounts', CONTACT: '/api/contacts', DEAL: '/api/deals' } as const;
const PAGE = { LEAD: '/leads', ACCOUNT: '/accounts', CONTACT: '/contacts', DEAL: '/deals' } as const;

/**
 * 解析一个记录的名称；看不到时为 null，加载中为 undefined。
 * Resolve one record's name; null when not visible, undefined while loading.
 */
export function useLookupName(entity: LookupEntity | null | undefined, id: string | null | undefined): string | null | undefined {
  const key = entity && id ? `${entity}:${id}` : null;
  // 结果按键保存，键变化时视为加载中 / results are kept per key; a new key reads as loading
  const [state, setState] = useState<{ key: string; name: string | null } | null>(null);
  useEffect(() => {
    if (!key || !entity || !id) return;
    let live = true;
    api<{ names: Record<string, string> }>(`/api/lookup?entity=${entity}&ids=${encodeURIComponent(id)}`)
      .then((r) => live && setState({ key, name: r.names[id] ?? null }))
      .catch(() => live && setState({ key, name: null }));
    return () => {
      live = false;
    };
  }, [key, entity, id]);
  if (!key) return null;
  return state?.key === key ? state.name : undefined;
}

/** 表单中的查找输入（Form.Item 提供 value 与 onChange）/ lookup input in forms (Form.Item supplies value and onChange) */
export function LookupInput({ entity, value, onChange, disabled, label }: { entity: LookupEntity; value?: string | null; onChange?: (v: string | null) => void; disabled?: boolean; label: string }) {
  const name = useLookupName(entity, value);
  if (disabled) return <LookupName entity={entity} id={value} />;
  return (
    <span aria-label={label}>
      <RecordSelect key={name ?? ''} resource={RESOURCE[entity]} value={value ?? null} onChange={(v) => onChange?.(v)} initialLabel={name ?? undefined} placeholder={t('lookup.search')} />
    </span>
  );
}

/** 详情中的查找值（链接到记录）/ a lookup value in details (links to the record) */
export function LookupName({ entity, id }: { entity: LookupEntity; id: string | null | undefined }) {
  const name = useLookupName(entity, id);
  if (!id) return <>—</>;
  if (name === undefined) return <>…</>;
  if (name === null) return <Typography.Text type="secondary">{t('lookup.unavailable')}</Typography.Text>;
  return (
    <Link href={`${PAGE[entity]}?id=${encodeURIComponent(id)}`} data-testid="lookup-link">
      {name}
    </Link>
  );
}

/** 相关列表的一组 / one related-list group */
interface RelatedGroup {
  field: { key: string; label: string; entity: LookupEntity };
  items: { id: string; name: string }[];
  total: number;
}

/**
 * 查找字段的相关列表（#87）：哪些可见记录通过查找字段关联了这条记录（按字段分组）；没有时不显示。
 * Lookup related lists (#87): visible records linking this one through lookups, grouped by field; nothing when empty.
 * @param version 变化时重新读取 / reload when it changes
 */
export function RelatedLookups({ entity, id, version }: { entity: LookupEntity; id: string; version?: unknown }) {
  const [groups, setGroups] = useState<{ key: string; list: RelatedGroup[] } | null>(null);
  const key = `${entity}:${id}:${String(version ?? '')}`;
  useEffect(() => {
    let live = true;
    api<{ groups: RelatedGroup[] }>(`/api/lookup/related?entity=${entity}&id=${encodeURIComponent(id)}`)
      .then((r) => live && setGroups({ key, list: r.groups }))
      .catch(() => live && setGroups({ key, list: [] }));
    return () => {
      live = false;
    };
  }, [entity, id, key]);
  const list = groups?.key === key ? groups.list : [];
  if (!list.length) return null;
  return (
    <div data-testid="lookup-related" style={{ marginTop: 16 }}>
      <Typography.Title level={5}>{t('lookup.related')}</Typography.Title>
      {list.map((g) => (
        <div key={g.field.key} style={{ marginBottom: 8 }} data-testid="lookup-related-group">
          <Typography.Text type="secondary">
            {t('lookup.relatedGroup', { entity: t(`customFields.entity.${g.field.entity}`), field: g.field.label, n: g.total })}
          </Typography.Text>
          <div>
            {g.items.map((r, i) => (
              <span key={r.id}>
                {i > 0 && t('common.listSep')}
                <Link href={`${PAGE[g.field.entity]}?id=${encodeURIComponent(r.id)}`}>{r.name}</Link>
              </span>
            ))}
            {g.total > g.items.length && <Typography.Text type="secondary">{t('lookup.relatedMore', { n: g.total - g.items.length })}</Typography.Text>}
          </div>
        </div>
      ))}
    </div>
  );
}
