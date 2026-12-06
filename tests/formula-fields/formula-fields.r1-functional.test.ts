/**
 * 公式字段 第一轮：功能测试（计算：十进制精度与四舍五入、空值、除以 0、日期加减与天数、文本连接与比较、IF 只算选中分支、
 * 各函数；检查：语法错误位置、未知字段与函数、参数个数、类型不匹配、结果类型、长度与嵌套上限；定义：新建与默认小数位数、
 * 必填与选项不允许、非公式字段不能带公式、引用公式字段、只能引用启用的字段、修改表达式与结果类型、审计、经理不能维护；
 * 取值：记录中不能写入公式字段；删除被引用的字段 409；自定义模块不能建公式字段）。
 * Formula fields round 1: functional tests (evaluation: decimal precision and rounding, blanks, division by zero,
 * date arithmetic and days, concatenation and comparisons, IF evaluating the chosen branch only, functions; checks:
 * syntax positions, unknown fields and functions, argument counts, type mismatches, result types, length and depth
 * caps; definitions: creation and default decimals, required and options refused, non-formula fields refuse
 * formulas, references to formula fields, active fields only, updating expression and result type, audit, managers
 * refused; values: formula fields cannot be written; deleting a referenced field is 409; custom modules refuse them).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as fieldItem from '@/app/api/custom-fields/[id]/route';
import * as fields from '@/app/api/custom-fields/route';
import * as moduleFields from '@/app/api/custom-modules/[id]/fields/route';
import * as modules from '@/app/api/custom-modules/route';
import * as deals from '@/app/api/deals/route';
import * as accounts from '@/app/api/accounts/route';
import { prisma } from '@/server/db';
import { compileFormula, FormulaError, formulaFieldTypes, formulaValue, type FormulaType } from '@/lib/formula';
import { addUser, call, createTenant, resetDb } from '../helpers';

const FIELDS: Record<string, FormulaType> = { ...formulaFieldTypes('DEAL', []), cf_00000001: 'NUMBER', cf_00000002: 'TEXT', cf_00000003: 'BOOLEAN', cf_00000004: 'DATE' };
const REC = { name: '商机', amount: '1200000.5', currency: 'USD', stage: 'PROPOSAL', expectedCloseDate: '2027-03-05T00:00:00.000Z', createdAt: '2026-12-01T09:30:00.000Z', custom: { cf_00000001: '0.1', cf_00000002: '甲', cf_00000003: true } };
/** 计算 / evaluate */
const ev = (expression: string, type: FormulaType, decimals: number | null = type === 'NUMBER' ? 4 : null, rec: Record<string, unknown> = REC) =>
  formulaValue({ formulaExpression: expression, formulaResultType: type, formulaDecimals: decimals }, rec, FIELDS, { today: '2027-01-01' });
/** 检查错误 / check error */
const err = (expression: string, type?: FormulaType) => {
  try {
    compileFormula(expression, FIELDS, type, new Set(['cf_0000000f']));
    return 'ok';
  } catch (e) {
    return (e as FormulaError).message;
  }
};

describe('formula fields R1 evaluation', () => {
  it('数字、空值、日期、文本与函数 / numbers, blanks, dates, text and functions', () => {
    // 十进制精确计算与四舍五入（远离零）/ exact decimal arithmetic and half-up rounding (away from zero)
    expect(ev('0.1 + 0.2', 'NUMBER')).toBe('0.3000');
    expect(ev('{amount} * {cf_00000001}', 'NUMBER', 2)).toBe('120000.05');
    expect(ev('1 / 3', 'NUMBER', 4)).toBe('0.3333');
    expect(ev('2 / 3', 'NUMBER', 0)).toBe('1');
    expect(ev('-2.5 * 3', 'NUMBER', 0)).toBe('-8');
    expect(ev('ROUND(2.345, 2)', 'NUMBER')).toBe('2.3500');
    expect(ev('ROUND(-2.345, 2)', 'NUMBER')).toBe('-2.3500');
    expect(ev('ABS(-3) + MIN(4, 2, 9) + MAX(1, 5)', 'NUMBER', 0)).toBe('10');
    expect(ev('99999999999999.99 * 100', 'NUMBER', 2)).toBe('9999999999999999.00');
    expect(ev('-0.0001', 'NUMBER', 2)).toBe('0.00');
    // 空值：算术为空，除以 0 为空，IFBLANK 取默认 / blanks: arithmetic blank, division by zero blank, IFBLANK default
    const blankRec = { ...REC, amount: null, custom: {} };
    expect(ev('{amount} * 2', 'NUMBER', 2, blankRec)).toBeNull();
    expect(ev('1 / 0', 'NUMBER')).toBeNull();
    expect(ev('IFBLANK({amount}, 0) + 1', 'NUMBER', 0, blankRec)).toBe('1');
    expect(ev('ISBLANK({cf_00000002})', 'BOOLEAN', null, blankRec)).toBe(true);
    expect(ev('{cf_00000002} = ""', 'BOOLEAN', null, blankRec)).toBe(true);
    expect(ev('{amount} > 1', 'BOOLEAN', null, blankRec)).toBeNull();
    expect(ev('IF({amount} > 1, "大", "小")', 'TEXT', null, blankRec)).toBe('小');
    expect(ev('MIN({amount}, 3)', 'NUMBER', 0, blankRec)).toBe('3');
    // 日期 / dates
    expect(ev('DAYS({expectedCloseDate}, TODAY())', 'NUMBER', 0)).toBe('63');
    expect(ev('ADDDAYS({expectedCloseDate}, 30)', 'DATE')).toBe('2027-04-04');
    expect(ev('{expectedCloseDate} - 5', 'DATE')).toBe('2027-02-28');
    expect(ev('{expectedCloseDate} - {createdAt}', 'NUMBER', 0)).toBe('94');
    expect(ev('YEAR({createdAt}) * 100 + MONTH({createdAt})', 'NUMBER', 0)).toBe('202612');
    expect(ev('{expectedCloseDate} > TODAY()', 'BOOLEAN')).toBe(true);
    expect(ev('ADDDAYS({cf_00000004}, 1)', 'DATE')).toBeNull();
    // 文本与比较 / text and comparisons
    expect(ev('{name} & "-" & {currency} & {amount}', 'TEXT')).toBe('商机-USD1200000.5');
    expect(ev('CONCAT("A", {cf_00000004}, 1.50)', 'TEXT')).toBe('A1.5');
    expect(ev('UPPER("ab") & LOWER("CD") & TRIM("  x ")', 'TEXT')).toBe('ABcdx');
    expect(ev('LEN("公式abc")', 'NUMBER', 0)).toBe('5');
    expect(ev('TEXT({amount})', 'TEXT')).toBe('1200000.5');
    expect(ev('AND({cf_00000003}, {stage} <> "CLOSED_LOST", NOT({amount} < 10))', 'BOOLEAN')).toBe(true);
    expect(ev('OR(FALSE, "b" < "a")', 'BOOLEAN')).toBe(false);
    expect(ev('IF({stage} = "PROPOSAL", "方案阶段")', 'TEXT')).toBe('方案阶段');
    expect(ev('IF({stage} = "WON", "成交")', 'TEXT')).toBeNull();
    // IF 只计算选中的分支（另一分支除以 0 不影响）/ IF evaluates only the chosen branch
    expect(ev('IF(TRUE, 1, 1 / 0)', 'NUMBER', 0)).toBe('1');
    // 引用的字段被隐藏时不出结果 / hidden references yield nothing
    expect(formulaValue({ formulaExpression: '{amount} * 2', formulaResultType: 'NUMBER', formulaDecimals: 0 }, REC, FIELDS, { today: '2027-01-01', hidden: (n) => n === 'amount' })).toBeNull();
    // 公式失效（引用的字段已不存在）时不出结果 / invalid formulas yield nothing
    expect(ev('{cf_0000ffff} + 1', 'NUMBER')).toBeNull();
  });

  it('检查与错误 / checks and errors', () => {
    expect(err('{amount} +')).toBe('syntax:11');
    expect(err('"未闭合')).toBe('syntax:1');
    expect(err('1 = 2 = 3')).toBe('syntax:7');
    expect(err('1 # 2')).toBe('syntax:3');
    expect(err('{nope}')).toBe('unknown_field:nope');
    expect(err('{cf_0000000f} + 1')).toBe('formula_ref:cf_0000000f');
    expect(err('FOO(1)')).toBe('unknown_function:FOO');
    expect(err('ROUND()')).toBe('arg_count:ROUND');
    expect(err('TODAY(1)')).toBe('arg_count:TODAY');
    expect(err('IF(1, 2, 3)')).toBe('type_mismatch:1');
    expect(err('IF(TRUE, 2, "x")')).toBe('type_mismatch:1');
    expect(err('"a" + 1')).toBe('type_mismatch:5');
    expect(err('{createdAt} * 2')).toBe('type_mismatch:13');
    expect(err('TRUE < FALSE')).toBe('type_mismatch:6');
    expect(err('{amount} * 2', 'TEXT')).toBe('result_type:NUMBER');
    expect(err('{amount} & ""', 'TEXT')).toBe('ok');
    expect(err('if(true, 1, 2)', 'NUMBER')).toBe('ok');
    expect(err('"引号""转义"', 'TEXT')).toBe('ok');
    expect(err('1+'.repeat(500) + '1')).toBe('too_long');
    expect(err('('.repeat(40) + '1' + ')'.repeat(40))).toBe('too_deep');
  });
});

let a: Awaited<ReturnType<typeof createTenant>>;
const newField = (body: object, token = a.token) => call(fields.POST, { token, body: { entity: 'DEAL', label: '公式', type: 'FORMULA', formulaExpression: '{amount} * 0.13', formulaResultType: 'NUMBER', ...body } });
const patchField = (id: string, body: object) => call(fieldItem.PATCH, { token: a.token, params: { id }, body, method: 'PATCH' });
const details = (r: { json: { error?: { details?: unknown } } }) => r.json.error?.details;

beforeEach(async () => {
  await resetDb();
  a = await createTenant('A');
});

describe('formula fields R1 definitions', () => {
  it('新建、校验、修改、审计与权限 / create, validate, update, audit, permissions', async () => {
    const tax = await newField({ label: '税额' });
    expect(tax.status).toBe(201);
    expect(tax.json).toMatchObject({ type: 'FORMULA', formulaExpression: '{amount} * 0.13', formulaResultType: 'NUMBER', formulaDecimals: 2, required: false, options: [] });
    expect((await newField({ label: '天数', formulaExpression: 'DAYS({expectedCloseDate}, TODAY())', formulaDecimals: 0 })).json.formulaDecimals).toBe(0);
    // 校验 / validation
    expect(details(await newField({ label: 'x1', required: true }))).toEqual({ required: ['not_allowed'] });
    expect(details(await newField({ label: 'x2', options: ['A'] }))).toMatchObject({ options: ['not_allowed'] });
    expect(details(await newField({ label: 'x3', formulaExpression: undefined }))).toEqual({ formulaExpression: ['required'] });
    expect(details(await newField({ label: 'x4', formulaResultType: 'TEXT', formulaDecimals: 2, formulaExpression: '{name}' }))).toEqual({ formulaDecimals: ['not_allowed'] });
    expect(details(await newField({ label: 'x5', type: 'TEXT' }))).toEqual({ formulaExpression: ['not_allowed'], formulaResultType: ['not_allowed'] });
    expect(details(await newField({ label: 'x6', formulaExpression: '{amount} *' }))).toEqual({ formulaExpression: ['syntax:11'] });
    expect(details(await newField({ label: 'x7', formulaExpression: `{${tax.json.key}} + 1` }))).toEqual({ formulaExpression: [`formula_ref:${tax.json.key}`] });
    expect(details(await newField({ label: 'x8', formulaResultType: 'TEXT' }))).toEqual({ formulaExpression: ['result_type:NUMBER'] });
    expect(details(await newField({ label: 'x9', formulaExpression: '{industry}' }))).toEqual({ formulaExpression: ['unknown_field:industry'] });
    // 只能引用启用的字段 / only active fields
    const rate = (await call(fields.POST, { token: a.token, body: { entity: 'DEAL', label: '折扣率', type: 'NUMBER' } })).json;
    await patchField(rate.id, { isActive: false });
    expect(details(await newField({ label: 'x10', formulaExpression: `{amount} * {${rate.key}}` }))).toEqual({ formulaExpression: [`unknown_field:${rate.key}`] });
    await patchField(rate.id, { isActive: true });
    const net = await newField({ label: '折后金额', formulaExpression: `{amount} * (1 - {${rate.key}})` });
    expect(net.status).toBe(201);
    expect(await prisma.customField.count({ where: { organizationId: a.org.id } })).toBe(4);

    // 修改：表达式与结果类型一起检查；小数位数随结果类型 / updates check expression and result type together
    expect(details(await patchField(tax.json.id, { formulaExpression: '{name}' }))).toEqual({ formulaExpression: ['result_type:TEXT'] });
    const asText = await patchField(tax.json.id, { formulaExpression: '{name} & "税"', formulaResultType: 'TEXT' });
    expect(asText.json).toMatchObject({ formulaResultType: 'TEXT', formulaDecimals: null });
    expect(details(await patchField(tax.json.id, { formulaDecimals: 1 }))).toEqual({ formulaDecimals: ['not_allowed'] });
    expect((await patchField(tax.json.id, { formulaExpression: 'ROUND({amount} * 0.13, 1)', formulaResultType: 'NUMBER', formulaDecimals: 1 })).json).toMatchObject({ formulaDecimals: 1 });
    expect(details(await patchField(tax.json.id, { required: true }))).toEqual({ required: ['not_allowed'] });
    expect(details(await patchField(tax.json.id, { formulaExpression: `{${net.json.key}}` }))).toEqual({ formulaExpression: [`formula_ref:${net.json.key}`] });
    expect(details(await patchField(rate.id, { formulaExpression: '1' }))).toEqual({ formulaExpression: ['not_allowed'] });
    expect((await patchField(tax.json.id, { label: '税额（改）', isActive: false })).json).toMatchObject({ label: '税额（改）', isActive: false });
    // 审计 / audit
    const logs = await prisma.auditLog.findMany({ where: { organizationId: a.org.id, entityId: tax.json.id }, orderBy: { createdAt: 'asc' } });
    expect(logs.map((l) => l.action)).toEqual(['customfield.create', 'customfield.update', 'customfield.update', 'customfield.update']);
    expect(logs[0]!.changes).toMatchObject({ after: { formulaExpression: '{amount} * 0.13', formulaResultType: 'NUMBER', formulaDecimals: 2 } });
    expect(logs[1]!.changes).toMatchObject({ fields: { formulaExpression: ['{amount} * 0.13', '{name} & "税"'], formulaResultType: ['NUMBER', 'TEXT'], formulaDecimals: [2, null] } });
    // 经理不能维护 / managers cannot maintain
    const mgr = await addUser(a.org.id, 'MANAGER', '经理');
    expect((await newField({ label: 'm' }, mgr.token)).status).toBe(403);
  });

  it('不能写入、被引用不能删除、自定义模块不支持 / no writes, referenced fields kept, no module formulas', async () => {
    const rate = (await call(fields.POST, { token: a.token, body: { entity: 'DEAL', label: '折扣率', type: 'NUMBER' } })).json;
    const net = (await newField({ label: '折后金额', formulaExpression: `{amount} * (1 - {${rate.key}})` })).json;
    const acc = (await call(accounts.POST, { token: a.token, body: { name: '客户' } })).json;
    const w = await call(deals.POST, { token: a.token, body: { name: '商机', accountId: acc.id, custom: { [net.key]: '1' } } });
    expect(w.status).toBe(400);
    expect(details(w)).toEqual({ [`custom.${net.key}`]: ['read_only'] });
    const ok = (await call(deals.POST, { token: a.token, body: { name: '商机', accountId: acc.id, amount: '100', custom: { [rate.key]: '0.1' } } })).json;
    // 不保存公式的值 / formula values are not stored
    expect(ok.custom).toEqual({ [rate.key]: '0.1' });
    // 被公式引用的字段不能删除；删除公式后可以 / referenced fields cannot be deleted until the formula goes
    const del = await call(fieldItem.DELETE, { token: a.token, params: { id: rate.id }, method: 'DELETE' });
    expect(del.status).toBe(409);
    expect(details(del)).toEqual({ field: ['used_by_formula:折后金额'] });
    expect((await call(fieldItem.DELETE, { token: a.token, params: { id: net.id }, method: 'DELETE' })).status).toBe(200);
    expect((await call(fieldItem.DELETE, { token: a.token, params: { id: rate.id }, method: 'DELETE' })).status).toBe(200);
    // 自定义模块不支持公式字段 / custom modules have no formula fields
    const mod = (await call(modules.POST, { token: a.token, body: { name: '合同' } })).json;
    const mf = await call(moduleFields.POST, { token: a.token, params: { id: mod.id }, body: { label: '公式', type: 'FORMULA' } });
    expect(mf.status).toBe(400);
    expect(details(mf)).toEqual({ type: ['not_allowed'] });
  });
});
