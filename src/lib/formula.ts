/**
 * 公式字段（#81，对标 Zoho Formula Fields）的解析、类型检查与计算；服务端（保存时校验、导出时计算）与浏览器（显示）共用。
 * - 语法：数字、"文本"（文本中的双引号写两个）、TRUE/FALSE、字段 {字段名}（标准字段名或自定义字段键 cf_xxxxxxxx）；
 *   运算符 + - * / &（文本连接）与比较 = <> != < <= > >=，括号；函数名不区分大小写。
 * - 类型：数字、文本、日期、是/否。保存时静态检查类型，计算时不再出现类型错误。日期 ± 数字为日期，日期 − 日期为天数。
 * - 数字按十进制定点计算（BigInt，10 位小数，四舍五入），不使用浮点数。
 * - 空值：算术与多数函数遇空值结果为空；& 与 CONCAT 把空值当作空文本；比较时空值等于空值与空文本，其他比较为空；
 *   IF 的条件为空时取“否则”；除以 0 结果为空。
 * Formula fields (#81, cf. Zoho Formula Fields): parsing, type checking and evaluation, shared by the server (checks on
 * save, values in exports) and the browser (display).
 * - Syntax: numbers, "text" (double a quote to escape it), TRUE/FALSE, fields {name} (standard field names or custom
 *   keys cf_xxxxxxxx); operators + - * / & (concatenation) and comparisons = <> != < <= > >=, parentheses; function
 *   names are case-insensitive.
 * - Types: number, text, date, boolean, checked statically on save. date ± number is a date, date − date is days.
 * - Numbers use decimal fixed point (BigInt, 10 decimals, half-up), never floating point.
 * - Blanks: arithmetic and most functions return blank; & and CONCAT treat blank as empty text; blank equals blank and
 *   empty text in comparisons, other comparisons are blank; a blank IF condition takes the else branch; division by
 *   zero is blank.
 */

/** 公式与字段的类型 / formula and field types */
export type FormulaType = 'NUMBER' | 'TEXT' | 'DATE' | 'BOOLEAN';
/** 公式结果类型 / formula result types */
export const FORMULA_RESULT_TYPES: readonly FormulaType[] = ['NUMBER', 'TEXT', 'DATE', 'BOOLEAN'];
/** 表达式最大长度 / max expression length */
export const FORMULA_MAX_LENGTH = 1000;
/** 最大嵌套深度 / max nesting depth */
const MAX_DEPTH = 30;
/** 文本结果的最大长度 / max length of a text result */
const MAX_TEXT = 5000;

/** 定点小数位数 / fixed-point decimals */
const DIGITS = 10;
const SCALE = 10n ** BigInt(DIGITS);

/** 日期值 / a date value */
interface DateValue {
  date: string;
}
/** 计算中的值：数字为定点 BigInt / runtime values; numbers are fixed-point BigInts */
type Value = bigint | string | boolean | DateValue | null;

/** 语法树 / syntax tree */
type Node =
  | { t: 'num'; v: bigint; pos: number }
  | { t: 'str'; v: string; pos: number }
  | { t: 'bool'; v: boolean; pos: number }
  | { t: 'ref'; name: string; pos: number }
  | { t: 'neg'; a: Node; pos: number }
  | { t: 'bin'; op: string; a: Node; b: Node; pos: number }
  | { t: 'call'; fn: string; args: Node[]; pos: number };

/**
 * 公式错误：code 为错误代码，detail 为相关的字段名、函数名或位置（从 1 开始）。
 * Formula error: code plus a detail (field name, function name or 1-based position).
 */
export class FormulaError extends Error {
  constructor(
    readonly code: 'too_long' | 'syntax' | 'too_deep' | 'unknown_field' | 'formula_ref' | 'unknown_function' | 'arg_count' | 'type_mismatch' | 'result_type',
    readonly detail: string = '',
  ) {
    super(`${code}${detail ? `:${detail}` : ''}`);
  }
}

// ---------------------------------------------------------------------------
// 词法与语法 / lexing and parsing
// ---------------------------------------------------------------------------

interface Token {
  k: 'num' | 'str' | 'ref' | 'id' | 'op' | 'end';
  v: string;
  pos: number;
}

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i += 1;
      continue;
    }
    const pos = i + 1;
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^[0-9]*(\.[0-9]+)?/.exec(src.slice(i))!;
      out.push({ k: 'num', v: m[0], pos });
      i += m[0].length;
    } else if (c === '"') {
      let v = '';
      i += 1;
      for (;;) {
        if (i >= src.length) throw new FormulaError('syntax', String(pos));
        if (src[i] === '"') {
          if (src[i + 1] === '"') {
            v += '"';
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        v += src[i];
        i += 1;
      }
      out.push({ k: 'str', v, pos });
    } else if (c === '{') {
      const m = /^\{\s*([A-Za-z_][A-Za-z0-9_]{0,39})\s*\}/.exec(src.slice(i));
      if (!m) throw new FormulaError('syntax', String(pos));
      out.push({ k: 'ref', v: m[1]!, pos });
      i += m[0].length;
    } else if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      out.push({ k: 'id', v: m[0].toUpperCase(), pos });
      i += m[0].length;
    } else {
      const two = src.slice(i, i + 2);
      if (['<>', '!=', '<=', '>='].includes(two)) {
        out.push({ k: 'op', v: two === '!=' ? '<>' : two, pos });
        i += 2;
      } else if ('+-*/&=<>(),'.includes(c)) {
        out.push({ k: 'op', v: c, pos });
        i += 1;
      } else throw new FormulaError('syntax', String(pos));
    }
  }
  out.push({ k: 'end', v: '', pos: src.length + 1 });
  return out;
}

/** 十进制文本 → 定点数 / decimal text → fixed point */
function parseDecimal(text: string): bigint | null {
  const m = /^(-)?([0-9]*)(?:\.([0-9]*))?$/.exec(text.trim());
  if (!m || (!m[2] && !m[3])) return null;
  const frac = (m[3] ?? '').padEnd(DIGITS + 1, '0');
  let v = BigInt(m[2] || '0') * SCALE + BigInt(frac.slice(0, DIGITS));
  if (Number(frac[DIGITS]) >= 5) v += 1n;
  return m[1] ? -v : v;
}

/**
 * 解析表达式为语法树。
 * Parse an expression into a syntax tree.
 * @throws FormulaError too_long / syntax / too_deep
 */
function parse(src: string): Node {
  if (src.length > FORMULA_MAX_LENGTH) throw new FormulaError('too_long');
  const tokens = tokenize(src);
  let p = 0;
  let depth = 0;
  const peek = () => tokens[p]!;
  const next = () => tokens[p++]!;
  const isOp = (...ops: string[]) => peek().k === 'op' && ops.includes(peek().v);
  const expect = (v: string) => {
    if (!isOp(v)) throw new FormulaError('syntax', String(peek().pos));
    next();
  };
  const nested = <T>(fn: () => T): T => {
    depth += 1;
    if (depth > MAX_DEPTH) throw new FormulaError('too_deep');
    try {
      return fn();
    } finally {
      depth -= 1;
    }
  };

  const comparison = (): Node => {
    const a = concat();
    if (isOp('=', '<>', '<', '<=', '>', '>=')) {
      const op = next();
      const b = concat();
      // 比较不能连写 / comparisons do not chain
      if (isOp('=', '<>', '<', '<=', '>', '>=')) throw new FormulaError('syntax', String(peek().pos));
      return { t: 'bin', op: op.v, a, b, pos: op.pos };
    }
    return a;
  };
  const concat = (): Node => {
    let a = additive();
    while (isOp('&')) {
      const op = next();
      a = { t: 'bin', op: '&', a, b: additive(), pos: op.pos };
    }
    return a;
  };
  const additive = (): Node => {
    let a = multiplicative();
    while (isOp('+', '-')) {
      const op = next();
      a = { t: 'bin', op: op.v, a, b: multiplicative(), pos: op.pos };
    }
    return a;
  };
  const multiplicative = (): Node => {
    let a = unary();
    while (isOp('*', '/')) {
      const op = next();
      a = { t: 'bin', op: op.v, a, b: unary(), pos: op.pos };
    }
    return a;
  };
  const unary = (): Node =>
    nested(() => {
      if (isOp('-')) {
        const op = next();
        return { t: 'neg', a: unary(), pos: op.pos };
      }
      if (isOp('+')) {
        next();
        return unary();
      }
      return primary();
    });
  const primary = (): Node => {
    const tok = next();
    switch (tok.k) {
      case 'num': {
        const v = parseDecimal(tok.v);
        if (v === null) throw new FormulaError('syntax', String(tok.pos));
        return { t: 'num', v, pos: tok.pos };
      }
      case 'str':
        return { t: 'str', v: tok.v, pos: tok.pos };
      case 'ref':
        return { t: 'ref', name: tok.v, pos: tok.pos };
      case 'id': {
        if (tok.v === 'TRUE' || tok.v === 'FALSE') return { t: 'bool', v: tok.v === 'TRUE', pos: tok.pos };
        expect('(');
        const args: Node[] = [];
        if (!isOp(')')) {
          args.push(nested(comparison));
          while (isOp(',')) {
            next();
            args.push(nested(comparison));
          }
        }
        expect(')');
        return { t: 'call', fn: tok.v, args, pos: tok.pos };
      }
      case 'op':
        if (tok.v === '(') {
          const e = nested(comparison);
          expect(')');
          return e;
        }
        throw new FormulaError('syntax', String(tok.pos));
      default:
        throw new FormulaError('syntax', String(tok.pos));
    }
  };

  const root = comparison();
  if (peek().k !== 'end') throw new FormulaError('syntax', String(peek().pos));
  return root;
}

// ---------------------------------------------------------------------------
// 类型检查 / type checking
// ---------------------------------------------------------------------------

/** 函数签名：参数类型（ANY 为任意）、最少与最多参数数 / function signatures */
interface Signature {
  min: number;
  max: number;
  /** 返回类型；为函数时按参数类型推断 / return type, or inferred from the argument types */
  check: (types: FormulaType[], pos: number) => FormulaType;
}

const same = (types: FormulaType[], want: FormulaType, pos: number) => {
  if (types.some((x) => x !== want)) throw new FormulaError('type_mismatch', String(pos));
};

/** 支持的函数 / supported functions */
const FUNCTIONS: Record<string, Signature> = {
  IF: {
    min: 2,
    max: 3,
    check: ([c, a, b], pos) => {
      if (c !== 'BOOLEAN' || (b !== undefined && a !== b)) throw new FormulaError('type_mismatch', String(pos));
      return a!;
    },
  },
  AND: { min: 1, max: 30, check: (ts, pos) => (same(ts, 'BOOLEAN', pos), 'BOOLEAN') },
  OR: { min: 1, max: 30, check: (ts, pos) => (same(ts, 'BOOLEAN', pos), 'BOOLEAN') },
  NOT: { min: 1, max: 1, check: (ts, pos) => (same(ts, 'BOOLEAN', pos), 'BOOLEAN') },
  ISBLANK: { min: 1, max: 1, check: () => 'BOOLEAN' },
  IFBLANK: {
    min: 2,
    max: 2,
    check: ([a, b], pos) => {
      if (a !== b) throw new FormulaError('type_mismatch', String(pos));
      return a!;
    },
  },
  ROUND: { min: 1, max: 2, check: (ts, pos) => (same(ts, 'NUMBER', pos), 'NUMBER') },
  ABS: { min: 1, max: 1, check: (ts, pos) => (same(ts, 'NUMBER', pos), 'NUMBER') },
  MIN: { min: 1, max: 30, check: (ts, pos) => (same(ts, 'NUMBER', pos), 'NUMBER') },
  MAX: { min: 1, max: 30, check: (ts, pos) => (same(ts, 'NUMBER', pos), 'NUMBER') },
  LEN: { min: 1, max: 1, check: (ts, pos) => (same(ts, 'TEXT', pos), 'NUMBER') },
  UPPER: { min: 1, max: 1, check: (ts, pos) => (same(ts, 'TEXT', pos), 'TEXT') },
  LOWER: { min: 1, max: 1, check: (ts, pos) => (same(ts, 'TEXT', pos), 'TEXT') },
  TRIM: { min: 1, max: 1, check: (ts, pos) => (same(ts, 'TEXT', pos), 'TEXT') },
  CONCAT: { min: 1, max: 30, check: () => 'TEXT' },
  TEXT: { min: 1, max: 1, check: () => 'TEXT' },
  TODAY: { min: 0, max: 0, check: () => 'DATE' },
  DAYS: { min: 2, max: 2, check: (ts, pos) => (same(ts, 'DATE', pos), 'NUMBER') },
  ADDDAYS: {
    min: 2,
    max: 2,
    check: ([d, n], pos) => {
      if (d !== 'DATE' || n !== 'NUMBER') throw new FormulaError('type_mismatch', String(pos));
      return 'DATE';
    },
  },
  YEAR: { min: 1, max: 1, check: (ts, pos) => (same(ts, 'DATE', pos), 'NUMBER') },
  MONTH: { min: 1, max: 1, check: (ts, pos) => (same(ts, 'DATE', pos), 'NUMBER') },
  DAY: { min: 1, max: 1, check: (ts, pos) => (same(ts, 'DATE', pos), 'NUMBER') },
};
/** 函数名列表（界面提示用）/ function names (for the UI) */
export const FORMULA_FUNCTIONS = Object.keys(FUNCTIONS);

function typeOf(node: Node, fields: Readonly<Record<string, FormulaType>>, refs: Set<string>): FormulaType {
  switch (node.t) {
    case 'num':
      return 'NUMBER';
    case 'str':
      return 'TEXT';
    case 'bool':
      return 'BOOLEAN';
    case 'ref': {
      const type = fields[node.name];
      if (!type) throw new FormulaError('unknown_field', node.name);
      refs.add(node.name);
      return type;
    }
    case 'neg':
      if (typeOf(node.a, fields, refs) !== 'NUMBER') throw new FormulaError('type_mismatch', String(node.pos));
      return 'NUMBER';
    case 'bin': {
      const a = typeOf(node.a, fields, refs);
      const b = typeOf(node.b, fields, refs);
      const bad = () => new FormulaError('type_mismatch', String(node.pos));
      switch (node.op) {
        case '&':
          return 'TEXT';
        case '*':
        case '/':
          if (a !== 'NUMBER' || b !== 'NUMBER') throw bad();
          return 'NUMBER';
        case '+':
          if (a === 'NUMBER' && b === 'NUMBER') return 'NUMBER';
          if ((a === 'DATE' && b === 'NUMBER') || (a === 'NUMBER' && b === 'DATE')) return 'DATE';
          throw bad();
        case '-':
          if (a === 'NUMBER' && b === 'NUMBER') return 'NUMBER';
          if (a === 'DATE' && b === 'NUMBER') return 'DATE';
          if (a === 'DATE' && b === 'DATE') return 'NUMBER';
          throw bad();
        case '=':
        case '<>':
          if (a !== b) throw bad();
          return 'BOOLEAN';
        default:
          // 大小比较：数字、文本、日期 / ordering: numbers, text, dates
          if (a !== b || a === 'BOOLEAN') throw bad();
          return 'BOOLEAN';
      }
    }
    case 'call': {
      const sig = FUNCTIONS[node.fn];
      if (!sig) throw new FormulaError('unknown_function', node.fn);
      if (node.args.length < sig.min || node.args.length > sig.max) throw new FormulaError('arg_count', node.fn);
      return sig.check(
        node.args.map((x) => typeOf(x, fields, refs)),
        node.pos,
      );
    }
  }
}

/** 编译后的公式 / a compiled formula */
export interface CompiledFormula {
  ast: Node;
  type: FormulaType;
  /** 引用的字段名 / referenced field names */
  refs: string[];
}

/**
 * 解析并检查公式：字段须在 fields 中（名称 → 类型），引用其他公式字段报 formula_ref，结果类型须与 resultType 一致。
 * Parse and check a formula: fields must be in `fields` (name → type), references to other formula fields are
 * formula_ref, and the result type must equal `resultType`.
 * @param formulaKeys 其他公式字段的键 / keys of other formula fields
 * @throws FormulaError
 */
export function compileFormula(expression: string, fields: Readonly<Record<string, FormulaType>>, resultType?: FormulaType, formulaKeys: ReadonlySet<string> = new Set()): CompiledFormula {
  const ast = parse(expression);
  const refs = new Set<string>();
  // 先找出对公式字段的引用（给出更明确的错误）/ report references to formula fields explicitly
  const walk = (n: Node): void => {
    if (n.t === 'ref' && formulaKeys.has(n.name)) throw new FormulaError('formula_ref', n.name);
    if (n.t === 'neg') walk(n.a);
    if (n.t === 'bin') {
      walk(n.a);
      walk(n.b);
    }
    if (n.t === 'call') n.args.forEach(walk);
  };
  walk(ast);
  const type = typeOf(ast, fields, refs);
  if (resultType && type !== resultType) throw new FormulaError('result_type', type);
  return { ast, type, refs: [...refs] };
}

// ---------------------------------------------------------------------------
// 计算 / evaluation
// ---------------------------------------------------------------------------

/** 定点除法（四舍五入）/ fixed-point division, half-up */
function divRound(n: bigint, d: bigint): bigint {
  const q = n / d;
  const r = n % d;
  if (r === 0n) return q;
  const neg = n < 0n !== d < 0n;
  const twice = (r < 0n ? -r : r) * 2n;
  return twice >= (d < 0n ? -d : d) ? (neg ? q - 1n : q + 1n) : q;
}

/** 定点数四舍五入到 n 位小数 / round fixed point to n decimals */
function roundTo(v: bigint, n: number): bigint {
  const step = 10n ** BigInt(DIGITS - Math.max(0, Math.min(DIGITS, n)));
  return divRound(v, step) * step;
}

/** 定点数 → 十进制文本 / fixed point → decimal text */
function formatDecimal(v: bigint, decimals: number): string {
  const r = roundTo(v, decimals);
  const neg = r < 0n;
  const abs = neg ? -r : r;
  const int = abs / SCALE;
  const frac = (abs % SCALE).toString().padStart(DIGITS, '0').slice(0, decimals);
  const text = decimals > 0 ? `${int}.${frac}` : `${int}`;
  return neg && /[1-9]/.test(text) ? `-${text}` : text;
}

const DAY_MS = 86_400_000;
const dayNumber = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) / DAY_MS;
const fromDayNumber = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);
const isDate = (v: Value): v is DateValue => typeof v === 'object' && v !== null;
const blank = (v: Value) => v === null || v === '';
const asText = (v: Value): string => (v === null ? '' : typeof v === 'bigint' ? formatDecimal(v, DIGITS).replace(/\.?0+$/, '') || '0' : isDate(v) ? v.date : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : v);
const capText = (s: string) => (s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) : s);

/** 比较两个非空的同类值 / compare two non-blank values of one type */
function cmp(a: Value, b: Value): number {
  if (typeof a === 'bigint' && typeof b === 'bigint') return a < b ? -1 : a > b ? 1 : 0;
  if (isDate(a) && isDate(b)) return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
  const x = String(a);
  const y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

function evaluate(node: Node, get: (name: string) => Value, today: string): Value {
  const ev = (n: Node) => evaluate(n, get, today);
  switch (node.t) {
    case 'num':
    case 'str':
    case 'bool':
      return node.v;
    case 'ref':
      return get(node.name);
    case 'neg': {
      const a = ev(node.a);
      return typeof a === 'bigint' ? -a : null;
    }
    case 'bin': {
      const a = ev(node.a);
      const b = ev(node.b);
      switch (node.op) {
        case '&':
          return capText(asText(a) + asText(b));
        case '=':
        case '<>': {
          // 空值等于空值与空文本 / blank equals blank and empty text
          let eq: boolean;
          if (blank(a) || blank(b)) eq = blank(a) && blank(b);
          else eq = typeof a === 'boolean' ? a === b : cmp(a, b) === 0;
          return node.op === '=' ? eq : !eq;
        }
        case '<':
        case '<=':
        case '>':
        case '>=': {
          if (blank(a) || blank(b)) return null;
          const c = cmp(a, b);
          return node.op === '<' ? c < 0 : node.op === '<=' ? c <= 0 : node.op === '>' ? c > 0 : c >= 0;
        }
      }
      if (a === null || b === null) return null;
      if (typeof a === 'bigint' && typeof b === 'bigint') {
        if (node.op === '+') return a + b;
        if (node.op === '-') return a - b;
        if (node.op === '*') return divRound(a * b, SCALE);
        return b === 0n ? null : divRound(a * SCALE, b);
      }
      // 日期运算（天数取整）/ date arithmetic (whole days)
      if (isDate(a) && isDate(b)) return BigInt(dayNumber(a.date) - dayNumber(b.date)) * SCALE;
      const date = isDate(a) ? a : (b as DateValue);
      const days = Number(divRound((isDate(a) ? b : a) as bigint, SCALE));
      return { date: fromDayNumber(dayNumber(date.date) + (node.op === '-' ? -days : days)) };
    }
    case 'call':
      return call(node.fn, node.args, ev, today);
  }
}

function call(fn: string, args: Node[], ev: (n: Node) => Value, today: string): Value {
  const nums = () => args.map(ev).filter((v): v is bigint => typeof v === 'bigint');
  switch (fn) {
    case 'IF': {
      // 只计算选中的分支 / only the chosen branch is evaluated
      const c = ev(args[0]!);
      return c === true ? ev(args[1]!) : args[2] ? ev(args[2]) : null;
    }
    case 'AND':
      return args.every((a) => ev(a) === true);
    case 'OR':
      return args.some((a) => ev(a) === true);
    case 'NOT': {
      const v = ev(args[0]!);
      return v === null ? null : !v;
    }
    case 'ISBLANK':
      return blank(ev(args[0]!));
    case 'IFBLANK': {
      const v = ev(args[0]!);
      return blank(v) ? ev(args[1]!) : v;
    }
    case 'ROUND': {
      const v = ev(args[0]!);
      const d = args[1] ? ev(args[1]) : 0n;
      if (typeof v !== 'bigint' || typeof d !== 'bigint') return null;
      return roundTo(v, Number(divRound(d, SCALE)));
    }
    case 'ABS': {
      const v = ev(args[0]!);
      return typeof v === 'bigint' ? (v < 0n ? -v : v) : null;
    }
    case 'MIN':
    case 'MAX': {
      const list = nums();
      if (!list.length) return null;
      return list.reduce((m, x) => (fn === 'MIN' ? (x < m ? x : m) : x > m ? x : m));
    }
    case 'LEN': {
      const v = ev(args[0]!);
      return BigInt([...asText(v)].length) * SCALE;
    }
    case 'UPPER':
    case 'LOWER':
    case 'TRIM': {
      const v = ev(args[0]!);
      if (v === null) return null;
      const s = asText(v);
      return fn === 'UPPER' ? s.toUpperCase() : fn === 'LOWER' ? s.toLowerCase() : s.trim();
    }
    case 'CONCAT':
      return capText(args.map((a) => asText(ev(a))).join(''));
    case 'TEXT': {
      const v = ev(args[0]!);
      return v === null ? null : asText(v);
    }
    case 'TODAY':
      return { date: today };
    case 'DAYS': {
      const a = ev(args[0]!);
      const b = ev(args[1]!);
      return isDate(a) && isDate(b) ? BigInt(dayNumber(a.date) - dayNumber(b.date)) * SCALE : null;
    }
    case 'ADDDAYS': {
      const d = ev(args[0]!);
      const n = ev(args[1]!);
      return isDate(d) && typeof n === 'bigint' ? { date: fromDayNumber(dayNumber(d.date) + Number(divRound(n, SCALE))) } : null;
    }
    case 'YEAR':
    case 'MONTH':
    case 'DAY': {
      const d = ev(args[0]!);
      if (!isDate(d)) return null;
      const part = fn === 'YEAR' ? d.date.slice(0, 4) : fn === 'MONTH' ? d.date.slice(5, 7) : d.date.slice(8, 10);
      return BigInt(Number(part)) * SCALE;
    }
  }
  return null;
}

/** 记录中的原始值 → 计算值（按字段类型）/ raw record value → runtime value by field type */
function toValue(raw: unknown, type: FormulaType): Value {
  if (raw === null || raw === undefined) return null;
  switch (type) {
    case 'NUMBER': {
      const v = parseDecimal(typeof raw === 'number' ? String(raw) : String(raw));
      return v;
    }
    case 'DATE': {
      const s = raw instanceof Date ? raw.toISOString() : String(raw);
      return /^\d{4}-\d{2}-\d{2}/.test(s) ? { date: s.slice(0, 10) } : null;
    }
    case 'BOOLEAN':
      return typeof raw === 'boolean' ? raw : null;
    default: {
      const s = String(raw);
      return s === '' ? null : s;
    }
  }
}

/** 公式字段的定义 / a formula field definition */
export interface FormulaDef {
  formulaExpression: string | null;
  formulaResultType: string | null;
  formulaDecimals: number | null;
}

/**
 * 计算记录上的公式字段。结果：数字为按小数位数格式化的文本，日期为 YYYY-MM-DD，是/否为布尔，文本为字符串；无法计算、
 * 公式已失效（如引用的字段被删除）或引用了对当前用户隐藏的字段时为 null。
 * Evaluate a formula field on a record. Numbers come back as text with the field's decimals, dates as YYYY-MM-DD,
 * booleans as booleans and text as strings; null when blank, when the formula no longer compiles (a referenced field
 * was deleted) or when it references a field hidden from the current user.
 * @param fields 可引用的字段 → 类型 / referable fields → types
 * @param opts.hidden 字段名是否对当前用户隐藏 / whether a field name is hidden from the current user
 * @param opts.today 今天（YYYY-MM-DD）/ today's date
 */
export function formulaValue(
  def: FormulaDef,
  record: Record<string, unknown>,
  fields: Readonly<Record<string, FormulaType>>,
  opts: { today: string; hidden?: (name: string) => boolean },
): string | boolean | null {
  if (!def.formulaExpression || !def.formulaResultType) return null;
  let compiled: CompiledFormula;
  try {
    compiled = compileFormula(def.formulaExpression, fields, def.formulaResultType as FormulaType);
  } catch {
    return null;
  }
  if (opts.hidden && compiled.refs.some((r) => opts.hidden!(r))) return null;
  const custom = (record.custom && typeof record.custom === 'object' ? record.custom : {}) as Record<string, unknown>;
  const get = (name: string): Value => toValue(isCustomKey(name) ? custom[name] : record[name], fields[name]!);
  const v = evaluate(compiled.ast, get, opts.today);
  if (v === null) return null;
  switch (compiled.type) {
    case 'NUMBER':
      return typeof v === 'bigint' ? formatDecimal(v, def.formulaDecimals ?? 2) : null;
    case 'DATE':
      return isDate(v) ? v.date : null;
    case 'BOOLEAN':
      return typeof v === 'boolean' ? v : null;
    default:
      return typeof v === 'string' && v !== '' ? v : null;
  }
}

/** 是否为自定义字段键 / whether a name is a custom field key */
export const isCustomKey = (name: string) => /^cf_[0-9a-z]{8}$/.test(name);

// ---------------------------------------------------------------------------
// 可引用的字段 / referable fields
// ---------------------------------------------------------------------------

/** 公式可用的对象 / entities with formula fields */
export type FormulaEntity = 'LEAD' | 'ACCOUNT' | 'CONTACT' | 'DEAL';

/** 可引用的标准字段：名称、类型与显示名称的文案 key / referable standard fields: name, type and label key */
export const FORMULA_STANDARD_FIELDS: Record<FormulaEntity, { name: string; type: FormulaType; label: string }[]> = {
  LEAD: [
    { name: 'name', type: 'TEXT', label: 'leads.name' },
    { name: 'company', type: 'TEXT', label: 'leads.company' },
    { name: 'title', type: 'TEXT', label: 'leads.jobTitle' },
    { name: 'email', type: 'TEXT', label: 'leads.email' },
    { name: 'phone', type: 'TEXT', label: 'leads.phone' },
    { name: 'mobile', type: 'TEXT', label: 'leads.mobile' },
    { name: 'source', type: 'TEXT', label: 'leads.source' },
    { name: 'status', type: 'TEXT', label: 'leads.status' },
    { name: 'score', type: 'NUMBER', label: 'scoring.score' },
    { name: 'createdAt', type: 'DATE', label: 'common.createdAt' },
  ],
  ACCOUNT: [
    { name: 'name', type: 'TEXT', label: 'accounts.name' },
    { name: 'industry', type: 'TEXT', label: 'accounts.industry' },
    { name: 'phone', type: 'TEXT', label: 'accounts.phone' },
    { name: 'website', type: 'TEXT', label: 'accounts.website' },
    { name: 'address', type: 'TEXT', label: 'accounts.address' },
    { name: 'score', type: 'NUMBER', label: 'scoring.score' },
    { name: 'createdAt', type: 'DATE', label: 'common.createdAt' },
  ],
  CONTACT: [
    { name: 'name', type: 'TEXT', label: 'contacts.name' },
    { name: 'title', type: 'TEXT', label: 'contacts.title' },
    { name: 'phone', type: 'TEXT', label: 'contacts.phone' },
    { name: 'email', type: 'TEXT', label: 'contacts.email' },
    { name: 'isPrimary', type: 'BOOLEAN', label: 'contacts.isPrimary' },
    { name: 'score', type: 'NUMBER', label: 'scoring.score' },
    { name: 'createdAt', type: 'DATE', label: 'common.createdAt' },
  ],
  DEAL: [
    { name: 'name', type: 'TEXT', label: 'deals.name' },
    { name: 'amount', type: 'NUMBER', label: 'deals.amount' },
    { name: 'currency', type: 'TEXT', label: 'deals.currency' },
    { name: 'stage', type: 'TEXT', label: 'deals.stage' },
    { name: 'expectedCloseDate', type: 'DATE', label: 'deals.expectedCloseDate' },
    { name: 'score', type: 'NUMBER', label: 'scoring.score' },
    { name: 'createdAt', type: 'DATE', label: 'common.createdAt' },
  ],
};

/** 自定义字段类型 → 公式类型（公式字段不可引用，返回 null）/ custom field type → formula type (formula fields: null) */
export function customFieldFormulaType(type: string): FormulaType | null {
  switch (type) {
    case 'NUMBER':
    case 'CURRENCY':
    case 'PERCENT':
      return 'NUMBER';
    case 'DATE':
      return 'DATE';
    case 'CHECKBOX':
      return 'BOOLEAN';
    case 'FORMULA':
    case 'LOOKUP':
    case 'MULTI_PICKLIST':
    case 'USER':
      // 公式与查找字段不可引用 / formulas and lookups cannot be referenced
      return null;
    default:
      return 'TEXT';
  }
}

/**
 * 对象中可引用的字段 → 类型（标准字段与非公式的自定义字段，含停用的）。
 * Referable fields of an entity → types (standard fields and non-formula custom fields, inactive ones included).
 */
export function formulaFieldTypes(entity: FormulaEntity, customDefs: readonly { key: string; type: string }[]): Record<string, FormulaType> {
  const out: Record<string, FormulaType> = {};
  for (const f of FORMULA_STANDARD_FIELDS[entity]) out[f.name] = f.type;
  for (const d of customDefs) {
    const t = customFieldFormulaType(d.type);
    if (t) out[d.key] = t;
  }
  return out;
}
