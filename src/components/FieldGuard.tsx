/**
 * 按字段权限包裹表单项：隐藏的字段不渲染，只读的字段禁用（服务端仍会拒绝修改）。
 * Wrap a form item by field-level security: hidden fields are not rendered, read-only ones are disabled (the server
 * still refuses changes).
 */
'use client';

import { cloneElement, isValidElement, useContext, type ReactElement, type ReactNode } from 'react';
import { ConfigProvider } from 'antd';
import { t } from '@/i18n';
import { fieldHidden, fieldReadOnly, type FieldEntity } from '@/lib/field-access';
import { LayoutContext } from '@/lib/layout-rules';

/**
 * 另按布局规则（#78，需在 LayoutScope 内）：条件不满足时隐藏“显示”字段；条件满足时给子表单项加上必填规则。
 * Also applies layout rules (#78, inside a LayoutScope): "show" fields are hidden until their conditions hold, and
 * the child form item gets a required rule while a requiring rule holds.
 */
export function FieldGuard({ entity, field, children }: { entity: FieldEntity; field: string; children: ReactNode }) {
  const layout = useContext(LayoutContext);
  if (fieldHidden(entity, field)) return null;
  if (fieldReadOnly(entity, field)) return <ConfigProvider componentDisabled>{children}</ConfigProvider>;
  if (layout?.hidden.has(field)) return null;
  if (layout?.required.has(field) && isValidElement(children)) {
    const item = children as ReactElement<{ rules?: unknown[]; label?: ReactNode }>;
    const label = typeof item.props.label === 'string' ? item.props.label : field;
    return cloneElement(item, { rules: [...(item.props.rules ?? []), { required: true, message: t('layoutRules.requiredField', { field: label }) }] });
  }
  return <>{children}</>;
}

/**
 * 生成某对象的判断函数：show(字段) 是否显示。
 * A per-entity helper: show(field) tells whether a field is shown.
 */
export const visibleIn = (entity: FieldEntity) => (field: string) => !fieldHidden(entity, field);
