/**
 * 手册转 Word：把《使用手册》（docs/manual）与《运维手册》（docs/ops）的 Markdown 章节逐章转换为 Word（各自的 word/ 目录），
 * 并各合并生成一本全册（封面、自动目录、每章另起一页）。
 * 支持手册用到的 Markdown 子集：标题（# 至 ####）、段落、无序与有序列表（含缩进层级）、表格、引用、代码块，以及行内的
 * 粗体、行内代码与链接（链接只保留文字），以及独占一行的图片 ![图题](images/x.png)（按页宽缩放，图题显示在图下方）。手册内容更新后重新运行即可，Word 版本不单独编辑。
 * Manual to Word: converts each Markdown chapter of the user manual (docs/manual) and the operations manual
 * (docs/ops) into Word (each word/ directory) and builds one full volume per manual (cover, automatic contents, each
 * chapter on a new page). Supports the Markdown subset the manual uses: headings (# to ####), paragraphs, bullet and numbered lists
 * (with indent levels), tables, quotes, code blocks, inline bold, inline code and links (text only), and images on
 * their own line ![caption](images/x.png) (scaled to the page width, caption below). Re-run after
 * editing the manual; the Word files are never edited by hand.
 *
 * 用法 / usage: node scripts/manual-to-word.mjs
 */
import { readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  AlignmentType, BorderStyle, ImageRun, Document, Footer, HeadingLevel, LevelFormat, Packer, PageBreak, PageNumber, Paragraph,
  ShadingType, Table, TableCell, TableOfContents, TableRow, TextRun, WidthType,
} from 'docx';

const root = resolve(import.meta.dirname, '..');

const FONT = { ascii: 'Arial', hAnsi: 'Arial', eastAsia: 'Microsoft YaHei', cs: 'Arial' };
const MONO = { ascii: 'Consolas', hAnsi: 'Consolas', eastAsia: 'Microsoft YaHei', cs: 'Consolas' };
/** A4 内容宽度（左右各 1 英寸）/ A4 content width with 1-inch margins */
const CONTENT_WIDTH = 11906 - 2 * 1440;

/** 行内格式：**粗体**、`代码`、[文字](链接) / inline formatting */
function inline(text, base = {}) {
  const runs = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) runs.push(new TextRun({ text: text.slice(last, m.index), font: FONT, ...base }));
    const t = m[0];
    if (t.startsWith('**')) runs.push(new TextRun({ text: t.slice(2, -2), bold: true, font: FONT, ...base }));
    else if (t.startsWith('`')) runs.push(new TextRun({ text: t.slice(1, -1), font: MONO, shading: { type: ShadingType.CLEAR, fill: 'F2F2F2', color: 'auto' }, ...base }));
    else runs.push(new TextRun({ text: t.slice(1, t.indexOf('](')), font: FONT, color: '1F5FBF', ...base }));
    last = m.index + t.length;
  }
  if (last < text.length) runs.push(new TextRun({ text: text.slice(last), font: FONT, ...base }));
  return runs;
}

/** PNG 尺寸（像素）/ PNG size in pixels */
function pngSize(buf) {
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** 图片段落与图题：按内容宽度等比缩放 / an image paragraph and its caption, scaled to the content width */
function image(caption, path, dir) {
  const data = readFileSync(join(dir, path));
  const { width, height } = pngSize(data);
  // 内容宽度 DXA 转像素（96 DPI）/ content width from DXA to pixels at 96 DPI
  const maxWidth = Math.floor((CONTENT_WIDTH / 1440) * 96);
  const w = Math.min(maxWidth, width);
  const h = Math.round((height * w) / width);
  return [
    new Paragraph({ alignment: AlignmentType.CENTER, keepNext: true, spacing: { before: 120, after: 60 }, children: [new ImageRun({ type: 'png', data, transformation: { width: w, height: h }, altText: { title: caption, description: caption, name: caption } })] }),
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 200 }, children: [new TextRun({ text: caption, font: FONT, size: 18, color: '595959' })] }),
  ];
}

/** 表格 / a table */
function table(rows) {
  const cols = rows[0].length;
  const width = Math.floor(CONTENT_WIDTH / cols);
  const border = { style: BorderStyle.SINGLE, size: 4, color: 'BFBFBF' };
  const borders = { top: border, bottom: border, left: border, right: border };
  return new Table({
    width: { size: width * cols, type: WidthType.DXA },
    columnWidths: Array(cols).fill(width),
    rows: rows.map((cells, r) =>
      new TableRow({
        tableHeader: r === 0,
        children: Array.from({ length: cols }, (_, c) =>
          new TableCell({
            width: { size: width, type: WidthType.DXA },
            borders,
            shading: r === 0 ? { type: ShadingType.CLEAR, fill: 'E8EEF8', color: 'auto' } : undefined,
            margins: { top: 60, bottom: 60, left: 100, right: 100 },
            children: [new Paragraph({ children: inline((cells[c] ?? '').trim(), r === 0 ? { bold: true } : {}) })],
          }),
        ),
      }),
    ),
  });
}

/** Markdown 转段落列表 / Markdown to document blocks */
/** @param dir Markdown 文件所在目录（解析图片路径）/ the Markdown file's directory (resolves image paths) */
function convert(md, dir) {
  const blocks = [];
  const lines = md.split('\n');
  let i = 0;
  // 每个有序列表单独编号：遇到非列表内容后，下一个有序列表换一个编号实例 / each ordered list restarts: a new instance after non-list content
  let instance = 0;
  let inList = false;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const isList = /^(\s*)([-*]|\d+\.) /.test(line);
    if (!isList) inList = false;
    if (line.startsWith('```')) {
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) {
        blocks.push(new Paragraph({ children: [new TextRun({ text: lines[i], font: MONO, size: 18 })], shading: { type: ShadingType.CLEAR, fill: 'F5F5F5', color: 'auto' }, spacing: { after: 0 } }));
        i++;
      }
      i++;
      continue;
    }
    const img = /^!\[([^\]]*)\]\(([^)]+\.png)\)\s*$/.exec(line.trim());
    if (img) {
      blocks.push(...image(img[1], img[2], dir));
      i++;
      continue;
    }
    const h = /^(#{1,4}) (.*)$/.exec(line);
    if (h) {
      const level = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4][h[1].length - 1];
      blocks.push(new Paragraph({ heading: level, children: inline(h[2]) }));
      i++;
      continue;
    }
    if (line.startsWith('|')) {
      const rows = [];
      while (i < lines.length && lines[i].startsWith('|')) {
        if (!/^\|[\s:|-]+\|$/.test(lines[i].trim())) rows.push(lines[i].trim().replace(/^\||\|$/g, '').split('|'));
        i++;
      }
      blocks.push(table(rows));
      blocks.push(new Paragraph({ children: [], spacing: { after: 60 } }));
      continue;
    }
    const li = /^(\s*)([-*]|\d+\.) (.*)$/.exec(line);
    if (li) {
      const level = Math.min(2, Math.floor(li[1].length / 2));
      const ordered = /\d/.test(li[2]);
      if (!inList) instance += 1;
      inList = true;
      blocks.push(new Paragraph({ numbering: ordered ? { reference: 'num', level, instance } : { reference: 'bullet', level }, children: inline(li[3]), spacing: { after: 60 } }));
      i++;
      continue;
    }
    if (line.startsWith('>')) {
      blocks.push(new Paragraph({ children: inline(line.replace(/^>\s?/, ''), { italics: true, color: '595959' }), indent: { left: 360 }, border: { left: { style: BorderStyle.SINGLE, size: 12, color: '1F5FBF', space: 8 } } }));
      i++;
      continue;
    }
    // 普通段落（连续行合并）/ a paragraph (consecutive lines joined)
    let text = line.trim();
    i++;
    while (i < lines.length && lines[i].trim() && !/^(#|\||```|>|!\[|\s*([-*]|\d+\.) )/.test(lines[i])) text += lines[i++].trim();
    blocks.push(new Paragraph({ children: inline(text), spacing: { after: 120 } }));
  }
  return blocks;
}

const heading = (size, before, after) => ({ run: { font: FONT, size, bold: true, color: '1F3864' }, paragraph: { spacing: { before, after }, keepNext: true } });
function document(sections, title) {
  return new Document({
    creator: '永联CRM',
    title,
    // 打开时更新目录 / refresh the contents on open
    features: { updateFields: true },
    styles: {
      default: { document: { run: { font: FONT, size: 22 }, paragraph: { spacing: { line: 312 } } } },
      paragraphStyles: [
        { id: 'Title', name: 'Title', basedOn: 'Normal', next: 'Normal', run: { font: FONT, size: 40, bold: true, color: '1F3864' }, paragraph: { spacing: { before: 0, after: 240 }, keepNext: true } },
        // 章标题另起一页 / chapter titles start a new page
        { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', run: { font: FONT, size: 36, bold: true, color: '1F3864' }, paragraph: { spacing: { before: 0, after: 240 }, keepNext: true, pageBreakBefore: true } },
        { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', ...heading(28, 360, 160) },
        { id: 'Heading3', name: 'Heading 3', basedOn: 'Normal', next: 'Normal', ...heading(24, 240, 120) },
        { id: 'Heading4', name: 'Heading 4', basedOn: 'Normal', next: 'Normal', ...heading(22, 200, 100) },
      ],
    },
    numbering: {
      config: [
        { reference: 'bullet', levels: [0, 1, 2].map((level) => ({ level, format: LevelFormat.BULLET, text: ['●', '○', '■'][level], alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 420 * (level + 1), hanging: 280 } } } })) },
        { reference: 'num', levels: [0, 1, 2].map((level) => ({ level, format: LevelFormat.DECIMAL, text: `%${level + 1}.`, alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 420 * (level + 1), hanging: 300 } } } })) },
      ],
    },
    sections: sections.map((children) => ({
      properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 } } },
      footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: `${title} · 第 `, font: FONT, size: 18, color: '808080' }), new TextRun({ children: [PageNumber.CURRENT], font: FONT, size: 18, color: '808080' }), new TextRun({ text: ' 页', font: FONT, size: 18, color: '808080' })] })] }) },
      children,
    })),
  });
}

/** 两本手册 / the two manuals */
const VOLUMES = [
  { dir: join(root, 'docs', 'manual'), title: '永联CRM 使用手册', subtitle: '从新公司开通、员工入职到日常使用', file: '永联CRM使用手册（全册）.docx' },
  { dir: join(root, 'docs', 'ops'), title: '永联CRM 运维手册', subtitle: '平台运营、发布、备份、例行检查与故障处理', file: '永联CRM运维手册（全册）.docx' },
];

for (const vol of VOLUMES) {
  const out = join(vol.dir, 'word');
  mkdirSync(out, { recursive: true });
  const chapters = readdirSync(vol.dir).filter((f) => /^\d\d-.*\.md$/.test(f)).sort();
  const all = [];
  for (const f of chapters) {
    const blocks = convert(readFileSync(join(vol.dir, f), 'utf8'), vol.dir);
    writeFileSync(join(out, f.replace(/\.md$/, '.docx')), await Packer.toBuffer(document([blocks], vol.title)));
    all.push(...blocks);
    console.log('已生成 / generated:', f.replace(/\.md$/, '.docx'));
  }
  // 全册：封面 + 目录 + 各章（每章另起一页）/ the full volume: cover, contents, chapters (each on a new page)
  const cover = [
    new Paragraph({ children: [], spacing: { before: 3000 } }),
    new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: vol.title, font: FONT, size: 56, bold: true, color: '1F3864' })] }),
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 240 }, children: [new TextRun({ text: vol.subtitle, font: FONT, size: 30, color: '404040' })] }),
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 1200 }, children: [new TextRun({ text: '系统地址：https://yonlink-crm.ixai.online', font: FONT, size: 22 })] }),
    new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: `版本日期：${new Date().toISOString().slice(0, 10)}`, font: FONT, size: 22 })] }),
    new Paragraph({ children: [new PageBreak()] }),
    new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: '目录', font: FONT, size: 36, bold: true, color: '1F3864' })] }),
    new TableOfContents('目录', { hyperlink: true, headingStyleRange: '1-2' }),
  ];
  writeFileSync(join(out, vol.file), await Packer.toBuffer(document([[...cover, ...all]], vol.title)));
  console.log('已生成 / generated:', vol.file);
}
