/**
 * 极简 .xlsx 读取（导入使用，不依赖第三方库）：用 zlib 解压 zip 中需要的条目，读取第一个工作表为字符串表格。
 * - 支持共享字符串、内联字符串、数字、布尔与公式的计算结果；按单元格引用定位，缺失的单元格为空串。
 * - 防护：文件与解压后的大小有上限（防压缩炸弹），只解压需要的条目，只接受存储与 deflate 两种压缩方式。
 * - 数字按 Excel 保存的文本原样返回；日期在 Excel 中是序列号，由调用方按目标字段转换（见 excelSerialToDate）。
 * Minimal .xlsx reader (used by imports, no third-party library): unzips the needed entries with zlib and reads the
 * first worksheet as a string table. Shared strings, inline strings, numbers, booleans and formula results are
 * supported; cells are placed by reference and missing ones are empty. Guards: capped file and unzipped sizes (no zip
 * bombs), only the needed entries are inflated, only stored and deflate entries are accepted. Numbers come back as
 * Excel stored them; dates are serial numbers converted by the caller for date fields (see excelSerialToDate).
 */
import { inflateRawSync } from 'node:zlib';
import { ApiError } from './errors';

/** 单个条目解压后的上限 / max unzipped size of one entry */
const MAX_ENTRY = 30_000_000;

const bad = (code: string) => new ApiError(400, 'VALIDATION_ERROR', 'Invalid Excel file', { file: [code] });

/** zip 中央目录 → 条目（名称、压缩方式、位置）/ zip central directory → entries */
function entries(buf: Buffer): Map<string, { method: number; size: number; offset: number; compressed: number }> {
  // 结尾记录在最后 64KB 内 / the end record lies within the last 64 KB
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw bad('not_xlsx');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, { method: number; size: number; offset: number; compressed: number }>();
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw bad('not_xlsx');
    const method = buf.readUInt16LE(p + 10);
    const compressed = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extra = buf.readUInt16LE(p + 30);
    const comment = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    out.set(name, { method, size, offset: local, compressed });
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

/** 读取一个条目（不存在时 null）/ read one entry (null when absent) */
function read(buf: Buffer, list: ReturnType<typeof entries>, name: string): string | null {
  const e = list.get(name);
  if (!e) return null;
  if (e.size > MAX_ENTRY) throw bad('too_large');
  if (e.offset + 30 > buf.length || buf.readUInt32LE(e.offset) !== 0x04034b50) throw bad('not_xlsx');
  const start = e.offset + 30 + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28);
  const data = buf.subarray(start, start + e.compressed);
  if (e.method === 0) return data.toString('utf8');
  if (e.method !== 8) throw bad('unsupported_compression');
  try {
    return inflateRawSync(data, { maxOutputLength: MAX_ENTRY }).toString('utf8');
  } catch {
    throw bad('too_large');
  }
}

/** XML 实体还原 / decode XML entities */
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e: string) =>
    e === 'amp' ? '&' : e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'quot' ? '"' : e === 'apos' ? "'" : String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)),
  );

/** 一段 XML 中全部 <t> 的文本 / all <t> text in an XML fragment */
const texts = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decode(m[1]!)).join('');

/** 列字母 → 从 0 开始的序号 / column letters → zero-based index */
const colIndex = (letters: string) => [...letters].reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0) - 1;

/**
 * 读取第一个工作表为字符串表格（去掉末尾的空行）。
 * Read the first worksheet as a string table (trailing empty rows dropped).
 * @throws ApiError 400 不是有效的 Excel 文件 / not a valid Excel file
 */
export function readXlsx(buf: Buffer): string[][] {
  const list = entries(buf);
  const workbook = read(buf, list, 'xl/workbook.xml');
  if (!workbook) throw bad('not_xlsx');
  // 第一个工作表 → 关系 → 文件路径 / first sheet → relationship → file path
  const rid = /<sheet\b[^>]*\br:id="([^"]+)"/.exec(workbook)?.[1];
  const rels = read(buf, list, 'xl/_rels/workbook.xml.rels') ?? '';
  const target = rid ? new RegExp(`<Relationship\\b[^>]*\\bId="${rid}"[^>]*\\bTarget="([^"]+)"`).exec(rels)?.[1] ?? new RegExp(`<Relationship\\b[^>]*\\bTarget="([^"]+)"[^>]*\\bId="${rid}"`).exec(rels)?.[1] : undefined;
  const path = target ? (target.startsWith('/') ? target.slice(1) : `xl/${target}`) : 'xl/worksheets/sheet1.xml';
  const sheet = read(buf, list, path);
  if (!sheet) throw bad('not_xlsx');
  const shared = [...(read(buf, list, 'xl/sharedStrings.xml') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1]!));

  const table: string[][] = [];
  for (const row of sheet.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = Number(/\br="(\d+)"/.exec(row[1]!)?.[1] ?? table.length + 1) - 1;
    const cells: string[] = [];
    for (const c of (row[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1]!;
      const ref = /\br="([A-Z]+)\d+"/.exec(attrs)?.[1];
      const idx = ref ? colIndex(ref) : cells.length;
      const type = /\bt="([^"]+)"/.exec(attrs)?.[1];
      const body = c[2] ?? '';
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let value = '';
      if (type === 's') value = shared[Number(v)] ?? '';
      else if (type === 'inlineStr') value = texts(body);
      else if (v !== undefined) value = decode(v);
      while (cells.length < idx) cells.push('');
      cells[idx] = value;
    }
    while (table.length < r) table.push([]);
    table[r] = cells;
  }
  while (table.length && table[table.length - 1]!.every((c) => !c.trim())) table.pop();
  return table;
}

/**
 * Excel 日期序列号 → YYYY-MM-DD（1900 日期系统；不是合理的序列号时返回 null）。
 * Excel date serial → YYYY-MM-DD (1900 date system; null for implausible serials).
 */
export function excelSerialToDate(text: string): string | null {
  if (!/^\d{1,6}(\.\d+)?$/.test(text)) return null;
  const n = Math.floor(Number(text));
  if (n < 1 || n > 2_958_465) return null;
  return new Date(Date.UTC(1899, 11, 30) + n * 86_400_000).toISOString().slice(0, 10);
}
