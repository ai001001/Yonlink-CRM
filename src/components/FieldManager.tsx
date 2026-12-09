/**
 * 字段管理表格与编辑弹窗（自定义字段页与自定义模块的字段共用）：列出字段（名称、键、类型、选项、必填、启用），
 * 新建、编辑、启停、删除。新建按钮由使用方放置，通过 ref 风格的 onReady 取得打开方法。传入 formulaEntity 时可建公式字段（#81）：
 * 选择结果类型与小数位数，编写表达式（可插入字段），服务端检查后的错误显示在表达式下方。
 * Field table and editor shared by the custom fields page and custom module fields: label, key, type, options,
 * required and active with create, edit, toggle and delete. The caller places the create button and receives the
 * opener through onReady. With formulaEntity, formula fields (#81) can be created: result type, decimals and an
 * expression (fields can be inserted); server-side errors show under the expression.
 */
'use client';

import { useCallback, useEffect, useState } from 'react';
import { App, Button, Form, Input, InputNumber, Modal, Popconfirm, Select, Space, Switch, Table, Tag, Typography } from 'antd';
import type { CustomEntity, CustomFieldDef } from '@/components/CustomFields';
import { t, type MessageKey } from '@/i18n';
import { api, ClientApiError } from '@/lib/api';
import { customFieldFormulaType, FORMULA_FUNCTIONS, FORMULA_MAX_LENGTH, FORMULA_RESULT_TYPES, FORMULA_STANDARD_FIELDS } from '@/lib/formula';

const TYPES: CustomFieldDef['type'][] = ['TEXT', 'TEXTAREA', 'NUMBER', 'DATE', 'PICKLIST', 'CHECKBOX', 'URL', 'EMAIL'];

/**
 * 服务端公式错误（代码:详情）→ 提示。
 * Server formula error (code:detail) → message.
 */
function formulaErrorText(raw: string): string {
  const i = raw.indexOf(':');
  const code = i < 0 ? raw : raw.slice(0, i);
  const detail = i < 0 ? '' : raw.slice(i + 1);
  const shown = code === 'result_type' ? t(`customFields.formulaResult.${detail}` as MessageKey) : detail;
  return t(`customFields.formulaError.${code}` as MessageKey, { detail: shown });
}

/** 字段（模块字段没有 entity）/ a field (module fields have no entity) */
export type FieldDef = Omit<CustomFieldDef, 'entity'>;

interface FormValues {
  label: string;
  type: CustomFieldDef['type'];
  options: string[];
  required: boolean;
  isActive: boolean;
  formulaExpression?: string;
  formulaResultType?: 'NUMBER' | 'TEXT' | 'DATE' | 'BOOLEAN';
  formulaDecimals?: number;
  lookupEntity?: 'LEAD' | 'ACCOUNT' | 'CONTACT' | 'DEAL';
  autoPrefix?: string;
  autoStart?: number;
  autoDigits?: number;
}

/** 有选项的类型 / types with options */
const OPTION_TYPES: CustomFieldDef['type'][] = ['PICKLIST', 'MULTI_PICKLIST'];
/** 不能必填的类型 / types that cannot be required */
const NEVER_REQUIRED: CustomFieldDef['type'][] = ['CHECKBOX', 'FORMULA', 'AUTO_NUMBER'];

interface Props {
  /** 列表地址 / list URL */
  listUrl: string;
  /** 新建地址 / create URL */
  createUrl: string;
  /** 新建时附加的字段（如 entity）/ extra body fields on create (e.g. entity) */
  createExtra?: Record<string, unknown>;
  /** 单个字段的地址 / URL of one field */
  itemUrl: (id: string) => string;
  /** 取得“新建字段”的打开方法 / receives the opener for "new field" */
  onReady?: (openNew: () => void) => void;
  /** 字段变化后（如更新计数）/ after fields change (e.g. to refresh counts) */
  onChanged?: () => void;
  /** 可建公式字段的对象（自定义模块不传）/ entity allowing formula fields (omitted for custom modules) */
  formulaEntity?: CustomEntity;
}

export function FieldManager({ listUrl, createUrl, createExtra, itemUrl, onReady, onChanged, formulaEntity }: Props) {
  const { message } = App.useApp();
  const [rows, setRows] = useState<FieldDef[]>([]);
  const [editing, setEditing] = useState<FieldDef | 'new' | null>(null);
  const [form] = Form.useForm<FormValues>();
  const type = Form.useWatch('type', form);
  const resultType = Form.useWatch('formulaResultType', form);
  // 公式（#81）与查找（#85）只用于四个标准对象 / formulas (#81) and lookups (#85) only for the four standard entities
  const types: CustomFieldDef['type'][] = formulaEntity ? [...TYPES, 'MULTI_PICKLIST', 'CURRENCY', 'PERCENT', 'AUTO_NUMBER', 'USER', 'FORMULA', 'LOOKUP'] : TYPES;
  // 可插入公式的字段：标准字段与启用的非公式自定义字段 / insertable fields: standard ones and active non-formula custom fields
  const insertable = formulaEntity
    ? [
        ...FORMULA_STANDARD_FIELDS[formulaEntity].map((f) => ({ value: f.name, label: t(f.label as MessageKey) })),
        // 公式能引用的自定义字段（不含公式、查找、多选与用户）/ custom fields formulas can reference (not formulas, lookups, multi-selects or users)
        ...rows.filter((r) => customFieldFormulaType(r.type) && r.isActive).map((r) => ({ value: r.key, label: r.label })),
      ]
    : [];
  const labelOf = (name: string) => insertable.find((f) => f.value === name)?.label ?? name;
  /** 表达式中的字段键显示为名称 / show field keys in an expression by label */
  const readable = (expr: string) => expr.replace(/\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}/g, (_, n: string) => `{${labelOf(n)}}`);

  const load = useCallback(() => {
    api<{ items: FieldDef[] }>(listUrl)
      .then((r) => setRows(r.items))
      .catch((err: Error) => message.error(err.message));
  }, [listUrl, message]);
  useEffect(load, [load]);

  const open = useCallback(
    (f: FieldDef | 'new') => {
      form.resetFields();
      form.setFieldsValue(
        f === 'new'
          ? { label: '', type: 'TEXT', options: [], required: false, isActive: true, formulaExpression: '', formulaResultType: 'NUMBER', formulaDecimals: 2, lookupEntity: 'ACCOUNT', autoPrefix: '', autoStart: 1, autoDigits: 4 }
          : {
              label: f.label,
              type: f.type,
              options: f.options,
              required: f.required,
              isActive: f.isActive,
              formulaExpression: f.formulaExpression ?? '',
              formulaResultType: f.formulaResultType ?? 'NUMBER',
              formulaDecimals: f.formulaDecimals ?? 2,
              lookupEntity: f.lookupEntity ?? undefined,
              autoPrefix: f.autoPrefix ?? '',
              autoDigits: f.autoDigits ?? 4,
            },
      );
      setEditing(f);
    },
    [form],
  );
  useEffect(() => onReady?.(() => open('new')), [onReady, open]);

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn();
      if (ok) message.success(ok);
      load();
      onChanged?.();
      return true;
    } catch (err) {
      const d = err instanceof ClientApiError ? err.details : undefined;
      if (d?.label?.[0] === 'taken') form.setFields([{ name: 'label', errors: [t('customFields.taken')] }]);
      else if (d?.formulaExpression?.[0]) form.setFields([{ name: 'formulaExpression', errors: [formulaErrorText(d.formulaExpression[0])] }]);
      else if (d?.field?.[0]?.startsWith('used_by_formula:')) message.error(t('customFields.usedByFormula', { list: d.field.map((x) => x.slice('used_by_formula:'.length)).join(t('common.listSep')) }));
      else message.error((err as Error).message);
      return false;
    }
  };

  const save = async () => {
    const v = await form.validateFields();
    const options = OPTION_TYPES.includes(v.type) ? (v.options ?? []) : [];
    const auto = v.type === 'AUTO_NUMBER';
    const formula = v.type === 'FORMULA';
    // 公式字段不能必填；小数位数只用于数字结果 / formulas are never required; decimals only for numbers
    const formulaBody = formula
      ? { formulaExpression: v.formulaExpression, formulaResultType: v.formulaResultType, ...(v.formulaResultType === 'NUMBER' ? { formulaDecimals: v.formulaDecimals ?? 2 } : {}) }
      : {};
    const required = NEVER_REQUIRED.includes(v.type) ? false : !!v.required;
    const ok = await run(() =>
      editing === 'new'
        ? api(createUrl, { method: 'POST', body: { ...createExtra, label: v.label, type: v.type, options, required, ...formulaBody, ...(v.type === 'LOOKUP' ? { lookupEntity: v.lookupEntity } : {}), ...(auto ? { autoPrefix: v.autoPrefix ?? '', autoStart: v.autoStart ?? 1, autoDigits: v.autoDigits ?? 4 } : {}) } })
        : api(itemUrl((editing as FieldDef).id), {
            method: 'PATCH',
            body: {
              label: v.label,
              ...(formula || auto ? {} : { required }),
              isActive: v.isActive,
              ...(OPTION_TYPES.includes(v.type) ? { options } : {}),
              ...formulaBody,
              ...(auto ? { autoPrefix: v.autoPrefix ?? '', autoDigits: v.autoDigits ?? 4 } : {}),
            },
          }),
      t('common.saved'),
    );
    if (ok) setEditing(null);
  };

  const remove = (f: FieldDef) =>
    run(async () => {
      const r = await api<{ cleared: number }>(itemUrl(f.id), { method: 'DELETE' });
      message.success(t('customFields.deleted', { n: r.cleared }));
    });

  return (
    <>
      <Table<FieldDef>
        rowKey="id"
        dataSource={rows}
        pagination={false}
        scroll={{ x: 'max-content' }}
        locale={{ emptyText: t('customFields.empty') }}
        columns={[
          { title: t('customFields.label'), dataIndex: 'label' },
          { title: t('customFields.key'), render: (_, r) => <Typography.Text code>{r.key}</Typography.Text> },
          {
            title: t('customFields.type'),
            render: (_, r) =>
              r.type === 'FORMULA' && r.formulaResultType
                ? t('customFields.formulaTypeLabel', { type: t(`customFields.formulaResult.${r.formulaResultType}`) })
                : r.type === 'AUTO_NUMBER'
                  ? t('customFields.autoNumberLabel', { next: `${r.autoPrefix ?? ''}${String(r.autoNext ?? 0).padStart(r.autoDigits ?? 1, '0')}` })
                  : t(`customFields.type.${r.type}`),
          },
          {
            title: t('customFields.options'),
            render: (_, r) =>
              r.type === 'LOOKUP' && r.lookupEntity ? (
                t('lookup.linksTo', { entity: t(`customFields.entity.${r.lookupEntity}`) })
              ) : r.type === 'FORMULA' ? (
                <Typography.Text code data-testid="formula-expression">
                  {readable(r.formulaExpression ?? '')}
                </Typography.Text>
              ) : r.options.length ? (
                r.options.map((o) => <Tag key={o}>{o}</Tag>)
              ) : (
                '—'
              ),
          },
          { title: t('customFields.required'), render: (_, r) => (r.required ? t('common.yes') : t('common.no')) },
          {
            title: t('customFields.active'),
            render: (_, r) => <Switch size="small" checked={r.isActive} aria-label={`${t('customFields.active')} ${r.label}`} onChange={(v) => void run(() => api(itemUrl(r.id), { method: 'PATCH', body: { isActive: v } }))} />,
          },
          {
            title: t('common.actions'),
            render: (_, r) => (
              <Space>
                <Button type="link" size="small" onClick={() => open(r)}>
                  {t('common.edit')}
                </Button>
                <Popconfirm title={t('customFields.confirmDelete', { label: r.label })} onConfirm={() => void remove(r)}>
                  <Button type="link" size="small" danger>
                    {t('common.delete')}
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />
      <Modal title={editing === 'new' ? t('customFields.new') : t('customFields.edit')} open={editing !== null} onOk={save} onCancel={() => setEditing(null)} okText={t('common.save')} cancelText={t('common.cancel')} forceRender>
        <Form form={form} name="custom-field" layout="vertical">
          <Form.Item name="label" label={t('customFields.label')} rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('customFields.label') }) }]}>
            <Input maxLength={50} />
          </Form.Item>
          <Form.Item name="type" label={t('customFields.type')}>
            {/* 类型较多，可输入筛选 / many types: searchable */}
            <Select disabled={editing !== 'new'} showSearch={{ optionFilterProp: 'label' }} options={types.map((x) => ({ value: x, label: t(`customFields.type.${x}`) }))} />
          </Form.Item>
          {type === 'LOOKUP' && (
            <Form.Item name="lookupEntity" label={t('lookup.entity')} extra={editing === 'new' ? t('lookup.entityHint') : undefined}>
              <Select
                disabled={editing !== 'new'}
                aria-label={t('lookup.entity')}
                options={(['LEAD', 'ACCOUNT', 'CONTACT', 'DEAL'] as const).map((e) => ({ value: e, label: t(`customFields.entity.${e}`) }))}
              />
            </Form.Item>
          )}
          {type === 'FORMULA' && (
            <>
              <Space align="start" wrap>
                <Form.Item name="formulaResultType" label={t('customFields.formulaResultType')}>
                  <Select style={{ width: 160 }} aria-label={t('customFields.formulaResultType')} options={FORMULA_RESULT_TYPES.map((x) => ({ value: x, label: t(`customFields.formulaResult.${x}`) }))} />
                </Form.Item>
                {resultType === 'NUMBER' && (
                  <Form.Item name="formulaDecimals" label={t('customFields.formulaDecimals')}>
                    <InputNumber min={0} max={4} precision={0} aria-label={t('customFields.formulaDecimals')} />
                  </Form.Item>
                )}
                <Form.Item label={t('customFields.insertField')}>
                  <Select
                    style={{ width: 200 }}
                    showSearch
                    optionFilterProp="label"
                    aria-label={t('customFields.insertField')}
                    value={null}
                    options={insertable}
                    onChange={(name: string) => {
                      const cur = (form.getFieldValue('formulaExpression') as string | undefined) ?? '';
                      form.setFieldValue('formulaExpression', `${cur}${cur && !cur.endsWith(' ') ? ' ' : ''}{${name}}`);
                    }}
                  />
                </Form.Item>
              </Space>
              <Form.Item
                name="formulaExpression"
                label={t('customFields.formula')}
                extra={
                  <>
                    <div>{t('customFields.formulaHint')}</div>
                    <div>
                      {t('customFields.formulaFunctions')}
                      {FORMULA_FUNCTIONS.join(', ')}
                    </div>
                  </>
                }
                rules={[{ required: true, whitespace: true, message: t('common.required', { field: t('customFields.formula') }) }]}
              >
                <Input.TextArea rows={3} maxLength={FORMULA_MAX_LENGTH} aria-label={t('customFields.formula')} style={{ fontFamily: 'monospace' }} />
              </Form.Item>
            </>
          )}
          {type === 'AUTO_NUMBER' && (
            <Space align="start" wrap>
              <Form.Item name="autoPrefix" label={t('customFields.autoPrefix')} extra={t('customFields.autoHint')}>
                <Input maxLength={20} style={{ width: 160 }} aria-label={t('customFields.autoPrefix')} />
              </Form.Item>
              {editing === 'new' && (
                <Form.Item name="autoStart" label={t('customFields.autoStart')}>
                  <InputNumber min={0} precision={0} aria-label={t('customFields.autoStart')} />
                </Form.Item>
              )}
              <Form.Item name="autoDigits" label={t('customFields.autoDigits')}>
                <InputNumber min={1} max={10} precision={0} aria-label={t('customFields.autoDigits')} />
              </Form.Item>
            </Space>
          )}
          {OPTION_TYPES.includes(type) && (
            <Form.Item name="options" label={t('customFields.options')} extra={t('customFields.optionsHint')} rules={[{ required: true, message: t('common.required', { field: t('customFields.options') }) }]}>
              <Select mode="tags" maxCount={50} open={false} aria-label={t('customFields.options')} />
            </Form.Item>
          )}
          {!NEVER_REQUIRED.includes(type) && (
            <Form.Item name="required" label={t('customFields.required')} valuePropName="checked">
              <Switch />
            </Form.Item>
          )}
          {editing !== 'new' && (
            <Form.Item name="isActive" label={t('customFields.active')} valuePropName="checked">
              <Switch />
            </Form.Item>
          )}
        </Form>
      </Modal>
    </>
  );
}
