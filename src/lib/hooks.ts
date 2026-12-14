/**
 * 通用数据 Hook：分页列表、负责人列表。
 * Shared data hooks: paginated lists and owner list.
 */
'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { App } from 'antd';
import { t, type MessageKey } from '@/i18n';
import { api, qs } from './api';
import { OPEN_RECORD } from './notifications';

/** 分页响应 / Paginated response */
export interface PageResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * 分页列表数据。
 * Paginated list data.
 * @param path API 路径 / API path
 * @param filters 筛选条件（变化时回到第一页）/ filters (resetting to page 1 on change)
 */
export function usePagedList<T>(path: string, filters: Record<string, string | undefined>) {
  const { message } = App.useApp();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [data, setData] = useState<PageResult<T>>({ items: [], total: 0, page: 1, pageSize: 20 });
  const [loading, setLoading] = useState(false);
  const filterKey = JSON.stringify(filters);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setData(await api<PageResult<T>>(`${path}${qs({ ...JSON.parse(filterKey), page, pageSize })}`));
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [path, filterKey, page, pageSize, message]);

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => setPage(1), [filterKey]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload();
  }, [reload]);

  return {
    data,
    loading,
    reload,
    pagination: {
      current: page,
      pageSize,
      total: data.total,
      showSizeChanger: true,
      onChange: (p: number, s: number) => {
        setPage(p);
        setPageSize(s);
      },
    },
  };
}

/** 用户（负责人）/ User (owner) */
export interface UserOption {
  id: string;
  name: string;
  email: string;
  /** 是否启用（停用的用户不能被指派或共享）/ active (inactive users cannot be assigned or shared with) */
  isActive?: boolean;
}

/**
 * 本组织用户列表。
 * Users of the current organization.
 */
export function useOwners(): UserOption[] {
  const [users, setUsers] = useState<UserOption[]>([]);
  useEffect(() => {
    api<{ items: UserOption[] }>('/api/users')
      .then((r) => setUsers(r.items))
      .catch(() => setUsers([]));
  }, []);
  return users;
}

/** 上级字段的错误代码 / parent field error codes */
const PARENT_ERRORS = new Set(['not_found', 'cycle', 'too_deep']);

/**
 * 把服务端字段错误映射到 antd Form。
 * Map server field errors onto an antd Form.
 */
export function toFormErrors(details: Record<string, string[]> | undefined) {
  // 自定义字段的错误键为 custom.<字段键>，对应表单路径 ['custom', 字段键]，错误代码翻译为提示
  // custom-field errors use custom.<key>, mapped to the form path ['custom', key] with translated codes
  return Object.entries(details ?? {}).map(([name, errors]) =>
    name.startsWith('custom.')
      ? { name: ['custom', name.slice(7)], errors: errors.map((e) => t(`customFields.error.${e}` as MessageKey)) }
      : // 布局规则要求的字段（#78）显示为提示文字 / layout-rule requirements (#78) shown as text
        // 上级（客户层级 #99、区域树）的错误代码翻译为提示 / parent errors (account hierarchy #99, territory tree) translated
        { name, errors: errors.map((e) => (e === 'layout_required' ? t('layoutRules.required') : name === 'parentId' && PARENT_ERRORS.has(e) ? t(`accountHierarchy.error.${e}` as MessageKey) : e)) },
  );
}

/**
 * 页面加载时若 URL 带 ?id=，打开对应记录详情（用于全局搜索和通知跳转）；
 * 已在本页时，通知通过 yonlink:open-record 事件打开详情。
 * Open a record's detail when the URL carries ?id= on load (global search and notification links); when the page
 * is already open, notifications open the detail through the yonlink:open-record event.
 * @param open 打开详情的回调 / callback that opens the detail
 */
export function useOpenFromUrl(open: (id: string) => void): void {
  const opened = useRef(false);
  const pathname = usePathname();
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    const id = new URLSearchParams(window.location.search).get('id');
    if (id) open(id);
  }, [open]);
  useEffect(() => {
    const here = pathname.replace(/\/$/, '') || '/';
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<{ path: string; id: string }>).detail;
      if (detail?.path === here) open(detail.id);
    };
    window.addEventListener(OPEN_RECORD, onOpen);
    return () => window.removeEventListener(OPEN_RECORD, onOpen);
  }, [open, pathname]);
}

/**
 * 表格多选（用于批量操作）：列表数据变化后自动移除已不在当前页的选择。
 * Table multi-select for bulk actions; selections not on the current page are dropped when data changes.
 * @param items 当前页记录 / records on the current page
 * @param enabled 是否允许选择（按权限）/ whether selection is allowed (permission based)
 */
export function useSelection<T extends { id: string }>(items: T[], enabled: boolean) {
  const [selected, setSelected] = useState<string[]>([]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSelected((s) => {
      const keep = s.filter((id) => items.some((i) => i.id === id));
      return keep.length === s.length ? s : keep;
    });
  }, [items]);
  return {
    selected,
    clear: () => setSelected([]),
    rowSelection: enabled ? { selectedRowKeys: selected, onChange: (keys: React.Key[]) => setSelected(keys as string[]) } : undefined,
  };
}

/**
 * 受控搜索框：输入文字与已提交的搜索词分开保存，可由外部（如套用视图）同时设置。
 * Controlled search box: typed text and the submitted term are kept separately and can both be set externally
 * (e.g. when a saved view is applied).
 */
export function useSearch(initial = '') {
  const [q, setQ] = useState(initial);
  const [text, setText] = useState(initial);
  const set = useCallback((v: string) => {
    setQ(v);
    setText(v);
  }, []);
  return {
    q,
    set,
    inputProps: { value: text, onChange: (e: { target: { value: string } }) => setText(e.target.value), onSearch: set },
  };
}
