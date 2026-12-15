/**
 * 打印模板（#100）在打印页中的应用：读取该类文档的模板，默认选中默认模板（地址带 ?template= 时选该模板），打印前可切换；
 * 按模板显示抬头文字、文档标题、主题色、页脚条款与签字栏。抬头与页脚按纯文本显示。
 * Applying print templates (#100) on print pages: load the document type's templates and pick the default (or the
 * ?template= one), switchable before printing; show the header text, document title, accent colour, footer terms and
 * signature lines. Header and footer render as plain text.
 */
'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Select, Typography } from 'antd';
import { t } from '@/i18n';
import { api } from '@/lib/api';

/** 文档类型 / document type */
export type PrintDocType = 'QUOTE' | 'INVOICE';

/** 一个打印模板 / a print template */
export interface PrintTemplate {
  id: string;
  docType: PrintDocType;
  name: string;
  isDefault: boolean;
  title: string | null;
  header: string | null;
  footer: string | null;
  accentColor: string;
  showSignature: boolean;
  showNotes: boolean;
}

/** 内置样式的主题色 / the built-in accent colour */
const BUILT_IN_COLOR = '#1677ff';

/**
 * 读取并选择打印模板。返回当前模板（内置样式时为 null）与供打印前切换的选择框。
 * Load and pick a print template: the current one (null for the built-in look) and a picker shown before printing.
 */
export function usePrintTemplate(docType: PrintDocType): { template: PrintTemplate | null; picker: ReactNode } {
  const [items, setItems] = useState<PrintTemplate[]>([]);
  const [selected, setSelected] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    let alive = true;
    api<PrintTemplate[]>(`/api/print-templates?docType=${docType}`)
      .then((rows) => {
        if (!alive) return;
        setItems(rows);
        const wanted = new URLSearchParams(window.location.search).get('template');
        setSelected(rows.find((r) => r.id === wanted)?.id ?? rows.find((r) => r.isDefault)?.id ?? null);
      })
      // 读取失败时使用内置样式 / fall back to the built-in look
      .catch(() => alive && setSelected(null));
    return () => {
      alive = false;
    };
  }, [docType]);

  const template = items.find((r) => r.id === selected) ?? null;
  const picker =
    items.length > 0 ? (
      <Select
        aria-label={t('printTemplates.pick')}
        style={{ minWidth: 200 }}
        value={selected ?? ''}
        onChange={(v: string) => setSelected(v || null)}
        options={[{ value: '', label: t('printTemplates.builtIn') }, ...items.map((r) => ({ value: r.id, label: r.isDefault ? t('printTemplates.defaultName', { name: r.name }) : r.name }))]}
      />
    ) : null;
  return { template, picker };
}

/** 模板主题色 / the template's accent colour */
export const accentOf = (template: PrintTemplate | null) => template?.accentColor ?? BUILT_IN_COLOR;

/** 抬头文字（公司名称下方）/ header text under the organization name */
export function PrintHeaderText({ template }: { template: PrintTemplate | null }) {
  if (!template?.header) return null;
  return (
    <Typography.Paragraph type="secondary" style={{ whiteSpace: 'pre-wrap', margin: '4px 0 0' }} data-testid="print-header-text">
      {template.header}
    </Typography.Paragraph>
  );
}

/** 页脚条款与签字栏 / footer terms and signature lines */
export function PrintFooter({ template }: { template: PrintTemplate | null }) {
  if (!template) return null;
  const color = accentOf(template);
  return (
    <>
      {template.footer && (
        <div style={{ marginTop: 24, borderTop: `2px solid ${color}`, paddingTop: 12 }} data-testid="print-footer">
          <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{template.footer}</Typography.Paragraph>
        </div>
      )}
      {template.showSignature && (
        <div style={{ display: 'flex', gap: 48, marginTop: 48 }} data-testid="print-signature">
          {[t('printTemplates.signSeller'), t('printTemplates.signBuyer')].map((label) => (
            <div key={label} style={{ flex: 1 }}>
              <div style={{ borderBottom: '1px solid #000', height: 40 }} />
              <Typography.Text>{label}</Typography.Text>
              <Typography.Text type="secondary" style={{ float: 'right' }}>
                {t('printTemplates.signDate')}
              </Typography.Text>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
