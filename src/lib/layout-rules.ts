/**
 * 布局规则的界面计算（#78）：读取对象的启用规则，按表单当前值算出隐藏与必填的字段（服务端另行强制必填）。
 * - 某字段出现在任一规则的“显示”中，则平时隐藏，只要有一条列出它的规则满足条件就显示。
 * - 满足条件的规则中的“必填”字段必填。
 * Layout rule computation for the UI (#78): load an entity's active rules and derive hidden and required fields from
 * the form values (the server enforces requirements separately). A field listed under any rule's "show" stays hidden
 * unless one rule listing it holds; "require" fields of holding rules are required.
 */
'use client';

import { createContext, useEffect, useState } from 'react';
import { api } from './api';

export type LayoutEntity = 'LEAD' | 'ACCOUNT' | 'CONTACT' | 'DEAL';

/** 规则 / rule */
export interface LayoutRule {
  id: string;
  name: string;
  entity: LayoutEntity;
  conditions: { field: string; op: 'EQUALS' | 'NOT_EQUALS' | 'IS_EMPTY' | 'NOT_EMPTY'; value?: string }[];
  showFields: string[];
  requireFields: string[];
  isActive: boolean;
}

/** 计算结果 / computed state */
export interface LayoutState {
  hidden: Set<string>;
  required: Set<string>;
}

/** 表单范围内的布局状态（无规则时为空）/ the layout state within a form (null without rules) */
export const LayoutContext = createContext<LayoutState | null>(null);

const cache = new Map<LayoutEntity, Promise<LayoutRule[]>>();

/**
 * 读取某对象的启用规则（每个对象在页面中读取一次）。
 * Load an entity's active rules (once per entity on the page).
 */
export function useLayoutRules(entity: LayoutEntity): LayoutRule[] {
  const [rules, setRules] = useState<LayoutRule[]>([]);
  useEffect(() => {
    let alive = true;
    if (!cache.has(entity))
      cache.set(
        entity,
        api<{ items: LayoutRule[] }>(`/api/layout-rules?entity=${entity}`)
          .then((r) => r.items.filter((x) => x.isActive))
          .catch(() => {
            cache.delete(entity);
            return [];
          }),
      );
    void cache.get(entity)!.then((r) => alive && setRules(r));
    return () => {
      alive = false;
    };
  }, [entity]);
  return rules;
}

/** 清除缓存（规则修改后）/ clear the cache (after rules change) */
export const clearLayoutRules = () => cache.clear();

/** 取值：自定义字段从 custom 取 / read a value; custom fields come from `custom` */
const valueOf = (values: Record<string, unknown>, field: string) => (field.startsWith('custom.') ? (values.custom as Record<string, unknown> | undefined)?.[field.slice(7)] : values[field]);
const empty = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '');

/**
 * 条件是否成立（与服务端一致：勾选为 true/false 字符串）。
 * Whether a condition holds (as on the server: checkboxes compare as "true"/"false").
 */
export function holds(c: LayoutRule['conditions'][number], values: Record<string, unknown>): boolean {
  const v = valueOf(values, c.field);
  if (c.op === 'IS_EMPTY') return empty(v);
  if (c.op === 'NOT_EMPTY') return !empty(v);
  if (c.op === 'NOT_EQUALS') return empty(v) || String(v) !== c.value;
  return !empty(v) && String(v) === c.value;
}

/**
 * 按当前值计算隐藏与必填的字段。
 * Compute hidden and required fields from the current values.
 */
export function layoutState(rules: LayoutRule[], values: Record<string, unknown>): LayoutState {
  const shown = new Set<string>();
  const listed = new Set<string>();
  const required = new Set<string>();
  for (const r of rules) {
    const ok = r.conditions.every((c) => holds(c, values));
    for (const f of r.showFields) {
      listed.add(f);
      if (ok) shown.add(f);
    }
    if (ok) for (const f of r.requireFields) required.add(f);
  }
  return { hidden: new Set([...listed].filter((f) => !shown.has(f))), required };
}
