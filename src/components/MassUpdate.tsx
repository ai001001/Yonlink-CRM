/**
 * 批量修改任意字段（#98）：批量操作栏中的“修改字段”。选择字段与新值后逐条修改选中的记录；权限、字段权限、锁定、待审批、
 * 验证规则与工作流照常生效（由服务端逐条检查，失败的逐条列出）。查找、公式、自动编号字段不能批量修改。
 * Mass update (#98): "Update field" in the bulk bar. Pick a field and a value to update the selected records one by
 * one; permissions, field security, locks, pending approvals, validation rules and workflows apply as usual (checked
 * per record by the server, failures listed). Lookup, formula and auto-number fields are excluded.
 */
'use client';

import { useState } from 'react';
import { Button, DatePicker, Input, InputNumber, Modal, Select, Space, Typography } from 'antd';
import dayjs from 'dayjs';
import { t, tEnum, type MessageKey } from '@/i18n';
import { useOwners } from '@/lib/hooks';
import { pickValues } from '@/lib/picklists';
import { CampaignSelect } from './CampaignSelect';
import { useCustomFields } from './CustomFields';

type Entity = 'LEAD' | 'ACCOUNT' | 'DEAL';
type Kind = 'text' | 'longtext' | 'enum' | 'number' | 'date' | 'bool' | 'campaign' | 'currency';

/** 标准字段与输入方式 / standard fields and their inputs */
const STANDARD: Record<Entity, Record<string, Kind>> = {
  LEAD: { company: 'text', title: 'text', phone: 'text', mobile: 'text', email: 'text', source: 'enum', status: 'enum', description: 'longtext', emailOptOut: 'bool', campaignId: 'campaign' },
  ACCOUNT: { industry: 'enum', phone: 'text', website: 'text', address: 'text', description: 'longtext' },
  DEAL: { stage: 'enum', amount: 'number', currency: 'currency', expectedCloseDate: 'date', description: 'longtext', campaignId: 'campaign' },
};
const ENUMS: Record<string, { prefix: string; values: string[] }> = {
  source: { prefix: 'leadSource', values: ['WEBSITE', 'REFERRAL', 'EXHIBITION', 'COLD_CALL', 'ADVERTISEMENT', 'SOCIAL_MEDIA', 'OTHER'] },
  status: { prefix: 'leadStatus', values: ['NEW', 'CONTACTED', 'QUALIFIED', 'UNQUALIFIED'] },
  industry: { prefix: 'industry', values: ['MANUFACTURING', 'IT', 'FINANCE', 'RETAIL', 'EDUCATION', 'HEALTHCARE', 'CONSTRUCTION', 'LOGISTICS', 'GOVERNMENT', 'OTHER'] },
  stage: { prefix: 'dealStage', values: ['QUALIFICATION', 'NEEDS_ANALYSIS', 'PROPOSAL', 'NEGOTIATION', 'CLOSED_WON', 'CLOSED_LOST'] },
};
const CURRENCIES = ['CNY', 'USD', 'EUR', 'HKD', 'JPY'];
/** 不能批量修改的自定义字段类型 / custom field types excluded from mass update */
const EXCLUDED = new Set(['FORMULA', 'AUTO_NUMBER', 'LOOKUP']);

export function MassUpdate({ entity, count, onSubmit }: { entity: Entity; count: number; onSubmit: (field: string, value: unknown, label: string) => void }) {
  const [open, setOpen] = useState(false);
  const [field, setField] = useState<string>();
  const [value, setValue] = useState<unknown>(null);
  const customDefs = useCustomFields(entity).filter((d) => d.isActive && !EXCLUDED.has(d.type));
  const owners = useOwners();

  const custom = field?.startsWith('custom.') ? customDefs.find((d) => `custom.${d.key}` === field) : undefined;
  const label = (f: string) => (f.startsWith('custom.') ? (customDefs.find((d) => `custom.${d.key}` === f)?.label ?? f) : t(`massUpdate.field.${f}` as MessageKey));
  const options = [...Object.keys(STANDARD[entity]).map((f) => ({ value: f, label: label(f) })), ...customDefs.map((d) => ({ value: `custom.${d.key}`, label: d.label }))];

  /** 值输入框 / the value input */
  const input = () => {
    if (!field) return null;
    const aria = t('massUpdate.value');
    if (custom) {
      if (custom.type === 'PICKLIST') return <Select allowClear aria-label={aria} style={{ width: 260 }} value={value as string} onChange={setValue} options={custom.options.map((o) => ({ value: o, label: o }))} />;
      if (custom.type === 'MULTI_PICKLIST') return <Select mode="multiple" aria-label={aria} style={{ width: 260 }} value={(value as string[]) ?? []} onChange={setValue} options={custom.options.map((o) => ({ value: o, label: o }))} />;
      if (custom.type === 'CHECKBOX') return <Select aria-label={aria} style={{ width: 160 }} value={value as boolean} onChange={setValue} options={[{ value: true, label: t('common.yes') }, { value: false, label: t('common.no') }]} />;
      if (custom.type === 'DATE') return <DatePicker aria-label={aria} value={value ? dayjs(value as string) : null} onChange={(d) => setValue(d ? d.format('YYYY-MM-DD') : null)} />;
      if (custom.type === 'USER') return <Select allowClear aria-label={aria} style={{ width: 220 }} value={value as string} onChange={setValue} options={owners.filter((u) => u.isActive !== false).map((u) => ({ value: u.id, label: u.name }))} />;
      if (custom.type === 'NUMBER' || custom.type === 'CURRENCY' || custom.type === 'PERCENT') return <InputNumber aria-label={aria} stringMode style={{ width: 200 }} value={(value as string) ?? null} onChange={(v) => setValue(v)} />;
      return <Input aria-label={aria} style={{ width: 300 }} value={(value as string) ?? ''} onChange={(e) => setValue(e.target.value)} />;
    }
    const kind = STANDARD[entity][field];
    if (kind === 'enum') {
      const src = ENUMS[field]!;
      return <Select allowClear={field !== 'status' && field !== 'stage'} aria-label={aria} style={{ width: 220 }} value={value as string} onChange={setValue} options={pickValues(src.prefix, src.values, 'active').map((v) => ({ value: v, label: tEnum(src.prefix, v) }))} />;
    }
    if (kind === 'currency') return <Select aria-label={aria} style={{ width: 140 }} value={value as string} onChange={setValue} options={CURRENCIES.map((c) => ({ value: c, label: c }))} />;
    if (kind === 'number') return <InputNumber aria-label={aria} stringMode min="0" style={{ width: 200 }} value={(value as string) ?? null} onChange={(v) => setValue(v)} />;
    if (kind === 'date') return <DatePicker aria-label={aria} value={value ? dayjs(value as string) : null} onChange={(d) => setValue(d ? d.format('YYYY-MM-DD') : null)} />;
    if (kind === 'bool') return <Select aria-label={aria} style={{ width: 160 }} value={value as boolean} onChange={setValue} options={[{ value: true, label: t('common.yes') }, { value: false, label: t('common.no') }]} />;
    if (kind === 'campaign') return <CampaignSelect aria-label={aria} style={{ width: 240 }} value={value as string} onChange={(v) => setValue(v ?? null)} />;
    if (kind === 'longtext') return <Input.TextArea aria-label={aria} rows={3} maxLength={5000} value={(value as string) ?? ''} onChange={(e) => setValue(e.target.value)} />;
    return <Input aria-label={aria} style={{ width: 300 }} value={(value as string) ?? ''} onChange={(e) => setValue(e.target.value)} />;
  };

  // 空文本视为清空 / blank text clears the field
  const finalValue = typeof value === 'string' && value.trim() === '' ? null : value;
  const required = field === 'status' || field === 'stage' || field === 'currency' || field === 'amount';

  return (
    <>
      <Button
        size="small"
        data-testid="bulk-mass-update"
        onClick={() => {
          setField(undefined);
          setValue(null);
          setOpen(true);
        }}
      >
        {t('massUpdate.title')}
      </Button>
      <Modal
        title={t('massUpdate.titleN', { n: count })}
        open={open}
        onCancel={() => setOpen(false)}
        okText={t('massUpdate.next')}
        okButtonProps={{ disabled: !field || (required && finalValue === null), 'data-testid': 'mass-update-ok' } as never}
        onOk={() => {
          if (!field) return;
          setOpen(false);
          onSubmit(field, finalValue, label(field));
        }}
      >
        <Typography.Paragraph type="secondary">{t('massUpdate.hint')}</Typography.Paragraph>
        <Space orientation="vertical" style={{ width: '100%' }}>
          <Select
            aria-label={t('massUpdate.field')}
            placeholder={t('massUpdate.field')}
            style={{ width: 260 }}
            showSearch={{ optionFilterProp: 'label' }}
            value={field}
            onChange={(f: string) => {
              setField(f);
              setValue(null);
            }}
            options={options}
          />
          {input()}
        </Space>
      </Modal>
    </>
  );
}
