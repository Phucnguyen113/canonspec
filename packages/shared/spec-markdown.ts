// The Markdown subset spec logic is written in. Parsed once here and rendered by
// packages/viewer (/view + the exported HTML); the apps/web authoring editor loads through the
// same parser (spec-markdown-doc.ts -> Tiptap), so what an author edits is what a customer reads.
//
// Deliberately small and hand-written: packages/viewer's build is inlined into every exported
// HTML file, so a Markdown library there is a library in every export. The subset is also
// chosen to match what search-spec.ts's stripMarkdown removes -- a construct this parser
// understands but search does not strip would leave markup in search_spec snippets.
//
// Legacy content is plain text with `・` bullets; a single newline is therefore a line break
// (GFM `breaks: true`), and `* ` / `+ ` are NOT list markers (authors write "* bắt buộc").
// For the same reason `*x*` is italic only where a word could start and end (see emphasisEnd),
// and `> 100` is a comparison, not a quote (see quoteContent).

import { parseSpecRefHref, type SpecRefKind } from './spec-ref';

export type SpecMdInline =
  | { t: 'text'; v: string }
  | { t: 'strong'; c: SpecMdInline[] }
  | { t: 'em'; c: SpecMdInline[] }
  | { t: 'del'; c: SpecMdInline[] }
  | { t: 'code'; v: string }
  | { t: 'link'; href: string; c: SpecMdInline[] }
  // A tham chiếu spec (spec-ref.ts). Its own variant, never a `link`: SAFE_HREF_RE stays exactly
  // as strict as before, and the label is taken raw rather than parsed as inline Markdown --
  // it is a stored display string, not author formatting.
  | { t: 'ref'; kind: SpecRefKind; id: string; label: string }
  | { t: 'br' };

export interface SpecMdListItem {
  c: SpecMdInline[];
  sub?: SpecMdList;
}

export interface SpecMdList {
  t: 'ul' | 'ol';
  start: number;
  items: SpecMdListItem[];
}

export interface SpecMdTable {
  t: 'table';
  head: SpecMdInline[][];
  rows: SpecMdInline[][][];
}

/** A closed ``` block, its lines exactly as written: a diagram's `<br/>` or `*` is not spec
 * Markdown. `info` is what follows the opening backticks (`mermaid`), '' when nothing does. */
export interface SpecMdCode {
  t: 'code';
  info: string;
  v: string;
}

/** Holds paragraphs, headings, lists and code; a quote or table inside a quote stays paragraph text. */
export interface SpecMdQuote {
  t: 'quote';
  c: SpecMdBlock[];
}

export type SpecMdBlock =
  | { t: 'p'; c: SpecMdInline[] }
  | { t: 'h'; level?: number; c: SpecMdInline[] }
  | SpecMdList
  | SpecMdTable
  | SpecMdCode
  | SpecMdQuote;

const HEADING_RE = /^[ \t]{0,3}(#{1,6})[ \t]+(.*)$/;
const LIST_RE = /^([ \t]*)(-|(\d{1,9})\.)[ \t]+(.*)$/;
const QUOTE_RE = /^[ \t]{0,3}>(?:[ \t](.*))?$/;
const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,})([^`]*)$/;
const FENCE_CLOSE_RE = /^[ \t]{0,3}(`{3,})[ \t]*$/;
const BR_RE = /^<br\s*\/?>/i;
const LEADING_WS_RE = /^[ \t]*/;
const TABLE_ROW_RE = /^[ \t]{0,3}\|/;
const TABLE_SEPARATOR_RE = /^[ \t]{0,3}\|(?:[ \t]*:?-+:?[ \t]*\|)*[ \t]*:?-+:?[ \t]*\|?[ \t]*$/;
// A code span is one token, so a pipe inside it is not a cell border; `\|` outside one is a
// literal pipe. A lone backtick or backslash is text.
const TABLE_TOKEN_RE = /`[^`]+`|\\\||\||[^|`\\]+|[`\\]/g;
export const LINK_RE = /^\[([^\]]*)\]\(([^)\s]*)\)/;
const SAFE_HREF_RE = /^(?:https?:|mailto:)/i;

/** Whether a code block is a Mermaid diagram, by the first word of its info string. */
export function isMermaidInfo(info: string): boolean {
  return /^mermaid(?![^\s{])/i.test(info);
}

/** A code block's source. Its fence is longer than any line of the code that would close it. */
export function formatSpecCode(info: string, code: string): string {
  const longest = Math.max(2, ...code.split('\n').map((line) => FENCE_CLOSE_RE.exec(line)?.[1].length ?? 0));
  const fence = '`'.repeat(longest + 1);
  // A backtick in the info string would stop the line from opening a block.
  return `${fence}${info.replace(/[`\r\n]/g, '').trim()}\n${code}\n${fence}`;
}

/** How parseSpecInline treats a `[label](href)`: a spec ref, a safe link, or plain label text. */
export function classifyLinkHref(href: string): 'ref' | 'link' | 'text' {
  if (parseSpecRefHref(href)) return 'ref';
  return SAFE_HREF_RE.test(href) ? 'link' : 'text';
}

// Where a word may start or end: beside a space, punctuation or a symbol.
const WORD_EDGE_RE = /[\s\p{P}\p{S}]/u;
// Never the first character of an italic (`Tên*, Loại*`, `*.md`), never the last (`(*1) … (*2)`).
const NOT_FIRST_RE = /[\s、。，．,.;:!?！？：；)\]}」』）】〕>＞・/／]/;
const NOT_LAST_RE = /[\s(\[{「『（【〔<＜]/;

/** The index after the code span or link that starts at `i`; `i` itself when there is none. */
function skipAtom(src: string, i: number): number {
  if (src[i] === '`') {
    const end = src.indexOf('`', i + 1);
    return end > i + 1 ? end + 1 : i;
  }
  return src[i] === '[' ? i + (LINK_RE.exec(src.slice(i))?.[0].length ?? 0) : i;
}

function starRun(src: string, i: number): number {
  let n = 0;
  while (src[i + n] === '*') n += 1;
  return n;
}

/** The index of the `*` closing the italic opened at `open`, or -1. Stricter than CommonMark on
 * purpose: a lone `*` marks a required field in these texts (`*必須`, `名前*と分類*`), and reading a
 * pair of those as italic would hide them. */
export function emphasisEnd(src: string, open: number): number {
  const openRun = starRun(src, open);
  if (openRun !== 1 && openRun !== 3) return -1;
  if (open > 0 && !WORD_EDGE_RE.test(src[open - 1])) return -1;
  if (open + 1 >= src.length || NOT_FIRST_RE.test(src[open + 1])) return -1;
  let inStrong = false;
  // A `*` inside a bracket opened in the italic does not close it: `*(PM Abc* JP, Q1)*`.
  let brackets = 0;
  let i = open + 1;
  while (i < src.length) {
    if (src[i] !== '*') {
      if (src[i] === '(' || src[i] === '（') brackets += 1;
      else if ((src[i] === ')' || src[i] === '）') && brackets > 0) brackets -= 1;
      i = Math.max(skipAtom(src, i), i + 1);
      continue;
    }
    const run = starRun(src, i);
    if (run === 1 || run === 3) {
      // Of three, two belong to a strong: the one open inside the italic, or one that follows it.
      const end = run === 3 && inStrong ? i + 2 : i;
      const closes = brackets === 0 && !NOT_LAST_RE.test(src[i - 1]) && (end + 1 === src.length || WORD_EDGE_RE.test(src[end + 1]));
      if (closes && !(run === 1 && inStrong)) return end;
      // `***a* b**`: this one closes an italic inside the strong, so the strong is the outer mark.
      if (closes && openRun === 3) return -1;
    }
    if (run === 2 || run === 3) inStrong = !inStrong;
    i += run;
  }
  return -1;
}

/** The index of the `~~` closing the strikethrough opened at `open`, or -1. */
export function strikeEnd(src: string, open: number): number {
  if (!src.startsWith('~~', open) || !/[^\s~]/.test(src[open + 2] ?? '')) return -1;
  for (let i = open + 2; i < src.length; i = Math.max(skipAtom(src, i), i + 1)) {
    if (src.startsWith('~~', i) && !/\s/.test(src[i - 1]) && src[i + 2] !== '~') return i;
  }
  return -1;
}

/** What a quoted line holds after its `>`, or null for any other line. `>100` and `> 100` are
 * comparisons, so a number starts a line of a quote only once the quote is open. */
export function quoteContent(line: string, inQuote: boolean): string | null {
  const m = QUOTE_RE.exec(line);
  if (!m) return null;
  const content = m[1] ?? '';
  return !inQuote && /^[ \t]*[\d０-９=]/.test(content) && !LIST_RE.test(content) ? null : content;
}

function indentWidth(line: string): number {
  let width = 0;
  for (const ch of LEADING_WS_RE.exec(line)?.[0] ?? '') width += ch === '\t' ? 2 : 1;
  return width;
}

function lastItem(list: SpecMdList): SpecMdListItem {
  const top = list.items[list.items.length - 1];
  return top.sub ? top.sub.items[top.sub.items.length - 1] : top;
}

/** A row's cells as source text: trimmed, `\|` unescaped. */
function tableCellSources(line: string): string[] {
  const cells = [''];
  for (const [token] of line.trim().slice(1).matchAll(TABLE_TOKEN_RE)) {
    if (token === '|') cells.push('');
    else cells[cells.length - 1] += token === '\\|' ? '|' : token;
  }
  // The closing pipe is optional; with it, the split leaves one empty tail.
  if (cells.length > 1 && cells[cells.length - 1] === '') cells.pop();
  return cells.map((cell) => cell.trim());
}

/** The inverse of the cell split: escapes every pipe of a cell's source outside code spans. */
export function escapeTableCell(cell: string): string {
  return cell.replace(TABLE_TOKEN_RE, (token) => (token === '|' ? '\\|' : token));
}

/** The one rule for what a table is: a header row, a separator row, then rows. */
function tableAt(lines: string[], start: number): { rows: string[][]; end: number } | null {
  if (!TABLE_ROW_RE.test(lines[start]) || !TABLE_SEPARATOR_RE.test(lines[start + 1] ?? '')) return null;
  const rows = [tableCellSources(lines[start])];
  let end = start + 2;
  for (; end < lines.length && TABLE_ROW_RE.test(lines[end]); end += 1) rows.push(tableCellSources(lines[end]));
  return { rows, end };
}

/** Cuts `src` into runs of ordinary text and tables (header row first, cells as source), for the
 * readers that flatten Markdown to plain text. */
export function splitSpecTables(src: string): ({ text: string } | { rows: string[][] })[] {
  const lines = src.split(/\r\n?|\n/);
  const parts: ({ text: string } | { rows: string[][] })[] = [];
  let from = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const table = tableAt(lines, i);
    if (!table) continue;
    if (i > from) parts.push({ text: lines.slice(from, i).join('\n') });
    parts.push({ rows: table.rows });
    from = table.end;
    i = table.end - 1;
  }
  // No table: the source goes back untouched, line endings included.
  if (parts.length === 0) return [{ text: src }];
  if (from < lines.length) parts.push({ text: lines.slice(from).join('\n') });
  return parts;
}

/** `tables` reads pipe tables; without it a table stays paragraph lines. */
export function parseSpecMarkdown(src: string, opts?: { tables?: boolean }): SpecMdBlock[] {
  return parseBlocks(src, { tables: opts?.tables ?? false, quotes: true });
}

function parseBlocks(src: string, opts: { tables: boolean; quotes: boolean }): SpecMdBlock[] {
  const blocks: SpecMdBlock[] = [];
  let para: { t: 'p'; c: SpecMdInline[] } | null = null;
  let list: SpecMdList | null = null;

  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const addLine = (c: SpecMdInline[]) => {
    list = null;
    if (para) {
      para.c.push({ t: 'br' }, ...c);
    } else {
      para = { t: 'p', c };
      blocks.push(para);
    }
  };
  // Fences longer than this have no closing line left, so none is searched for again.
  let longestFence = Infinity;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '') {
      para = null;
      list = null;
      continue;
    }

    const underItem: boolean = list !== null && indentWidth(line) >= 2;
    const fence = underItem ? null : FENCE_OPEN_RE.exec(line);
    if (fence && fence[1].length <= longestFence) {
      const length = fence[1].length;
      const close = lines.findIndex((l, at) => at > i && (FENCE_CLOSE_RE.exec(l)?.[1].length ?? 0) >= length);
      if (close !== -1) {
        para = null;
        list = null;
        blocks.push({ t: 'code', info: fence[2].trim(), v: lines.slice(i + 1, close).join('\n') });
        i = close;
        continue;
      }
      longestFence = length - 1;
    }

    if (opts.quotes && !underItem) {
      const quoted: string[] = [];
      let end = i;
      for (; end < lines.length; end += 1) {
        const content = quoteContent(lines[end], end > i);
        if (content === null) break;
        quoted.push(content);
      }
      const c = parseBlocks(quoted.join('\n'), { tables: false, quotes: false });
      if (c.length > 0) {
        para = null;
        list = null;
        blocks.push({ t: 'quote', c });
        i = end - 1;
        continue;
      }
    }

    const table = opts.tables ? tableAt(lines, i) : null;
    if (table) {
      para = null;
      list = null;
      const [head, ...rows] = table.rows.map((row) => row.map(parseSpecInline));
      blocks.push({ t: 'table', head, rows });
      i = table.end - 1;
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      para = null;
      list = null;
      blocks.push({ t: 'h', level: heading[1].length, c: parseSpecInline(heading[2].trimEnd()) });
      continue;
    }

    const item = LIST_RE.exec(line);
    if (item) {
      para = null;
      const kind = item[2] === '-' ? 'ul' : 'ol';
      const start = item[3] ? Number(item[3]) : 1;
      const content: SpecMdListItem = { c: parseSpecInline(item[4]) };
      const parent = list ? list.items[list.items.length - 1] : undefined;
      if (list && parent && indentWidth(line) >= 2) {
        // One level only: a sub-list's kind is set by its first line, deeper indents join it.
        parent.sub ??= { t: kind, start, items: [] };
        parent.sub.items.push(content);
      } else if (list && list.t === kind) {
        list.items.push(content);
      } else {
        list = { t: kind, start, items: [content] };
        blocks.push(list);
      }
      continue;
    }

    if (list && indentWidth(line) >= 2) {
      lastItem(list).c.push({ t: 'br' }, ...parseSpecInline(line.trim()));
      continue;
    }

    addLine(parseSpecInline(line));
  }
  return blocks;
}

export function parseSpecInline(src: string): SpecMdInline[] {
  const out: SpecMdInline[] = [];
  let buf = '';
  const flush = () => {
    if (buf) out.push({ t: 'text', v: buf });
    buf = '';
  };

  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '`') {
      const end = src.indexOf('`', i + 1);
      if (end > i + 1) {
        flush();
        out.push({ t: 'code', v: src.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    } else if (ch === '*') {
      const emEnd = emphasisEnd(src, i);
      if (emEnd !== -1) {
        flush();
        out.push({ t: 'em', c: parseSpecInline(src.slice(i + 1, emEnd)) });
        i = emEnd + 1;
        continue;
      }
      const end = src[i + 1] === '*' ? src.indexOf('**', i + 2) : -1;
      if (end > i + 2) {
        flush();
        // `**a *b***`: the first of the three closes the italic inside.
        const longer = starRun(src, end) === 3 ? parseSpecInline(src.slice(i + 2, end + 1)) : [];
        const closesEm = longer[longer.length - 1]?.t === 'em';
        out.push({ t: 'strong', c: closesEm ? longer : parseSpecInline(src.slice(i + 2, end)) });
        i = end + (closesEm ? 3 : 2);
        continue;
      }
    } else if (ch === '~') {
      const end = strikeEnd(src, i);
      if (end !== -1) {
        flush();
        out.push({ t: 'del', c: parseSpecInline(src.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    } else if (ch === '<') {
      const tag = BR_RE.exec(src.slice(i, i + 16));
      if (tag) {
        flush();
        out.push({ t: 'br' });
        i += tag[0].length;
        continue;
      }
    } else if (ch === '[') {
      const link = LINK_RE.exec(src.slice(i));
      if (link) {
        const kind = classifyLinkHref(link[2]);
        const ref = kind === 'ref' ? parseSpecRefHref(link[2]) : null;
        if (ref) {
          flush();
          out.push({ t: 'ref', kind: ref.kind, id: ref.id, label: link[1].replace(/^@/, '') });
        } else if (kind === 'link') {
          flush();
          out.push({ t: 'link', href: link[2], c: parseSpecInline(link[1]) });
        } else {
          // Same text stripMarkdown gives search, so a reader and search_spec agree.
          buf += link[1];
        }
        i += link[0].length;
        continue;
      }
    }
    buf += ch;
    i += 1;
  }
  flush();
  return out;
}
