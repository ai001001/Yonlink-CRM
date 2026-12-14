/**
 * 列表列设置（#97）：按人保存列的顺序与是否显示。名称列与操作列固定显示；之后新增、设置中没有的列追加在后并显示；
 * 字段权限隐藏的列仍不显示。
 * List column settings (#97): per-user column order and visibility. The name and action columns stay; columns added
 * later and missing from the settings are appended and shown; columns hidden by field security stay hidden.
 */
'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { App, Button, Checkbox, Modal, Space, Typography, type TableColumnsType } from 'antd';
import { ArrowDownOutlined, ArrowUpOutlined, SettingOutlined } from '@ant-design/icons';
import { t } from '@/i18n';
import { api } from '@/lib/api';

type List = 'leads' | 'accounts' | 'deals';
/** 一列的设置 / one column's setting */
interface Pref {
  key: string;
  visible: boolean;
}
/** 带标识的列（antd 列的子集）/ a keyed column (subset of an antd column) */
interface KeyedColumn {
  key?: React.Key;
  title?: ReactNode;
  hidden?: boolean;
}

/** 固定显示的列 / always-shown columns */
const FIXED = new Set(['leads.name', 'accounts.name', 'deals.name', 'common.actions']);

/**
 * 按设置排列与隐藏列；没有设置时原样返回。
 * Order and hide columns by the settings; unchanged without settings.
 */
export function applyColumnPrefs<C extends KeyedColumn>(columns: C[], prefs: Pref[] | null): C[] {
  if (!prefs) return columns;
  const rank = new Map(prefs.map((p, i) => [p.key, i]));
  const shown = new Map(prefs.map((p) => [p.key, p.visible]));
  const configurable = columns.filter((c) => !FIXED.has(String(c.key)));
  const ordered = [...configurable].sort((a, b) => (rank.get(String(a.key)) ?? 1000 + configurable.indexOf(a)) - (rank.get(String(b.key)) ?? 1000 + configurable.indexOf(b)));
  const visible = ordered.map((c) => (shown.get(String(c.key)) === false ? { ...c, hidden: true } : c));
  // 名称列在前，操作列在后 / the name column first, actions last
  const head = columns.filter((c) => FIXED.has(String(c.key)) && c.key !== 'common.actions');
  const tail = columns.filter((c) => c.key === 'common.actions');
  return [...head, ...visible, ...tail];
}

/**
 * 读取列设置：apply 在渲染表格时排列列（并记住列供设置对话框使用），button 为设置按钮。
 * Load the column settings: apply orders the table's columns while rendering (remembering them for the dialog);
 * button is the settings button.
 */
export function useListColumns(list: List): { apply: <R>(columns: TableColumnsType<R>) => TableColumnsType<R>; button: ReactNode } {
  const latest = useRef<KeyedColumn[]>([]);
  const { message } = App.useApp();
  const [prefs, setPrefs] = useState<Pref[] | null>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<(Pref & { title: ReactNode })[]>([]);

  const load = useCallback(() => {
    api<{ columns: Pref[] | null }>(`/api/list-columns?list=${list}`)
      .then((r) => setPrefs(r.columns))
      .catch(() => setPrefs(null));
  }, [list]);
  useEffect(load, [load]);

  // 可设置的列（字段权限隐藏的不列出）/ configurable columns (field-security hidden ones left out)
  const configurable = () => latest.current.filter((c) => !FIXED.has(String(c.key)) && !c.hidden);
  const titleOf = (key: string) => configurable().find((c) => String(c.key) === key)?.title ?? key;
  const openSettings = () => {
    const applied = applyColumnPrefs(configurable(), prefs);
    setDraft(applied.map((c) => ({ key: String(c.key), visible: !c.hidden, title: titleOf(String(c.key)) })));
    setOpen(true);
  };
  const move = (i: number, d: -1 | 1) =>
    setDraft((list) => {
      const next = [...list];
      [next[i], next[i + d]] = [next[i + d]!, next[i]!];
      return next;
    });
  const save = async () => {
    try {
      await api('/api/list-columns', { method: 'PUT', body: { list, columns: draft.map((d) => ({ key: d.key, visible: d.visible })) } });
      message.success(t('common.saved'));
      setOpen(false);
      load();
    } catch (err) {
      message.error((err as Error).message);
    }
  };
  const reset = async () => {
    try {
      await api(`/api/list-columns?list=${list}`, { method: 'DELETE' });
      setOpen(false);
      setPrefs(null);
    } catch (err) {
      message.error((err as Error).message);
    }
  };

  const button = (
    <>
      <Button icon={<SettingOutlined />} onClick={openSettings} data-testid="column-settings">
        {t('listColumns.title')}
      </Button>
      <Modal
        title={t('listColumns.title')}
        open={open}
        onCancel={() => setOpen(false)}
        footer={[
          <Button key="reset" onClick={() => void reset()}>
            {t('listColumns.reset')}
          </Button>,
          <Button key="save" type="primary" disabled={!draft.some((d) => d.visible) && draft.length > 0} onClick={() => void save()} data-testid="column-settings-save">
            {t('common.save')}
          </Button>,
        ]}
      >
        <Typography.Paragraph type="secondary">{t('listColumns.hint')}</Typography.Paragraph>
        {draft.map((d, i) => (
          <Space key={d.key} style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
            <Checkbox checked={d.visible} onChange={(e) => setDraft((list) => list.map((x, j) => (j === i ? { ...x, visible: e.target.checked } : x)))}>
              {d.title}
            </Checkbox>
            <Space>
              <Button size="small" icon={<ArrowUpOutlined />} disabled={i === 0} aria-label={`${t('listColumns.up')} ${String(d.title)}`} onClick={() => move(i, -1)} />
              <Button size="small" icon={<ArrowDownOutlined />} disabled={i === draft.length - 1} aria-label={`${t('listColumns.down')} ${String(d.title)}`} onClick={() => move(i, 1)} />
            </Space>
          </Space>
        ))}
      </Modal>
    </>
  );
  const apply = <R,>(columns: TableColumnsType<R>): TableColumnsType<R> => {
    latest.current = columns as KeyedColumn[];
    return applyColumnPrefs(columns as KeyedColumn[], prefs) as TableColumnsType<R>;
  };
  return { apply, button };
}
