/**
 * 高级筛选（#96）：列表上方的“高级筛选”按钮与条件编辑对话框；条件以 JSON 字符串交给列表、导出与视图（adv 参数）。
 * 字段与可用比较来自服务端（对当前用户隐藏的字段不列出），服务端同样校验。
 * Advanced filters (#96): the list's "Advanced filter" button and condition dialog; conditions go to the list, export
 * and views as a JSON string (the adv parameter). Fields and operators come from the server (hidden ones left out),
 * which validates them as well.
 */
'use client';

import { useEffect, useState } from 'react';
import { Badge, Button, DatePicker, Input, InputNumber, Modal, Select, Space, Typography } from 'antd';
import { DeleteOutlined, FilterOutlined, PlusOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { t, tEnum, type MessageKey } from '@/i18n';
import { api } from '@/lib/api';
import { useOwners } from '@/lib/hooks';
import { pickValues } from '@/lib/picklists';

type Entity = 'LEAD' | 'ACCOUNT' | 'DEAL';
/** 一个条件 / a condition */
export interface AdvCondition {
  field: string;
  op: string;
  value?: string;
  value2?: string;
}
interface Catalog {
  standard: { field: string; kind: 'text' | 'enum' | 'number' | 'date' | 'owner'; ops: string[] }[];
  custom: { field: string; label: string; type: string; options: string[]; ops: string[] }[];
}

/** 下拉字段的选项来源 / picklist sources */
const ENUM_SOURCE: Record<string, { prefix: string; values: string[] }> = {
  status: { prefix: 'leadStatus', values: ['NEW', 'CONTACTED', 'QUALIFIED', 'UNQUALIFIED', 'CONVERTED'] },
  source: { prefix: 'leadSource', values: ['WEBSITE', 'REFERRAL', 'EXHIBITION', 'COLD_CALL', 'ADVERTISEMENT', 'SOCIAL_MEDIA', 'OTHER'] },
  industry: { prefix: 'industry', values: ['MANUFACTURING', 'IT', 'FINANCE', 'RETAIL', 'EDUCATION', 'HEALTHCARE', 'CONSTRUCTION', 'LOGISTICS', 'GOVERNMENT', 'OTHER'] },
  stage: { prefix: 'dealStage', values: ['QUALIFICATION', 'NEEDS_ANALYSIS', 'PROPOSAL', 'NEGOTIATION', 'CLOSED_WON', 'CLOSED_LOST'] },
};
/** 不需要值 / 需要两个值的比较 / operators taking no value / two values */
const NO_VALUE = ['IS_EMPTY', 'NOT_EMPTY', 'ME'];
const TWO_VALUES = ['BETWEEN'];

/** 解析 adv 字符串 / parse an adv string */
export function parseAdv(adv: string | undefined): AdvCondition[] {
  try {
    const v = adv ? (JSON.parse(adv) as unknown) : [];
    return Array.isArray(v) ? (v as AdvCondition[]) : [];
  } catch {
    return [];
  }
}

export function AdvancedFilter({ entity, value, onChange }: { entity: Entity; value: string | undefined; onChange: (adv: string | undefined) => void }) {
  const [open, setOpen] = useState(false);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [rows, setRows] = useState<AdvCondition[]>([]);
  const owners = useOwners();
  const count = parseAdv(value).length;

  useEffect(() => {
    if (!open || catalog) return;
    api<Catalog>(`/api/advanced-filters/fields?entity=${entity}`)
      .then(setCatalog)
      .catch(() => setCatalog({ standard: [], custom: [] }));
  }, [open, catalog, entity]);

  const fieldDef = (f: string) => catalog?.standard.find((x) => x.field === f) ?? catalog?.custom.find((x) => x.field === f);
  const fieldLabel = (f: string) => {
    const c = catalog?.custom.find((x) => x.field === f);
    return c ? c.label : t(`advFilter.field.${f}` as MessageKey);
  };
  const set = (i: number, patch: Partial<AdvCondition>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const complete = rows.every((r) => r.field && r.op && (NO_VALUE.includes(r.op) || (r.value && (!TWO_VALUES.includes(r.op) || r.value2))));

  /** 值输入框 / the value input */
  const valueInput = (r: AdvCondition, i: number, which: 'value' | 'value2') => {
    const def = fieldDef(r.field);
    const label = `${t('advFilter.value')} ${i + 1}${which === 'value2' ? '-2' : ''}`;
    const v = r[which];
    const kind = def && 'kind' in def ? def.kind : 'custom';
    if (kind === 'owner') return <Select aria-label={label} style={{ width: 180 }} value={v} onChange={(x: string) => set(i, { [which]: x })} options={owners.map((u) => ({ value: u.id, label: u.name }))} />;
    if (kind === 'enum' && ENUM_SOURCE[r.field]) {
      const src = ENUM_SOURCE[r.field]!;
      return <Select aria-label={label} style={{ width: 180 }} value={v} onChange={(x: string) => set(i, { [which]: x })} options={pickValues(src.prefix, src.values, 'all', v).map((x) => ({ value: x, label: tEnum(src.prefix, x) }))} />;
    }
    if (kind === 'date' && r.op !== 'LAST_DAYS')
      return <DatePicker aria-label={label} value={v ? dayjs(v) : null} onChange={(d) => set(i, { [which]: d ? d.format('YYYY-MM-DD') : undefined })} />;
    if (kind === 'number' || r.op === 'LAST_DAYS') return <InputNumber aria-label={label} style={{ width: 140 }} value={v ?? null} stringMode onChange={(x) => set(i, { [which]: x === null ? undefined : String(x) })} />;
    if (kind === 'custom' && def && 'options' in def && def.options.length)
      return <Select aria-label={label} style={{ width: 180 }} value={v} onChange={(x: string) => set(i, { [which]: x })} options={def.options.map((o) => ({ value: o, label: o }))} />;
    if (kind === 'custom' && def && 'type' in def && def.type === 'CHECKBOX')
      return <Select aria-label={label} style={{ width: 120 }} value={v} onChange={(x: string) => set(i, { [which]: x })} options={[{ value: 'true', label: t('common.yes') }, { value: 'false', label: t('common.no') }]} />;
    return <Input aria-label={label} style={{ width: 180 }} maxLength={200} value={v} onChange={(e) => set(i, { [which]: e.target.value })} />;
  };

  return (
    <>
      <Badge count={count} size="small">
        <Button
          icon={<FilterOutlined />}
          data-testid="adv-filter-open"
          onClick={() => {
            setRows(parseAdv(value));
            setOpen(true);
          }}
        >
          {t('advFilter.title')}
        </Button>
      </Badge>
      <Modal
        title={t('advFilter.title')}
        open={open}
        width={760}
        onCancel={() => setOpen(false)}
        footer={[
          <Button
            key="clear"
            onClick={() => {
              onChange(undefined);
              setOpen(false);
            }}
          >
            {t('advFilter.clear')}
          </Button>,
          <Button
            key="apply"
            type="primary"
            disabled={!complete}
            data-testid="adv-filter-apply"
            onClick={() => {
              onChange(rows.length ? JSON.stringify(rows.map((r) => (NO_VALUE.includes(r.op) ? { field: r.field, op: r.op } : TWO_VALUES.includes(r.op) ? r : { field: r.field, op: r.op, value: r.value })) ) : undefined);
              setOpen(false);
            }}
          >
            {t('advFilter.apply')}
          </Button>,
        ]}
      >
        <Typography.Paragraph type="secondary">{t('advFilter.hint')}</Typography.Paragraph>
        {rows.map((r, i) => {
          const def = fieldDef(r.field);
          return (
            <Space key={i} wrap align="start" style={{ display: 'flex', marginBottom: 8 }}>
              <Select
                aria-label={`${t('advFilter.field')} ${i + 1}`}
                style={{ width: 180 }}
                showSearch={{ optionFilterProp: 'label' }}
                value={r.field || undefined}
                onChange={(f: string) => set(i, { field: f, op: fieldDef(f)?.ops[0] ?? '', value: undefined, value2: undefined })}
                options={[...(catalog?.standard ?? []), ...(catalog?.custom ?? [])].map((f) => ({ value: f.field, label: fieldLabel(f.field) }))}
              />
              <Select
                aria-label={`${t('advFilter.op')} ${i + 1}`}
                style={{ width: 130 }}
                value={r.op || undefined}
                onChange={(op: string) => set(i, { op, value: undefined, value2: undefined })}
                options={(def?.ops ?? []).map((o) => ({ value: o, label: t(`advFilter.op.${o}` as MessageKey) }))}
              />
              {r.field && r.op && !NO_VALUE.includes(r.op) && valueInput(r, i, 'value')}
              {r.field && TWO_VALUES.includes(r.op) && valueInput(r, i, 'value2')}
              <Button icon={<DeleteOutlined />} aria-label={`${t('advFilter.remove')} ${i + 1}`} onClick={() => setRows((x) => x.filter((_, j) => j !== i))} />
            </Space>
          );
        })}
        {rows.length < 10 && (
          <Button type="dashed" icon={<PlusOutlined />} data-testid="adv-filter-add" onClick={() => setRows((x) => [...x, { field: '', op: '' }])}>
            {t('advFilter.add')}
          </Button>
        )}
      </Modal>
    </>
  );
}
