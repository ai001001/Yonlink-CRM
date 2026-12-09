/**
 * 自定义字段界面：读取定义、表单中的输入项（按类型）、详情中的显示。表单字段名为 ['custom', 字段键]，
 * 随表单其他值一起提交；停用字段不显示。公式字段（#81）不出现在表单中，详情中按记录计算显示。
 * Custom field UI: loading definitions, form inputs per type and detail display. Form names are ['custom', key] and are
 * submitted with the other values; inactive fields are hidden. Formula fields (#81) are not in forms and are computed
 * from the record for display.
 */
'use client';

import { useContext, useEffect, useState } from 'react';
import { DatePicker, Descriptions, Form, Input, InputNumber, Select, Switch } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { t } from '@/i18n';
import { api } from '@/lib/api';
import { fieldHidden, fieldReadOnly } from '@/lib/field-access';
import { LayoutContext } from '@/lib/layout-rules';
import { formulaFieldTypes, formulaValue } from '@/lib/formula';
import { LookupInput, LookupName, type LookupEntity } from './Lookup';
import { fmtMoney } from '@/lib/format';
import { useOwners } from '@/lib/hooks';

/** 对象 / entity */
export type CustomEntity = 'LEAD' | 'ACCOUNT' | 'CONTACT' | 'DEAL';
/** 字段定义 / field definition */
export interface CustomFieldDef {
  id: string;
  entity: CustomEntity;
  key: string;
  label: string;
  type: 'TEXT' | 'TEXTAREA' | 'NUMBER' | 'DATE' | 'PICKLIST' | 'CHECKBOX' | 'URL' | 'EMAIL' | 'FORMULA' | 'LOOKUP' | 'MULTI_PICKLIST' | 'CURRENCY' | 'PERCENT' | 'AUTO_NUMBER' | 'USER';
  options: string[];
  required: boolean;
  isActive: boolean;
  /** 公式（仅 FORMULA）/ formula (FORMULA only) */
  formulaExpression?: string | null;
  formulaResultType?: 'NUMBER' | 'TEXT' | 'DATE' | 'BOOLEAN' | null;
  formulaDecimals?: number | null;
  /** 查找字段关联的对象（仅 LOOKUP，#85）/ linked entity (LOOKUP only, #85) */
  lookupEntity?: LookupEntity | null;
  /** 自动编号设置（仅 AUTO_NUMBER，#88）/ auto-number settings (AUTO_NUMBER only, #88) */
  autoPrefix?: string | null;
  autoNext?: number | null;
  autoDigits?: number | null;
  /** 当前用户只读（字段权限）/ read-only for the current user (field permissions) */
  readOnly?: boolean;
}

/**
 * 读取某对象启用的自定义字段（定义很少变化，打开页面时读取一次）；不含对当前用户隐藏的字段，只读的字段带 readOnly。
 * Load an entity's active custom fields (definitions rarely change; loaded once per page); fields hidden from the
 * current user are left out and read-only ones carry readOnly.
 */
export function useCustomFields(entity: CustomEntity): CustomFieldDef[] {
  const [defs, setDefs] = useState<CustomFieldDef[]>([]);
  useEffect(() => {
    api<{ items: CustomFieldDef[] }>(`/api/custom-fields?entity=${entity}`)
      .then((r) => setDefs(r.items.filter((d) => d.isActive && !fieldHidden(entity, `custom.${d.key}`)).map((d) => ({ ...d, readOnly: fieldReadOnly(entity, `custom.${d.key}`) }))))
      .catch(() => setDefs([]));
  }, [entity]);
  return defs;
}

/**
 * 表单中的自定义字段输入项。
 * Custom field inputs inside a form.
 */
export function CustomFieldItems({ defs }: { defs: CustomFieldDef[] }) {
  // 布局规则（#78）：未满足条件的“显示”字段隐藏；满足条件时可要求必填 / layout rules (#78): hidden until shown; may be required
  const layout = useContext(LayoutContext);
  // 公式与自动编号只读，不在表单中填写 / formulas and auto-numbers are read-only and not in forms
  const visibleDefs = defs.filter((d) => d.type !== 'FORMULA' && d.type !== 'AUTO_NUMBER' && !layout?.hidden.has(`custom.${d.key}`));
  const users = useOwners();
  if (!visibleDefs.length) return null;
  return (
    <div data-testid="custom-field-items">
      {visibleDefs.map((d) => {
        // 只读字段不可修改，也不要求必填 / read-only fields cannot change and are not required
        const required = (d.required || !!layout?.required.has(`custom.${d.key}`)) && !d.readOnly;
        const rules = required ? [{ required: true, message: t('common.required', { field: d.label }) }] : [];
        const name = ['custom', d.key];
        const disabled = !!d.readOnly;
        switch (d.type) {
          case 'TEXTAREA':
            return (
              <Form.Item key={d.key} name={name} label={d.label} rules={rules}>
                <Input.TextArea rows={2} maxLength={5000} disabled={disabled} />
              </Form.Item>
            );
          case 'NUMBER':
            return (
              <Form.Item key={d.key} name={name} label={d.label} rules={rules}>
                <InputNumber<string> stringMode precision={4} style={{ width: '100%' }} disabled={disabled} />
              </Form.Item>
            );
          case 'DATE':
            return (
              <Form.Item
                key={d.key}
                name={name}
                label={d.label}
                rules={rules}
                getValueProps={(v: string | null) => ({ value: v ? dayjs(v) : null })}
                normalize={(v: Dayjs | null) => (v ? v.format('YYYY-MM-DD') : null)}
              >
                <DatePicker style={{ width: '100%' }} disabled={disabled} />
              </Form.Item>
            );
          case 'PICKLIST':
            return (
              <Form.Item key={d.key} name={name} label={d.label} rules={rules}>
                <Select allowClear options={(layout?.options.get(`custom.${d.key}`) ?? d.options).filter((o) => d.options.includes(o)).map((o) => ({ value: o, label: o }))} disabled={disabled} />
              </Form.Item>
            );
          case 'MULTI_PICKLIST':
            return (
              <Form.Item key={d.key} name={name} label={d.label} rules={rules}>
                <Select mode="multiple" allowClear options={d.options.map((o) => ({ value: o, label: o }))} disabled={disabled} />
              </Form.Item>
            );
          case 'CURRENCY':
          case 'PERCENT':
            return (
              <Form.Item key={d.key} name={name} label={d.label} rules={rules}>
                <InputNumber<string> stringMode precision={2} style={{ width: '100%' }} disabled={disabled} suffix={d.type === 'PERCENT' ? '%' : undefined} />
              </Form.Item>
            );
          case 'USER':
            return (
              <Form.Item key={d.key} name={name} label={d.label} rules={rules}>
                <Select allowClear showSearch optionFilterProp="label" options={users.filter((u) => u.isActive !== false).map((u) => ({ value: u.id, label: u.name }))} disabled={disabled} />
              </Form.Item>
            );
          case 'LOOKUP':
            return (
              <Form.Item key={d.key} name={name} label={d.label} rules={rules}>
                <LookupInput entity={d.lookupEntity ?? 'ACCOUNT'} disabled={disabled} label={d.label} />
              </Form.Item>
            );
          case 'CHECKBOX':
            return (
              <Form.Item key={d.key} name={name} label={d.label} valuePropName="checked">
                <Switch disabled={disabled} />
              </Form.Item>
            );
          case 'URL':
            return (
              <Form.Item key={d.key} name={name} label={d.label} rules={[...rules, { pattern: /^https?:\/\/\S+$/i, message: t('customFields.invalidUrl') }]}>
                <Input maxLength={500} placeholder="https://" disabled={disabled} />
              </Form.Item>
            );
          case 'EMAIL':
            return (
              <Form.Item key={d.key} name={name} label={d.label} rules={[...rules, { type: 'email', message: t('customFields.invalidEmail') }]}>
                <Input maxLength={254} disabled={disabled} />
              </Form.Item>
            );
          default:
            return (
              <Form.Item key={d.key} name={name} label={d.label} rules={rules}>
                <Input maxLength={255} disabled={disabled} />
              </Form.Item>
            );
        }
      })}
    </div>
  );
}

/**
 * 计算记录上的公式字段（#81）。defs 为当前用户可见的启用字段：引用了隐藏或停用字段的公式不显示结果。
 * Compute a formula field on a record (#81). defs are the active fields visible to the user, so formulas using hidden
 * or inactive fields show nothing.
 */
export function computeFormula(d: CustomFieldDef, record: object, defs: CustomFieldDef[]): string | boolean | null {
  if (d.type !== 'FORMULA') return null;
  const fields = formulaFieldTypes(d.entity, defs);
  return formulaValue({ formulaExpression: d.formulaExpression ?? null, formulaResultType: d.formulaResultType ?? null, formulaDecimals: d.formulaDecimals ?? null }, record as Record<string, unknown>, fields, {
    today: dayjs().format('YYYY-MM-DD'),
    // 隐藏的标准字段（自定义字段已不在 defs 中）/ hidden standard fields (hidden custom fields are not in defs)
    hidden: (name) => fieldHidden(d.entity, name),
  });
}

/** 字段的值：公式字段按记录计算，其他取记录中保存的值 / a field's value: computed for formulas, stored otherwise */
export function customValue(d: CustomFieldDef, record: { custom?: unknown } | null | undefined, defs: CustomFieldDef[]): unknown {
  if (!record) return undefined;
  if (d.type === 'FORMULA') return computeFormula(d, record, defs);
  return (record.custom as Record<string, unknown> | null | undefined)?.[d.key];
}

/** 用户名称（全部用户只读取一次）/ a user's name (the user list is loaded once) */
let usersOnce: Promise<Map<string, string>> | null = null;
export function UserName({ id }: { id: string }) {
  const [names, setNames] = useState<Map<string, string> | null>(null);
  useEffect(() => {
    let live = true;
    usersOnce ??= api<{ items: { id: string; name: string }[] }>('/api/users')
      .then((r) => new Map(r.items.map((u) => [u.id, u.name])))
      .catch(() => {
        usersOnce = null;
        return new Map<string, string>();
      });
    void usersOnce.then((m) => live && setNames(m));
    return () => {
      live = false;
    };
  }, []);
  if (!names) return <>…</>;
  return <>{names.get(id) ?? t('lookup.unavailable')}</>;
}

/**
 * 值的显示；货币按记录的币种（商机）或本币。
 * Display a value; currency follows the record's currency (deals) or the base currency.
 */
export function show(d: CustomFieldDef, v: unknown, currency?: string | null): React.ReactNode {
  if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) return '—';
  if (Array.isArray(v)) return v.join(t('common.listSep'));
  if (d.type === 'CURRENCY') return fmtMoney(String(v), currency ?? 'CNY');
  if (d.type === 'PERCENT') return `${String(v)}%`;
  if (d.type === 'USER') return <UserName id={String(v)} />;
  if (d.type === 'CHECKBOX' || typeof v === 'boolean') return v ? t('common.yes') : t('common.no');
  if (d.type === 'LOOKUP') return <LookupName entity={d.lookupEntity ?? 'ACCOUNT'} id={String(v)} />;
  if (d.type === 'URL')
    return (
      <a href={String(v)} target="_blank" rel="noopener noreferrer">
        {String(v)}
      </a>
    );
  return String(v);
}

/**
 * 详情中的自定义字段（没有字段时不显示）。
 * Custom fields in a detail view (hidden when there are none).
 */
export function CustomFieldValues({ defs, values, record }: { defs: CustomFieldDef[]; values: Record<string, unknown> | null | undefined; record?: object }) {
  if (!defs.length) return null;
  // 公式字段需要整条记录（含标准字段）/ formula fields need the whole record (standard fields included)
  const valueOf = (d: CustomFieldDef) => (d.type === 'FORMULA' ? (record ? computeFormula(d, record, defs) : null) : values?.[d.key]);
  return (
    <Descriptions column={2} bordered size="small" title={t('customFields.section')} style={{ marginTop: 16 }} data-testid="custom-field-values">
      {defs.map((d) => (
        <Descriptions.Item key={d.key} label={d.label} span={d.type === 'TEXTAREA' ? 2 : 1}>
          <span style={{ whiteSpace: d.type === 'TEXTAREA' ? 'pre-wrap' : undefined }}>{show(d, valueOf(d), (record as { currency?: string } | undefined)?.currency)}</span>
        </Descriptions.Item>
      ))}
    </Descriptions>
  );
}
