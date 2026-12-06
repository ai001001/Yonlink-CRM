/**
 * 表单内的布局规则范围（#78）：放在 <Form> 内，按表单当前值计算隐藏与必填的字段，供 FieldGuard 与自定义字段使用。
 * The layout rule scope inside a form (#78): placed in a <Form>, it derives hidden and required fields from the
 * current values for FieldGuard and custom fields.
 */
'use client';

import type { ReactNode } from 'react';
import { Form } from 'antd';
import { LayoutContext, layoutState, useLayoutRules, type LayoutEntity } from '@/lib/layout-rules';

export function LayoutScope({ entity, children }: { entity: LayoutEntity; children: ReactNode }) {
  const form = Form.useFormInstance();
  const rules = useLayoutRules(entity);
  // 监听全部值（含保留的隐藏字段）/ watch every value (preserved hidden fields included)
  const values = (Form.useWatch((v) => v, { form, preserve: true }) ?? {}) as Record<string, unknown>;
  return <LayoutContext.Provider value={rules.length ? layoutState(rules, values) : null}>{children}</LayoutContext.Provider>;
}
