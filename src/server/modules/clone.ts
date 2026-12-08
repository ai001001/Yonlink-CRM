/**
 * 复制记录（#86，对标 Zoho 的 Clone）：界面把原记录的值预填到新建表单，用户确认后按普通新建保存，字段权限、布局规则、
 * 字段依赖、验证规则与工作流照常执行。新建请求可带 clonedFrom（原记录 ID），须为当前用户可见的同类记录，写入审计；
 * 商机另可带 copyItemsFrom，在新建事务内复制原商机的产品明细（见 deals.ts）。
 * Record clone (#86, cf. Zoho Clone): the UI prefills the create form with the source's values and saves it as a
 * normal create, so field permissions, layout rules, dependencies, validation rules and workflows all apply. Create
 * requests may carry clonedFrom (the source id), which must be a visible record of the same entity and is audited;
 * deals may also carry copyItemsFrom to copy the source's line items in the same transaction (see deals.ts).
 */
import { z } from 'zod';
import type { AuthContext } from '../auth';
import { ApiError } from '../errors';
import { lookupNames, type LookupEntity } from './lookups';

/** 新建请求中的复制来源 / clone source on create requests */
export const cloneSource = { clonedFrom: z.uuid().optional() };

/**
 * 复制来源须为当前用户可见的同类记录。
 * The clone source must be a visible record of the same entity.
 * @throws ApiError 400 key not_found
 */
export async function assertCloneSource(ctx: AuthContext, entity: LookupEntity, id: string | undefined, key = 'clonedFrom'): Promise<void> {
  if (!id) return;
  const found = await lookupNames(ctx, entity, [id]);
  if (!found[id]) throw new ApiError(400, 'VALIDATION_ERROR', 'Unknown clone source', { [key]: ['not_found'] });
}
