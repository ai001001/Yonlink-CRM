/**
 * 表单内的布局规则范围（#78）：放在 <Form> 内，按表单当前值计算隐藏与必填的字段，供 FieldGuard 与自定义字段使用。
 * The layout rule scope inside a form (#78): placed in a <Form>, it derives hidden and required fields from the
 * current values for FieldGuard and custom fields.
 * 另按字段依赖（#79）限制子字段选项，父字段变化使已选的子值不再可选时自动清空。
 * Also restricts child options by field dependencies (#79) and clears a chosen child value the parent no longer allows.
 */
'use client';

import { useEffect, type ReactNode } from 'react';
import { Form } from 'antd';
import { LayoutContext, layoutState, useFieldDependencies, useLayoutRules, type LayoutEntity } from '@/lib/layout-rules';

export function LayoutScope({ entity, children }: { entity: LayoutEntity; children: ReactNode }) {
  const form = Form.useFormInstance();
  const rules = useLayoutRules(entity);
  const deps = useFieldDependencies(entity);
  // 监听全部值（含保留的隐藏字段）/ watch every value (preserved hidden fields included)
  const values = (Form.useWatch((v) => v, { form, preserve: true }) ?? {}) as Record<string, unknown>;
  const state = rules.length || deps.length ? layoutState(rules, values, deps) : null;
  // 已选的子值不再可选：清空 / a chosen child value that is no longer allowed is cleared
  const custom = (values.custom ?? {}) as Record<string, unknown>;
  const stale = state ? [...state.options].filter(([f, allowed]) => f.startsWith('custom.') && custom[f.slice(7)] && !allowed.includes(String(custom[f.slice(7)]))).map(([f]) => f.slice(7)) : [];
  const staleKey = stale.join(',');
  useEffect(() => {
    for (const k of staleKey ? staleKey.split(',') : []) form.setFieldValue(['custom', k], null);
  }, [staleKey, form]);
  return <LayoutContext.Provider value={state}>{children}</LayoutContext.Provider>;
}
