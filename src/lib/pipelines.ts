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
/** 自定义阶段（#84，在下拉选项中启用并命名）/ custom stages (#84, enabled and named in pick lists) */
export const CUSTOM_STAGES = ['CUSTOM_1', 'CUSTOM_2', 'CUSTOM_3', 'CUSTOM_4', 'CUSTOM_5', 'CUSTOM_6'];
/** 进行中阶段（内置在前，自定义在后）/ open stages (built-in first, then custom) */
export const OPEN_DEAL_STAGES = ['QUALIFICATION', 'NEEDS_ANALYSIS', 'PROPOSAL', 'NEGOTIATION', ...CUSTOM_STAGES];
/** 全部商机阶段（与数据库枚举顺序一致）/ every deal stage (in database enum order) */
export const DEAL_STAGES = [...OPEN_DEAL_STAGES, ...CLOSED_STAGES];
