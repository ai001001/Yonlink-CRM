/**
 * 销售管道（前端）：读取组织的管道，提供阶段选项。
 * Sales pipelines on the front end: load the organization's pipelines and their stage options.
 */
'use client';

import { useEffect, useState } from 'react';
import { api } from './api';

/** 管道 / a pipeline */
export interface Pipeline {
  id: string;
  name: string;
  stages: string[];
  isDefault: boolean;
  isActive: boolean;
  position: number;
  _count?: { deals: number };
}

/**
 * 读取全部管道（默认在前）；version 变化时重新读取。
 * Load every pipeline (default first); reloads when version changes.
 */
export function usePipelines(version = 0): Pipeline[] {
  const [items, setItems] = useState<Pipeline[]>([]);
  useEffect(() => {
    api<{ items: Pipeline[] }>('/api/pipelines')
      .then((r) => setItems(r.items))
      .catch(() => setItems([]));
  }, [version]);
  return items;
}

/** 已关闭的阶段 / closed stages */
export const CLOSED_STAGES = ['CLOSED_WON', 'CLOSED_LOST'];
