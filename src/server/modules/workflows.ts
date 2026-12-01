/**
 * 工作流规则（对标 Zoho Workflow Rules）：线索、商机新建或编辑时，按触发时机与条件自动执行动作。
 * - 触发时机：新建时、编辑时（有字段变化）、新建或编辑时、指定字段变化时（线索：状态、来源、负责人、市场活动；
 *   商机：阶段、金额、币种、负责人、预计成交日）。
 *   另有两种定时触发：相对日期（创建日或预计成交日之前/之后 N 天）、连续 N 天无跟进，由定时任务执行（见 workflow-schedule.ts）。
 * - 条件（最多 5 条，全部满足，按记录写入后的值判断）：枚举等于/不等于；文本等于、包含、开头是、结尾是、为空、不为空；
 *   数字（金额、评分）不小于/不大于；负责人、市场活动等于、为空、不为空。
 * - 动作（1–5 个，按顺序执行）：更新字段（线索状态、来源；商机阶段）、指派负责人、创建任务（关联记录，N 天后到期，
 *   分配给记录负责人或指定用户）、站内通知（记录负责人或指定用户）、加标签、调用 Webhook（写入投递队列，异步发送）。
 * - 执行：在触发写入的同一事务内、按规则创建顺序依次执行；后面的规则看到前面规则的改动。工作流做出的改动不会再触发工作流
 *   （防止循环）。动作以系统身份执行，不受触发人权限限制；目标用户已停用、标签已删除、已转化线索改状态等情况跳过该动作
 *   并在审计中注明，不影响触发的写入。每次执行写一条 workflow.run 审计，字段更新与指派另在记录上写审计。
 * - 维护：所有用户可查看；新建、修改、启停、删除需 workflow.manage（管理员、经理）并写审计。每个组织最多 100 条规则。
 * - 触发来源：线索、商机的新建与编辑（含批量操作、看板拖动）以及网页表单生成的线索；导入、线索转化生成的商机不触发。
 * Workflow rules (cf. Zoho Workflow Rules): when a lead or deal is created or edited, run actions automatically by
 * trigger and conditions. Triggers: create, edit (some field changed), create or edit, or a given field changes.
 * Up to 5 conditions (all must hold, on the written values). 1–5 actions in order: field update, assign owner, create
 * task, in-app notification, add tag. Runs inside the triggering transaction in rule creation order; later rules see
 * earlier changes; changes made by workflows never trigger workflows. Actions run as the system; unusable targets
 * (inactive users, deleted tags, status of converted leads) are skipped and noted in the audit without failing the
 * write. Each run writes a workflow.run audit entry; field updates and assignments are also audited on the record.
 * Everyone can read rules; maintenance needs workflow.manage (admins, managers) and is audited; at most 100 rules per
 * organization. Fired by lead/deal create and edit (bulk and board included) and web-form leads; imports and deals
 * created by lead conversion do not fire.
 *
 * 客户与服务工单（#60c）：同样支持新建、编辑、字段变化（客户：行业、负责人、区域；工单：状态、优先级、负责人）与相对日期
 * （客户创建日；工单处理期限或创建日）；无跟进只用于客户。动作：更新字段（客户行业；工单状态（新建、处理中、等待客户）与优先级）、
 * 指派负责人、创建任务（工单的任务关联工单所属客户）、通知、Webhook；加标签只用于客户。触发来源为客户、工单的新建与编辑。
 * Accounts and tickets (#60c): create, edit, field change (account industry, owner, territory; ticket status,
 * priority, owner) and relative dates (account creation; ticket due time or creation); inactivity for accounts only.
 * Actions: field update (account industry; ticket status among open/in progress/waiting and priority), assign owner,
 * create task (a ticket's task links to its account), notify, webhook; tags for accounts only. Fired by account and
 * ticket create and edit.
 *
 * 自定义模块（#75b）：规则指定一个模块（之后不可改）。条件可用名称、负责人、关联客户与模块中启用的字段（文本类、数字、日期、
 * 下拉、复选框）；字段变化可用负责人、关联客户与模块字段；相对日期可用创建日与模块的日期字段；不支持无跟进。动作：更新字段
 * （模块的下拉与复选框字段）、指派负责人、创建任务（有关联客户时关联该客户）、通知（指向模块记录）、Webhook（不含文本类
 * 字段）；不支持加标签。规则引用的字段停用或删除后，条件不成立或该动作跳过。模块停用后规则不再执行。触发来源为模块记录的
 * 新建与编辑。
 * Custom modules (#75b): a rule names one module (fixed afterwards). Conditions use the name, owner, related account
 * and the module's active fields (text-like, number, date, picklist, checkbox); field changes use owner, account and
 * module fields; relative dates use creation and the module's date fields; no inactivity. Actions: field update (the
 * module's picklist and checkbox fields), assign owner, create task (linked to the related account when present),
 * notify (pointing at the record), webhook (text-like fields excluded); no tags. A field referenced by a rule that is
 * later deactivated or deleted makes its condition fail or its action skip. Rules stop once the module is inactive.
 * Fired by custom record create and edit.
 */
import { z } from 'zod';
import { Prisma } from '@/generated/prisma/client';
import { DealStage, LeadStatus, NotificationType, TicketChannel, TicketPriority, TicketStatus, TicketType, WorkflowEntity, WorkflowTrigger } from '@/generated/prisma/enums';
import { audit, by } from '../audit';
import type { AuthContext } from '../auth';
import { prisma } from '../db';
import { ApiError, notFound } from '../errors';
import { requirePermission } from '../permissions';
import { requiredText, type Page } from '../validation';
import { assertKnownOptions, PICKLIST_CODE, type OptionRef } from './picklists';
import { CURRENCIES, INDUSTRIES, LEAD_SOURCES } from './dictionaries';
import { enqueueDelivery } from './webhooks';
import { activeBlueprint, BLUEPRINT_FIELD } from './blueprint-rules';

/** 每组织最多规则数 / max rules per organization */
export const MAX_WORKFLOWS = 100;

/** 字段类型 / field type */
export type FieldType = 'enum' | 'text' | 'number' | 'id' | 'date';
/** 条件字段定义 / condition field definition */
export interface FieldDef {
  type: FieldType;
  values?: readonly string[];
  /** 可扩展的下拉字段（线索来源、行业）：另接受管理员新增的选项代码 / extensible picklists (lead source, industry) also accept admin-added option codes */
  extensible?: boolean;
}

/** 可作为条件的字段 / condition fields per entity */
export const CONDITION_FIELDS: Record<WorkflowEntity, Record<string, FieldDef>> = {
  LEAD: {
    status: { type: 'enum', values: Object.values(LeadStatus) },
    source: { type: 'enum', values: LEAD_SOURCES, extensible: true },
    name: { type: 'text' },
    company: { type: 'text' },
    title: { type: 'text' },
    email: { type: 'text' },
    phone: { type: 'text' },
    description: { type: 'text' },
    score: { type: 'number' },
    ownerId: { type: 'id' },
    campaignId: { type: 'id' },
  },
  DEAL: {
    stage: { type: 'enum', values: Object.values(DealStage) },
    currency: { type: 'enum', values: CURRENCIES },
    name: { type: 'text' },
    description: { type: 'text' },
    amount: { type: 'number' },
    score: { type: 'number' },
    ownerId: { type: 'id' },
    campaignId: { type: 'id' },
  },
  ACCOUNT: {
    industry: { type: 'enum', values: INDUSTRIES, extensible: true },
    name: { type: 'text' },
    phone: { type: 'text' },
    website: { type: 'text' },
    address: { type: 'text' },
    description: { type: 'text' },
    score: { type: 'number' },
    ownerId: { type: 'id' },
    territoryId: { type: 'id' },
  },
  TICKET: {
    status: { type: 'enum', values: Object.values(TicketStatus) },
    priority: { type: 'enum', values: Object.values(TicketPriority) },
    type: { type: 'enum', values: Object.values(TicketType) },
    channel: { type: 'enum', values: Object.values(TicketChannel) },
    subject: { type: 'text' },
    description: { type: 'text' },
    ownerId: { type: 'id' },
    accountId: { type: 'id' },
  },
  // 自定义模块的基础字段；模块字段见 moduleCatalog / base fields of custom modules; module fields come from moduleCatalog
  CUSTOM: {
    name: { type: 'text' },
    ownerId: { type: 'id' },
    accountId: { type: 'id' },
  },
};

/** 可作为“指定字段变化”触发的字段 / fields usable for FIELD_CHANGE */
export const TRIGGER_FIELDS: Record<WorkflowEntity, readonly string[]> = {
  LEAD: ['status', 'source', 'ownerId', 'campaignId'],
  DEAL: ['stage', 'amount', 'currency', 'ownerId', 'expectedCloseDate'],
  ACCOUNT: ['industry', 'ownerId', 'territoryId'],
  TICKET: ['status', 'priority', 'ownerId'],
  CUSTOM: ['ownerId', 'accountId'],
};

/** 可作为“相对日期”触发的日期字段 / date fields usable for DATE_RELATIVE */
export const DATE_FIELDS: Record<WorkflowEntity, readonly string[]> = { LEAD: ['createdAt'], DEAL: ['expectedCloseDate', 'createdAt'], ACCOUNT: ['createdAt'], TICKET: ['dueAt', 'createdAt'], CUSTOM: ['createdAt'] };

/** 编辑时比较的字段 / fields compared for "edit" */
const TRACKED: Record<WorkflowEntity, readonly string[]> = {
  LEAD: ['name', 'company', 'title', 'phone', 'mobile', 'email', 'source', 'status', 'description', 'ownerId', 'campaignId'],
  DEAL: ['name', 'accountId', 'amount', 'currency', 'stage', 'expectedCloseDate', 'description', 'ownerId', 'campaignId'],
  ACCOUNT: ['name', 'industry', 'phone', 'website', 'address', 'description', 'ownerId', 'territoryId'],
  TICKET: ['subject', 'description', 'status', 'priority', 'type', 'ownerId', 'dueAt', 'accountId', 'contactId', 'resolution'],
  // 另比较全部模块字段（见 fires）/ module fields are compared too (see fires)
  CUSTOM: ['name', 'ownerId', 'accountId'],
};

/** 可由动作更新的字段与取值 / fields an action may update, with allowed values */
export const UPDATE_FIELDS: Record<WorkflowEntity, Record<string, readonly string[]>> = {
  LEAD: { status: Object.values(LeadStatus).filter((s) => s !== LeadStatus.CONVERTED), source: LEAD_SOURCES },
  DEAL: { stage: Object.values(DealStage) },
  ACCOUNT: { industry: INDUSTRIES },
  // 已解决、已关闭需要处理结果，不能由工作流设置 / resolved and closed need a resolution, so workflows cannot set them
  TICKET: { status: [TicketStatus.OPEN, TicketStatus.IN_PROGRESS, TicketStatus.WAITING_CUSTOMER], priority: Object.values(TicketPriority) },
  // 模块的下拉与复选框字段见 moduleCatalog / the module's picklist and checkbox fields come from moduleCatalog
  CUSTOM: {},
};

/** 自定义模块字段在规则中的前缀 / prefix of custom module fields in rules */
export const CUSTOM_PREFIX = 'custom.';
/** 复选框的取值 / checkbox values */
const CHECKBOX_VALUES = ['true', 'false'] as const;

/** 规则可用的字段目录 / the field catalogue a rule may use */
export interface WorkflowCatalog {
  conditions: Record<string, FieldDef>;
  triggers: readonly string[];
  dates: readonly string[];
  updates: Record<string, readonly string[]>;
  /** Webhook 负载可含的模块字段（不含文本类）/ module fields allowed in webhook payloads (no text-like fields) */
  webhook: readonly string[];
}

/** 内置对象的目录 / the catalogue of a built-in entity */
const builtinCatalog = (entity: WorkflowEntity): WorkflowCatalog => ({ conditions: CONDITION_FIELDS[entity], triggers: TRIGGER_FIELDS[entity], dates: DATE_FIELDS[entity], updates: UPDATE_FIELDS[entity], webhook: [] });

/**
 * 自定义模块的目录：基础字段加模块中启用的字段（按类型映射）；模块不存在或已停用时为 null。
 * A custom module's catalogue: base fields plus its active fields (mapped by type); null for an unknown or inactive
 * module.
 */
export async function moduleCatalog(db: Prisma.TransactionClient | typeof prisma, organizationId: string, moduleId: string): Promise<WorkflowCatalog | null> {
  const mod = await db.customModule.findFirst({ where: { id: moduleId, organizationId, isActive: true }, select: { fields: { where: { isActive: true }, orderBy: { position: 'asc' }, select: { key: true, type: true, options: true } } } });
  if (!mod) return null;
  const conditions: Record<string, FieldDef> = { ...CONDITION_FIELDS.CUSTOM };
  const triggers: string[] = [...TRIGGER_FIELDS.CUSTOM];
  const dates: string[] = [...DATE_FIELDS.CUSTOM];
  const updates: Record<string, readonly string[]> = {};
  const webhook: string[] = [];
  for (const f of mod.fields) {
    const key = CUSTOM_PREFIX + f.key;
    triggers.push(key);
    if (f.type === 'NUMBER') conditions[key] = { type: 'number' };
    else if (f.type === 'DATE') {
      conditions[key] = { type: 'date' };
      dates.push(key);
    } else if (f.type === 'PICKLIST') {
      const values = (f.options as string[]) ?? [];
      conditions[key] = { type: 'enum', values };
      updates[key] = values;
    } else if (f.type === 'CHECKBOX') {
      conditions[key] = { type: 'enum', values: CHECKBOX_VALUES };
      updates[key] = CHECKBOX_VALUES;
    } else conditions[key] = { type: 'text' };
    if (f.type === 'NUMBER' || f.type === 'DATE' || f.type === 'PICKLIST' || f.type === 'CHECKBOX') webhook.push(key);
  }
  return { conditions, triggers, dates, updates, webhook };
}

/**
 * 把模块记录的字段值展开为 custom.<键>（工作流事件与条件使用）。
 * Flatten a custom record's values into custom.<key> entries (for workflow events and conditions).
 */
export function flattenCustomRecord<R extends { values: Prisma.JsonValue }>(r: R): R & Record<string, unknown> {
  const values = (r.values ?? {}) as Record<string, unknown>;
  return { ...r, ...Object.fromEntries(Object.entries(values).map(([k, v]) => [CUSTOM_PREFIX + k, v])) };
}

/** 可设为自定义选项的更新字段 / update fields that accept custom options */
const EXTENSIBLE_UPDATES = new Set(['source', 'industry']);

/**
 * 动作可否把字段更新为该值：内置值，或线索来源与行业的自定义选项代码（是否存在另由 assertKnownOptions 检查）。
 * Whether an action may set the field to the value: a built-in value, or a custom option code for lead source and
 * industry (existence is checked separately by assertKnownOptions).
 */
export function allowedUpdateValue(entity: WorkflowEntity, field: string, value: string): boolean {
  const values = UPDATE_FIELDS[entity][field];
  if (!values) return false;
  return values.includes(value) || (EXTENSIBLE_UPDATES.has(field) && PICKLIST_CODE.test(value));
}

/**
 * 规则引用的线索来源与行业（条件与更新动作），用于检查是否为本组织的选项。
 * Lead sources and industries a rule references (conditions and update actions), to check against the organization.
 */
export function optionRefs(conditions: { field: string; value?: string | null }[] | undefined, actions: { type: string; field?: string; value?: string }[] | undefined, prefix = 'conditions'): OptionRef[] {
  return [
    ...(conditions ?? []).flatMap((c, i) => (c.value ? [{ field: c.field, value: c.value, key: `${prefix}.${i}.value` }] : [])),
    ...(actions ?? []).flatMap((a, i) => (a.type === 'UPDATE_FIELD' && a.field && a.value ? [{ field: a.field, value: a.value, key: `actions.${i}.value` }] : [])),
  ];
}

/** 动作关联的记录（通知与审计）/ the record an action points at (notifications and audits) */
const TARGET: Record<WorkflowEntity, (r: Record<string, unknown> & { id: string }) => Record<string, string>> = {
  LEAD: (r) => ({ leadId: r.id }),
  DEAL: (r) => ({ dealId: r.id }),
  ACCOUNT: (r) => ({ accountId: r.id }),
  TICKET: (r) => ({ ticketId: r.id }),
  CUSTOM: (r) => ({ customRecordId: r.id }),
};
/** 任务关联的记录（跟进没有工单字段，工单的任务关联其客户）/ what a task links to (activities have no ticket link, so a ticket's task links to its account) */
const TASK_TARGET: Record<WorkflowEntity, (r: Record<string, unknown> & { id: string }) => Record<string, string>> = {
  ...TARGET,
  TICKET: (r) => ({ accountId: String(r.accountId) }),
  // 跟进没有模块记录字段：有关联客户时关联客户 / activities have no custom record link: link the related account when present
  CUSTOM: (r): Record<string, string> => (r.accountId ? { accountId: String(r.accountId) } : {}),
};
/** 审计对象类型 / audit entity type */
const AUDIT_ENTITY = { LEAD: 'lead', DEAL: 'deal', ACCOUNT: 'account', TICKET: 'ticket', CUSTOM: 'customrecord' } as const satisfies Record<WorkflowEntity, string>;

/** 更新触发记录的字段（工单改回未完成状态时清除解决时间）/ update the record (a ticket back to an open status clears its resolved time) */
function updateRecord(tx: Prisma.TransactionClient, entity: WorkflowEntity, id: string, data: Record<string, unknown>) {
  switch (entity) {
    case WorkflowEntity.LEAD:
      return tx.lead.update({ where: { id }, data });
    case WorkflowEntity.DEAL:
      return tx.deal.update({ where: { id }, data });
    case WorkflowEntity.ACCOUNT:
      return tx.account.update({ where: { id }, data });
    case WorkflowEntity.TICKET:
      return tx.ticket.update({ where: { id }, data: 'status' in data ? { ...data, resolvedAt: null } : data });
    case WorkflowEntity.CUSTOM: {
      // 模块字段写入 values（复选框存为布尔），其余为普通列；原子合并，不覆盖其他字段 / module fields merge into values atomically
      const plain = Object.fromEntries(Object.entries(data).filter(([k]) => !k.startsWith(CUSTOM_PREFIX)));
      const custom = Object.fromEntries(
        Object.entries(data)
          .filter(([k]) => k.startsWith(CUSTOM_PREFIX))
          .map(([k, v]) => [k.slice(CUSTOM_PREFIX.length), v === 'true' ? true : v === 'false' ? false : v]),
      );
      return (async () => {
        if (Object.keys(custom).length) await tx.$executeRaw`UPDATE custom_records SET "values" = "values" || ${JSON.stringify(custom)}::jsonb, updated_at = now() WHERE id = ${id}::uuid`;
        if (Object.keys(plain).length) await tx.customRecord.update({ where: { id }, data: plain });
      })();
    }
  }
}

const OPS: Record<FieldType, readonly string[]> = {
  enum: ['EQUALS', 'NOT_EQUALS'],
  text: ['EQUALS', 'CONTAINS', 'STARTS_WITH', 'ENDS_WITH', 'IS_EMPTY', 'NOT_EMPTY'],
  number: ['GTE', 'LTE'],
  date: ['IS_EMPTY', 'NOT_EMPTY', 'GTE', 'LTE'],
  id: ['EQUALS', 'IS_EMPTY', 'NOT_EMPTY'],
};
const NO_VALUE = new Set(['IS_EMPTY', 'NOT_EMPTY']);

export const conditionSchema = z.strictObject({ field: z.string().max(30), op: z.string().max(20), value: z.string().trim().max(200).optional() });
export type Condition = z.infer<typeof conditionSchema>;

const actionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('UPDATE_FIELD'), field: z.string().max(30), value: z.string().max(30) }),
  z.strictObject({ type: z.literal('ASSIGN_OWNER'), userId: z.uuid() }),
  z.strictObject({ type: z.literal('CREATE_TASK'), subject: requiredText(200), dueInDays: z.number().int().min(0).max(365), assignTo: z.union([z.literal('OWNER'), z.uuid()]) }),
  z.strictObject({ type: z.literal('NOTIFY'), recipient: z.union([z.literal('OWNER'), z.uuid()]), message: requiredText(150) }),
  z.strictObject({ type: z.literal('ADD_TAG'), tagId: z.uuid() }),
  z.strictObject({ type: z.literal('WEBHOOK'), webhookId: z.uuid() }),
]);
export type Action = z.infer<typeof actionSchema>;

const ruleFields = {
  name: requiredText(100),
  entity: z.enum(WorkflowEntity),
  /** 自定义模块（对象为 CUSTOM 时必填）/ the custom module (required for CUSTOM) */
  moduleId: z.uuid().nullish().transform((v) => v ?? null),
  trigger: z.enum(WorkflowTrigger),
  triggerField: z.string().max(30).nullish().transform((v) => v ?? null),
  triggerDays: z.number().int().min(-365).max(365).nullish().transform((v) => v ?? null),
  conditions: z.array(conditionSchema).max(5).default([]),
  actions: z.array(actionSchema).min(1).max(5),
  isActive: z.boolean().default(true),
};

/**
 * 校验单个条件：字段、比较方式、取值须属于字段定义（验证规则也使用）。
 * Validate one condition against the field definitions (also used by validation rules).
 * @param report 报告问题（子路径、代码）/ report an issue (sub-path, code)
 */
export function checkCondition(fields: Record<string, FieldDef>, c: Condition, report: (field: 'field' | 'op' | 'value', message: string) => void): void {
  const def = fields[c.field];
  if (!def) return report('field', 'invalid_field');
  if (!OPS[def.type].includes(c.op)) return report('op', 'invalid_op');
  if (NO_VALUE.has(c.op)) {
    if (c.value) report('value', 'not_allowed');
    return;
  }
  const value = c.value ?? '';
  if (!value) return report('value', 'required');
  if (def.type === 'enum' && !def.values!.includes(value) && !(def.extensible && PICKLIST_CODE.test(value))) report('value', 'invalid_value');
  if (def.type === 'number' && !/^-?\d{1,16}(\.\d{1,2})?$/.test(value)) report('value', 'invalid_number');
  if (def.type === 'id' && !z.uuid().safeParse(value).success) report('value', 'invalid_id');
  if (def.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) report('value', 'invalid_date');
}

/**
 * 按对象校验触发字段、条件与动作（字段、比较方式与取值必须属于该对象的固定集合）。
 * Validate trigger field, conditions and actions per entity (fields, operators and values from fixed sets).
 */
type RuleShape = { entity: WorkflowEntity; moduleId: string | null; trigger: WorkflowTrigger; triggerField: string | null; triggerDays: number | null; conditions: Condition[]; actions: Action[] };

function checkRule(v: RuleShape, ctx: z.RefinementCtx) {
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
  if (v.entity === WorkflowEntity.CUSTOM) {
    // 模块字段在服务中按模块复核（见 assertModuleRule）/ module fields are re-checked per module in the service (see assertModuleRule)
    if (!v.moduleId) issue(['moduleId'], 'required');
    checkStatic(v, issue);
    return;
  }
  if (v.moduleId) issue(['moduleId'], 'not_allowed');
  checkRuleWith(v, builtinCatalog(v.entity), issue);
}

/**
 * 与字段无关的规则限制：天数；工单与自定义模块不能用无跟进；工单与自定义模块没有标签。
 * Field-independent limits: days; no inactivity for tickets and custom modules; no tags for tickets and custom modules.
 */
function checkStatic(v: RuleShape, issue: (path: (string | number)[], message: string) => void): void {
  if ((v.trigger === WorkflowTrigger.FIELD_CHANGE || v.trigger === WorkflowTrigger.DATE_RELATIVE) && !v.triggerField) issue(['triggerField'], 'invalid_field');
  if (v.trigger !== WorkflowTrigger.FIELD_CHANGE && v.trigger !== WorkflowTrigger.DATE_RELATIVE && v.triggerField) issue(['triggerField'], 'not_allowed');
  if (v.trigger === WorkflowTrigger.DATE_RELATIVE) {
    if (v.triggerDays === null) issue(['triggerDays'], 'required');
  } else if (v.trigger === WorkflowTrigger.INACTIVITY) {
    if (v.triggerDays === null || v.triggerDays < 1) issue(['triggerDays'], 'invalid_days');
  } else if (v.triggerDays !== null) issue(['triggerDays'], 'not_allowed');
  const noActivities = v.entity === WorkflowEntity.TICKET || v.entity === WorkflowEntity.CUSTOM;
  if (noActivities && v.trigger === WorkflowTrigger.INACTIVITY) issue(['trigger'], 'not_allowed');
  v.actions.forEach((a, i) => {
    if (a.type === 'ADD_TAG' && noActivities) issue(['actions', i, 'type'], 'not_allowed');
  });
}

/**
 * 按字段目录校验触发字段、条件与更新动作（内置对象在请求校验时，自定义模块在服务中按模块执行）。
 * Validate trigger field, conditions and update actions against a catalogue (built-ins during request validation,
 * custom modules in the service per module).
 */
function checkRuleWith(v: RuleShape, cat: WorkflowCatalog, issue: (path: (string | number)[], message: string) => void): void {
  if (v.trigger === WorkflowTrigger.FIELD_CHANGE) {
    if (!v.triggerField || !cat.triggers.includes(v.triggerField)) issue(['triggerField'], 'invalid_field');
  } else if (v.trigger === WorkflowTrigger.DATE_RELATIVE) {
    if (!v.triggerField || !cat.dates.includes(v.triggerField)) issue(['triggerField'], 'invalid_field');
  } else if (v.triggerField) issue(['triggerField'], 'not_allowed');
  // 天数：相对日期必填（−365–365），无跟进必填（1–365），其他不能填 / days: required for relative dates and inactivity only
  if (v.trigger === WorkflowTrigger.DATE_RELATIVE) {
    if (v.triggerDays === null) issue(['triggerDays'], 'required');
  } else if (v.trigger === WorkflowTrigger.INACTIVITY) {
    if (v.triggerDays === null || v.triggerDays < 1) issue(['triggerDays'], 'invalid_days');
  } else if (v.triggerDays !== null) issue(['triggerDays'], 'not_allowed');
  // 服务工单没有跟进记录：不能用“无跟进”；工单没有标签 / tickets have no activities (no inactivity) and no tags
  if (v.entity === WorkflowEntity.TICKET && v.trigger === WorkflowTrigger.INACTIVITY) issue(['trigger'], 'not_allowed');
  v.conditions.forEach((c, i) => checkCondition(cat.conditions, c, (field, message) => issue(['conditions', i, field], message)));
  v.actions.forEach((a, i) => {
    if (a.type === 'UPDATE_FIELD') {
      if (!cat.updates[a.field]) issue(['actions', i, 'field'], 'invalid_field');
      else if (v.entity === WorkflowEntity.CUSTOM ? !cat.updates[a.field]!.includes(a.value) : !allowedUpdateValue(v.entity, a.field, a.value)) issue(['actions', i, 'value'], 'invalid_value');
    }
    if (a.type === 'ADD_TAG' && v.entity === WorkflowEntity.TICKET) issue(['actions', i, 'type'], 'not_allowed');
  });
}

/**
 * 自定义模块规则：模块须为本组织启用的模块，并按模块字段复核触发字段、条件与更新动作。
 * Custom module rules: the module must be an active module of the organization; trigger field, conditions and update
 * actions are re-checked against its fields.
 * @throws ApiError 404 模块不存在或已停用 / unknown or inactive module；400 字段错误 / field errors
 */
async function assertModuleRule(ctx: AuthContext, v: RuleShape): Promise<void> {
  const cat = await moduleCatalog(prisma, ctx.organizationId, v.moduleId!);
  if (!cat) throw new ApiError(404, 'NOT_FOUND', 'Unknown or inactive module', { moduleId: ['not_found'] });
  const errors: Record<string, string[]> = {};
  checkRuleWith(v, cat, (path, message) => void (errors[path.join('.')] ??= []).push(message));
  if (Object.keys(errors).length) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid workflow rule', errors);
}

/** 新建规则 / create a rule */
export const workflowCreateSchema = z.strictObject(ruleFields).superRefine(checkRule);
/** 修改规则（整体替换可编辑字段；对象不可改）/ update a rule (replaces editable fields; the entity cannot change) */
export const workflowUpdateSchema = z
  .strictObject({
    name: requiredText(100),
    entity: z.enum(WorkflowEntity),
    moduleId: z.uuid().nullable(),
    trigger: z.enum(WorkflowTrigger),
    triggerField: z.string().max(30).nullable(),
    triggerDays: z.number().int().min(-365).max(365).nullable(),
    conditions: z.array(conditionSchema).max(5),
    actions: z.array(actionSchema).min(1).max(5),
    isActive: z.boolean(),
  })
  .partial()
  .superRefine((v, ctx) => {
    if (v.isActive !== undefined && Object.keys(v).length === 1) return; // 只启停 / toggle only
    if (!v.entity || !v.trigger || !v.actions) {
      ctx.addIssue({ code: 'custom', path: ['entity'], message: 'entity_trigger_actions_required' });
      return;
    }
    checkRule({ entity: v.entity, moduleId: v.moduleId ?? null, trigger: v.trigger, triggerField: v.triggerField ?? null, triggerDays: v.triggerDays ?? null, conditions: v.conditions ?? [], actions: v.actions }, ctx);
  });
/** 列表查询 / list query */
export const workflowListSchema = z.strictObject({
  entity: z.enum(WorkflowEntity).optional(),
  moduleId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

const select = {
  id: true,
  name: true,
  entity: true,
  moduleId: true,
  module: { select: { id: true, name: true } },
  trigger: true,
  triggerField: true,
  triggerDays: true,
  conditions: true,
  actions: true,
  isActive: true,
  runCount: true,
  lastRunAt: true,
  createdAt: true,
  updatedAt: true,
  createdBy: { select: { id: true, name: true } },
} satisfies Prisma.WorkflowRuleSelect;

/** 审计快照 / audit snapshot */
const snap = (r: { name: string; entity: string; moduleId: string | null; trigger: string; triggerField: string | null; triggerDays: number | null; conditions: unknown; actions: unknown; isActive: boolean }) => ({
  name: r.name,
  entity: r.entity,
  moduleId: r.moduleId,
  trigger: r.trigger,
  triggerField: r.triggerField,
  triggerDays: r.triggerDays,
  conditions: r.conditions,
  actions: r.actions,
  isActive: r.isActive,
});

/** 名称重复 / duplicate name */
function nameTaken(err: unknown): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ApiError(409, 'CONFLICT', 'Workflow name already exists', { name: ['taken'] });
  throw err;
}

/**
 * 动作引用的用户须为本组织启用用户、标签须属于本组织。
 * Users referenced by actions must be active members; tags must belong to the organization.
 */
async function checkRefs(ctx: AuthContext, actions: Action[]): Promise<void> {
  const userIds = new Set<string>();
  const tagIds = new Set<string>();
  const webhookIds = new Set<string>();
  for (const a of actions) {
    if (a.type === 'WEBHOOK') webhookIds.add(a.webhookId);
    if (a.type === 'ASSIGN_OWNER') userIds.add(a.userId);
    if (a.type === 'CREATE_TASK' && a.assignTo !== 'OWNER') userIds.add(a.assignTo);
    if (a.type === 'NOTIFY' && a.recipient !== 'OWNER') userIds.add(a.recipient);
    if (a.type === 'ADD_TAG') tagIds.add(a.tagId);
  }
  const [users, tags, webhooks] = await Promise.all([
    prisma.user.count({ where: { organizationId: ctx.organizationId, isActive: true, id: { in: [...userIds] } } }),
    prisma.tag.count({ where: { organizationId: ctx.organizationId, id: { in: [...tagIds] } } }),
    prisma.webhook.count({ where: { organizationId: ctx.organizationId, id: { in: [...webhookIds] } } }),
  ]);
  const details: Record<string, string[]> = {};
  if (users !== userIds.size) details.actions = ['user_not_found'];
  if (tags !== tagIds.size) details.actions = [...(details.actions ?? []), 'tag_not_found'];
  if (webhooks !== webhookIds.size) details.actions = [...(details.actions ?? []), 'webhook_not_found'];
  if (Object.keys(details).length) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid workflow actions', details);
}

/**
 * 规则列表（按对象筛选，最新在前）。
 * List rules (optionally by entity, newest first).
 */
export async function listWorkflows(ctx: AuthContext, query: z.infer<typeof workflowListSchema>): Promise<Page<unknown>> {
  const where: Prisma.WorkflowRuleWhereInput = { organizationId: ctx.organizationId, entity: query.entity, moduleId: query.moduleId };
  const [items, total] = await prisma.$transaction([
    prisma.workflowRule.findMany({ where, select, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
    prisma.workflowRule.count({ where }),
  ]);
  return { items, total, page: query.page, pageSize: query.pageSize };
}

/**
 * 新建规则。
 * Create a rule.
 */
export async function createWorkflow(ctx: AuthContext, input: z.infer<typeof workflowCreateSchema>) {
  requirePermission(ctx, 'workflow.manage');
  if (input.entity === WorkflowEntity.CUSTOM) await assertModuleRule(ctx, input);
  await checkRefs(ctx, input.actions);
  await assertKnownOptions(ctx.organizationId, optionRefs(input.conditions, input.actions));
  try {
    return await prisma.$transaction(async (tx) => {
      // 每组织上限：同一组织的新建串行判断 / per-organization cap, checked under a lock
      await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtextextended(${`workflow:${ctx.organizationId}`}, 0))`;
      if ((await tx.workflowRule.count({ where: { organizationId: ctx.organizationId } })) >= MAX_WORKFLOWS) {
        throw new ApiError(409, 'CONFLICT', 'Too many workflow rules', { name: ['limit_reached'] });
      }
      const rule = await tx.workflowRule.create({ data: { ...input, organizationId: ctx.organizationId, createdById: ctx.userId }, select });
      await audit(tx, { ...by(ctx), action: 'workflow.create', entityType: 'workflow', entityId: rule.id, changes: { after: snap(rule) } });
      return rule;
    });
  } catch (err) {
    nameTaken(err);
  }
}

/**
 * 修改规则（含只启停）。
 * Update a rule (including toggling only).
 */
export async function updateWorkflow(ctx: AuthContext, id: string, input: z.infer<typeof workflowUpdateSchema>) {
  requirePermission(ctx, 'workflow.manage');
  const current = await prisma.workflowRule.findFirst({ where: { id, organizationId: ctx.organizationId }, select });
  if (!current) throw notFound();
  if (input.entity && (input.entity !== current.entity || (input.moduleId ?? null) !== current.moduleId)) throw new ApiError(400, 'VALIDATION_ERROR', 'Entity cannot change', { entity: ['immutable'] });
  if (input.entity === WorkflowEntity.CUSTOM && input.trigger && input.actions) {
    await assertModuleRule(ctx, { entity: input.entity, moduleId: current.moduleId, trigger: input.trigger, triggerField: input.triggerField ?? null, triggerDays: input.triggerDays ?? null, conditions: input.conditions ?? [], actions: input.actions });
  }
  if (input.actions) await checkRefs(ctx, input.actions);
  await assertKnownOptions(ctx.organizationId, optionRefs(input.conditions, input.actions));
  const { entity: _entity, moduleId: _moduleId, ...data } = input;
  void _entity;
  void _moduleId;
  try {
    return await prisma.$transaction(async (tx) => {
      const rule = await tx.workflowRule.update({ where: { id }, data: { ...data, triggerField: input.trigger ? (input.triggerField ?? null) : undefined, triggerDays: input.trigger ? (input.triggerDays ?? null) : undefined }, select });
      const before = snap(current);
      const after = snap(rule);
      const fields = Object.fromEntries(
        (Object.keys(after) as (keyof typeof after)[]).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k])).map((k) => [k, [before[k], after[k]]]),
      );
      if (Object.keys(fields).length) await audit(tx, { ...by(ctx), action: 'workflow.update', entityType: 'workflow', entityId: id, changes: { fields } });
      return rule;
    });
  } catch (err) {
    nameTaken(err);
  }
}

/**
 * 删除规则（已执行的动作结果保留）。
 * Delete a rule (results of past runs stay).
 */
export async function deleteWorkflow(ctx: AuthContext, id: string): Promise<void> {
  requirePermission(ctx, 'workflow.manage');
  const current = await prisma.workflowRule.findFirst({ where: { id, organizationId: ctx.organizationId }, select });
  if (!current) throw notFound();
  await prisma.$transaction(async (tx) => {
    await tx.workflowRule.delete({ where: { id } });
    await audit(tx, { ...by(ctx), action: 'workflow.delete', entityType: 'workflow', entityId: id, changes: { before: { ...snap(current), runCount: current.runCount } } });
  });
}

// ---------------------------------------------------------------------------
// 执行 / execution

/** 触发事件 / a triggering event */
export interface WorkflowEvent {
  entity: WorkflowEntity;
  /** 写入前的记录；新建时为 null / the record before the write; null on create */
  before: Record<string, unknown> | null;
  /** 写入后的记录 / the record after the write */
  after: Record<string, unknown> & { id: string; organizationId: string; name: string; ownerId: string | null };
  /** 触发人（网页表单等系统写入为 null）/ the actor (null for system writes such as web forms) */
  actorId: string | null;
  meta?: AuthContext['meta'];
}

/** Webhook 负载包含的字段 / fields included in webhook payloads */
const WEBHOOK_FIELDS = {
  LEAD: ['status', 'source', 'company', 'title', 'ownerId', 'campaignId', 'score'],
  DEAL: ['stage', 'amount', 'currency', 'expectedCloseDate', 'ownerId', 'accountId', 'campaignId', 'score'],
  ACCOUNT: ['industry', 'ownerId', 'territoryId', 'score'],
  TICKET: ['ticketNumber', 'status', 'priority', 'type', 'channel', 'ownerId', 'accountId', 'dueAt'],
  // 另含模块的非文本字段（见 WorkflowCatalog.webhook）/ plus the module's non-text fields (see WorkflowCatalog.webhook)
  CUSTOM: ['moduleId', 'ownerId', 'accountId'],
} as const satisfies Record<WorkflowEntity, readonly string[]>;

/** 比较用的值（Decimal、日期转字符串）/ comparable value (Decimal and dates as strings) */
function norm(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (Prisma.Decimal.isDecimal(v)) return new Prisma.Decimal(v as Prisma.Decimal).toString();
  return String(v);
}

/**
 * 单个条件是否成立（按写入后的值）。
 * Whether one condition holds on the written values.
 */
export function conditionHolds(entity: Exclude<WorkflowEntity, 'CUSTOM'>, c: Condition, record: Record<string, unknown>): boolean {
  return evaluate(CONDITION_FIELDS[entity][c.field], c, record[c.field]);
}

/**
 * 按字段定义判断条件（工作流与验证规则共用）；日期按 YYYY-MM-DD 比较。
 * Evaluate a condition with a field definition (shared by workflows and validation rules); dates compare as YYYY-MM-DD.
 */
export function evaluate(def: FieldDef | undefined, c: Condition, raw: unknown): boolean {
  if (!def) return false;
  const actual = norm(raw);
  if (c.op === 'IS_EMPTY') return actual === null || actual.trim() === '';
  if (c.op === 'NOT_EMPTY') return actual !== null && actual.trim() !== '';
  const value = c.value ?? '';
  if (def.type === 'date') {
    if (actual === null) return false;
    const d = actual.slice(0, 10);
    return c.op === 'GTE' ? d >= value : d <= value;
  }
  if (def.type === 'number') {
    if (actual === null) return false;
    const a = new Prisma.Decimal(actual);
    return c.op === 'GTE' ? a.gte(value) : a.lte(value);
  }
  if (def.type === 'text') {
    const a = (actual ?? '').trim().toLowerCase();
    const e = value.trim().toLowerCase();
    if (!a) return false;
    if (c.op === 'EQUALS') return a === e;
    if (c.op === 'CONTAINS') return a.includes(e);
    if (c.op === 'STARTS_WITH') return a.startsWith(e);
    return a.endsWith(e);
  }
  if (c.op === 'NOT_EQUALS') return actual !== value;
  return actual === value;
}

/** 编辑时比较的字段（自定义模块另含前后出现过的全部模块字段）/ fields compared on edit (custom modules add every module field present before or after) */
function tracked(entity: WorkflowEntity, ev: WorkflowEvent): readonly string[] {
  if (entity !== WorkflowEntity.CUSTOM) return TRACKED[entity];
  const keys = new Set([...Object.keys(ev.before ?? {}), ...Object.keys(ev.after)].filter((k) => k.startsWith(CUSTOM_PREFIX)));
  return [...TRACKED.CUSTOM, ...keys];
}

/** 规则是否被本次事件触发 / whether the event fires a rule */
function fires(rule: { entity: WorkflowEntity; trigger: WorkflowTrigger; triggerField: string | null }, ev: WorkflowEvent): boolean {
  const created = ev.before === null;
  const changed = (f: string) => !created && norm(ev.before![f]) !== norm(ev.after[f]);
  switch (rule.trigger) {
    case WorkflowTrigger.CREATE:
      return created;
    case WorkflowTrigger.UPDATE:
      return tracked(rule.entity, ev).some(changed);
    case WorkflowTrigger.CREATE_OR_UPDATE:
      return created || tracked(rule.entity, ev).some(changed);
    case WorkflowTrigger.FIELD_CHANGE:
      return !!rule.triggerField && changed(rule.triggerField);
    // 定时触发只由定时任务执行 / scheduled triggers run only from the scheduler
    case WorkflowTrigger.DATE_RELATIVE:
    case WorkflowTrigger.INACTIVITY:
      return false;
  }
}

/** 本组织启用的用户 / an active member of the organization */
async function activeUser(tx: Prisma.TransactionClient, organizationId: string, id: string | null): Promise<string | null> {
  if (!id) return null;
  const u = await tx.user.findFirst({ where: { id, organizationId, isActive: true }, select: { id: true } });
  return u?.id ?? null;
}

/**
 * 执行本次事件触发的工作流（在触发写入的事务内调用）。
 * Run the workflows fired by an event (call inside the triggering transaction).
 * @returns 执行的规则数 / number of rules run
 */
export async function runWorkflows(tx: Prisma.TransactionClient, ev: WorkflowEvent): Promise<number> {
  const org = ev.after.organizationId;
  const moduleId = ev.entity === WorkflowEntity.CUSTOM ? String(ev.after.moduleId) : undefined;
  const rules = await tx.workflowRule.findMany({ where: { organizationId: org, entity: ev.entity, moduleId, isActive: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  if (!rules.length) return 0;
  const record: Record<string, unknown> & { id: string; name: string; ownerId: string | null } = { ...ev.after };
  let ran = 0;
  for (const rule of rules) {
    if (!fires(rule, ev)) continue;
    if (await executeRule(tx, rule, ev, record)) ran += 1;
  }
  return ran;
}

/**
 * 对一条记录执行一条规则（条件不满足或规则数据无法识别时返回 false）；即时触发与定时触发共用。
 * Run one rule for a record (false when conditions fail or the rule data is unrecognised); shared by instant and
 * scheduled triggers.
 */
export async function executeRule(
  tx: Prisma.TransactionClient,
  rule: { id: string; name: string; moduleId?: string | null; conditions: Prisma.JsonValue; actions: Prisma.JsonValue },
  ev: WorkflowEvent,
  record: Record<string, unknown> & { id: string; name: string; ownerId: string | null },
): Promise<boolean> {
  const org = ev.after.organizationId;
  const target = TARGET[ev.entity](record);
  const auditEntity = AUDIT_ENTITY[ev.entity];
  const conditions = z.array(conditionSchema).safeParse(rule.conditions);
  const actions = z.array(actionSchema).safeParse(rule.actions);
  if (!conditions.success || !actions.success) return false; // 防御：保存时已校验 / defensive; validated on save
  // 自定义模块按当前启用的字段判断；模块已停用时不执行 / custom modules use their currently active fields; inactive modules do not run
  const cat = ev.entity === WorkflowEntity.CUSTOM ? await moduleCatalog(tx, org, String(rule.moduleId ?? record.moduleId)) : builtinCatalog(ev.entity);
  if (!cat) return false;
  if (!conditions.data.every((c) => evaluate(cat.conditions[c.field], c, record[c.field]))) return false;
  const done: string[] = [];
  const skipped: string[] = [];
  for (const a of actions.data) {
    switch (a.type) {
      case 'UPDATE_FIELD': {
        if (ev.entity === WorkflowEntity.LEAD && a.field === 'status' && record.convertedAt) {
          skipped.push(`UPDATE_FIELD ${a.field}: converted`);
          break;
        }
        // 启用流程蓝图时不修改受控字段 / a blueprint-controlled field is not changed by workflows
        if ((ev.entity === WorkflowEntity.LEAD || ev.entity === WorkflowEntity.DEAL) && a.field === BLUEPRINT_FIELD[ev.entity] && (await activeBlueprint(org, ev.entity, tx))) {
          skipped.push(`UPDATE_FIELD ${a.field}: blueprint`);
          break;
        }
        // 商机阶段须属于其管道，否则跳过 / a deal stage outside the deal's pipeline is skipped
        if (ev.entity === WorkflowEntity.DEAL && a.field === 'stage') {
          const p = await tx.pipeline.findFirst({ where: { id: String(record.pipelineId), organizationId: org }, select: { stages: true } });
          if (p && !p.stages.includes(a.value as DealStage)) {
            skipped.push(`UPDATE_FIELD ${a.field}: not_in_pipeline`);
            break;
          }
        }
        // 模块字段已停用或删除、或选项已移除时跳过 / skip a module field that is gone or an option that was removed
        if (ev.entity === WorkflowEntity.CUSTOM && !cat.updates[a.field]?.includes(a.value)) {
          skipped.push(`UPDATE_FIELD ${a.field}: field_inactive`);
          break;
        }
        const before = norm(record[a.field]);
        if (before === a.value) {
          done.push(`UPDATE_FIELD ${a.field}=${a.value} (unchanged)`);
          break;
        }
        await updateRecord(tx, ev.entity, record.id, { [a.field]: a.value });
        record[a.field] = ev.entity === WorkflowEntity.CUSTOM && cat.updates[a.field] === CHECKBOX_VALUES ? a.value === 'true' : a.value;
        await audit(tx, { organizationId: org, actorId: ev.actorId, action: `${auditEntity}.update`, entityType: auditEntity, entityId: record.id, changes: { fields: { [a.field]: [before, a.value] }, workflow: rule.name }, meta: ev.meta });
        done.push(`UPDATE_FIELD ${a.field}=${a.value}`);
        break;
      }
      case 'ASSIGN_OWNER': {
        const user = await activeUser(tx, org, a.userId);
        if (!user) {
          skipped.push('ASSIGN_OWNER: user_inactive');
          break;
        }
        const previous = record.ownerId;
        if (previous === user) {
          done.push('ASSIGN_OWNER (unchanged)');
          break;
        }
        await updateRecord(tx, ev.entity, record.id, { ownerId: user });
        record.ownerId = user;
        await audit(tx, { organizationId: org, actorId: ev.actorId, action: `${auditEntity}.update`, entityType: auditEntity, entityId: record.id, changes: { fields: { ownerId: [previous, user] }, workflow: rule.name }, meta: ev.meta });
        if (user !== ev.actorId) {
          await tx.notification.create({ data: { organizationId: org, userId: user, type: NotificationType.ASSIGNED, actorId: ev.actorId, ...target, title: record.name.slice(0, 200) } });
        }
        done.push('ASSIGN_OWNER');
        break;
      }
      case 'CREATE_TASK': {
        const owner = a.assignTo === 'OWNER' ? record.ownerId : await activeUser(tx, org, a.assignTo);
        if (a.assignTo !== 'OWNER' && !owner) skipped.push('CREATE_TASK: user_inactive → owner');
        const dueAt = new Date(Date.now() + a.dueInDays * 86_400_000);
        const task = await tx.activity.create({
          data: { organizationId: org, type: 'TASK', subject: a.subject, dueAt, ownerId: owner ?? record.ownerId, ...TASK_TARGET[ev.entity](record) },
        });
        await audit(tx, { organizationId: org, actorId: ev.actorId, action: 'activity.create', entityType: 'activity', entityId: task.id, changes: { after: { type: 'TASK', subject: a.subject, ownerId: task.ownerId }, workflow: rule.name }, meta: ev.meta });
        done.push('CREATE_TASK');
        break;
      }
      case 'NOTIFY': {
        const to = a.recipient === 'OWNER' ? record.ownerId : await activeUser(tx, org, a.recipient);
        if (!to) {
          skipped.push(`NOTIFY: ${a.recipient === 'OWNER' ? 'no_owner' : 'user_inactive'}`);
          break;
        }
        await tx.notification.create({ data: { organizationId: org, userId: to, type: NotificationType.WORKFLOW, actorId: ev.actorId, ...target, title: `${a.message} · ${record.name}`.slice(0, 200) } });
        done.push('NOTIFY');
        break;
      }
      case 'WEBHOOK': {
        // 负载只含业务状态字段，不含邮箱、电话等个人信息 / business fields only, no emails or phone numbers
        const fields: readonly string[] = [...WEBHOOK_FIELDS[ev.entity], ...cat.webhook];
        const data = {
          rule: rule.name,
          entity: ev.entity,
          trigger: ev.before === null ? 'create' : 'update',
          record: Object.fromEntries([['id', record.id], ['name', record.name], ...fields.map((f) => [f, norm(record[f])])]),
        };
        if (await enqueueDelivery(tx, org, a.webhookId, 'workflow.run', data)) done.push('WEBHOOK');
        else skipped.push('WEBHOOK: webhook_inactive');
        break;
      }
      case 'ADD_TAG': {
        const tag = await tx.tag.findFirst({ where: { id: a.tagId, organizationId: org }, select: { id: true } });
        if (!tag) {
          skipped.push('ADD_TAG: tag_deleted');
          break;
        }
        if (ev.entity === WorkflowEntity.LEAD) await tx.leadTag.createMany({ data: [{ organizationId: org, leadId: record.id, tagId: tag.id }], skipDuplicates: true });
        else if (ev.entity === WorkflowEntity.DEAL) await tx.dealTag.createMany({ data: [{ organizationId: org, dealId: record.id, tagId: tag.id }], skipDuplicates: true });
        else if (ev.entity === WorkflowEntity.ACCOUNT) await tx.accountTag.createMany({ data: [{ organizationId: org, accountId: record.id, tagId: tag.id }], skipDuplicates: true });
        else {
          // 工单没有标签（保存时已拒绝；防御）/ tickets have no tags (refused on save; defensive)
          skipped.push('ADD_TAG: not_supported');
          break;
        }
        done.push('ADD_TAG');
        break;
      }
    }
  }
  await tx.workflowRule.update({ where: { id: rule.id }, data: { runCount: { increment: 1 }, lastRunAt: new Date() } });
  await audit(tx, {
    organizationId: org,
    actorId: ev.actorId,
    action: 'workflow.run',
    entityType: 'workflow',
    entityId: rule.id,
    changes: { rule: rule.name, entity: ev.entity, recordId: record.id, record: record.name, actions: done, ...(skipped.length ? { skipped } : {}) },
    meta: ev.meta,
  });
  return true;
}
