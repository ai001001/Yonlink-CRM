/**
 * 复制记录（#86）的表单预填：从原记录取出可复制的字段，名称加“（副本）”；当前用户只读或隐藏的字段不预填（新建时这些
 * 字段只能留空）；没有指派权限时不带负责人（新建记录归自己）。服务端仍按普通新建完整校验。
 * Prefill for record clones (#86): copyable fields come from the source and the name gets a copy suffix; fields that
 * are read-only or hidden for the user are left out (they must stay empty on create); without owner.assign the owner is
 * left out (the new record is the user's). The server still validates it as a normal create.
 */
import { t } from '@/i18n';
import { fieldHidden, fieldReadOnly, type FieldEntity } from './field-access';

/** 各对象可复制的标准字段 / copyable standard fields per entity */
const COPYABLE: Record<FieldEntity, readonly string[]> = {
  LEAD: ['company', 'title', 'phone', 'mobile', 'email', 'source', 'status', 'description', 'campaignId', 'emailOptOut'],
  ACCOUNT: ['industry', 'phone', 'website', 'address', 'description'],
  CONTACT: ['title', 'phone', 'email', 'emailOptOut'],
  DEAL: ['accountId', 'amount', 'currency', 'stage', 'pipelineId', 'expectedCloseDate', 'description', 'campaignId'],
};

/** 当前用户能否在新建时填写该字段 / whether the user may fill this field on create */
const writable = (entity: FieldEntity, field: string) => !fieldHidden(entity, field) && !fieldReadOnly(entity, field);

/**
 * 复制时预填到新建表单的值。
 * Values prefilled into the create form for a clone.
 * @param canAssign 当前用户能否指派负责人 / whether the user may assign owners
 */
export function cloneValues(entity: FieldEntity, record: Record<string, unknown>, canAssign: boolean): Record<string, unknown> {
  const out: Record<string, unknown> = { name: `${String(record.name ?? '')}${t('clone.nameSuffix')}`.slice(0, entity === 'LEAD' || entity === 'CONTACT' ? 100 : 200) };
  for (const f of COPYABLE[entity]) if (f in record && record[f] !== undefined && writable(entity, f)) out[f] = record[f];
  // 已转化只能由转化流程设置 / CONVERTED is only set by the conversion flow
  if (entity === 'LEAD' && out.status === 'CONVERTED') out.status = 'NEW';
  if (canAssign && record.ownerId) out.ownerId = record.ownerId;
  const custom = (record.custom && typeof record.custom === 'object' ? record.custom : {}) as Record<string, unknown>;
  out.custom = Object.fromEntries(Object.entries(custom).filter(([k]) => writable(entity, `custom.${k}`)));
  return out;
}
