// Spec-logic Markdown <-> the document JSON the authoring editor (Tiptap/ProseMirror) edits.
// Pure JSON on both sides so it is tested here, DB-less, and packages/shared never imports Tiptap.
//
// Loading goes through parseSpecMarkdown, the same parser the viewer renders with, so what an
// author edits is what a reader sees. Saving produces a canonical string (see
// docs/archive/superpowers/specs/2026-09-28-spec-markdown-editor-design.md §3); the editor only calls it
// after a user edit -- an untouched field keeps its original bytes.
//
// Tables use @tiptap/extension-table's node names. A cell is one line of source; a line break in
// it is `<br>`. A loaded
// table is as wide as its header row; a saved one as its widest row.

import {
  emphasisEnd,
  escapeTableCell,
  formatSpecCode,
  parseSpecMarkdown,
  quoteContent,
  strikeEnd,
  type SpecMdBlock,
  type SpecMdInline,
  type SpecMdList,
  type SpecMdTable,
} from './spec-markdown';
import { formatSpecRefMarkdown, SPEC_REF_KINDS, type SpecRefKind } from './spec-ref';

export interface SpecDocMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface SpecDocNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: SpecDocNode[];
  text?: string;
  marks?: SpecDocMark[];
}

export interface SpecDoc {
  type: 'doc';
  content?: SpecDocNode[];
}

// ---- Markdown -> document -------------------------------------------------------------------

const MARK_OF = { strong: 'bold', em: 'italic', del: 'strike' } as const;

function inlineToNodes(nodes: SpecMdInline[], marks: SpecDocMark[] = []): SpecDocNode[] {
  const out: SpecDocNode[] = [];
  for (const n of nodes) {
    if (n.t === 'br') out.push({ type: 'hardBreak' });
    else if (n.t === 'text') {
      if (n.v) out.push(marks.length ? { type: 'text', text: n.v, marks } : { type: 'text', text: n.v });
    } else if (n.t === 'code') {
      if (n.v) out.push({ type: 'text', text: n.v, marks: [...marks, { type: 'code' }] });
    } else if (n.t === 'ref') {
      // A link around a ref cannot be written back (the parser's link label cannot hold another
      // link), so it is dropped here, not on save.
      const kept = marks.filter((m) => m.type !== 'link');
      const node: SpecDocNode = { type: 'specRef', attrs: { kind: n.kind, id: n.id, label: n.label } };
      out.push(kept.length ? { ...node, marks: kept } : node);
    } else if (n.t === 'link') {
      out.push(...inlineToNodes(n.c, [...marks, { type: 'link', attrs: { href: n.href } }]));
    } else {
      const type = MARK_OF[n.t];
      out.push(...inlineToNodes(n.c, marks.some((m) => m.type === type) ? marks : [...marks, { type }]));
    }
  }
  return out;
}

function paragraph(c: SpecMdInline[]): SpecDocNode {
  const content = inlineToNodes(c);
  return content.length ? { type: 'paragraph', content } : { type: 'paragraph' };
}

function listToNode(list: SpecMdList): SpecDocNode {
  const content = list.items.map((item) => ({
    type: 'listItem',
    content: item.sub ? [paragraph(item.c), listToNode(item.sub)] : [paragraph(item.c)],
  }));
  return list.t === 'ol' ? { type: 'orderedList', attrs: { start: list.start }, content } : { type: 'bulletList', content };
}

function tableToNode(table: SpecMdTable): SpecDocNode {
  const row = (type: 'tableHeader' | 'tableCell', cells: SpecMdInline[][]): SpecDocNode => ({
    type: 'tableRow',
    content: table.head.map((_, i) => ({ type, content: [paragraph(cells[i] ?? [])] })),
  });
  return { type: 'table', content: [row('tableHeader', table.head), ...table.rows.map((cells) => row('tableCell', cells))] };
}

/** A heading keeps the level it was stored with; one without a level is the editor's own, 4. */
function headingLevel(level: unknown): number {
  return typeof level === 'number' && Number.isInteger(level) && level >= 1 && level <= 6 ? level : 4;
}

function blockToNode(block: SpecMdBlock): SpecDocNode {
  if (block.t === 'table') return tableToNode(block);
  if (block.t === 'quote') return { type: 'blockquote', content: block.c.map(blockToNode) };
  if (block.t === 'p') return paragraph(block.c);
  if (block.t === 'code') {
    const node = { type: 'codeBlock', attrs: { language: block.info || null } };
    return block.v ? { ...node, content: [{ type: 'text', text: block.v }] } : node;
  }
  if (block.t === 'h') {
    const content = inlineToNodes(block.c);
    const attrs = { level: headingLevel(block.level) };
    return content.length ? { type: 'heading', attrs, content } : { type: 'heading', attrs };
  }
  return listToNode(block);
}

export function specMarkdownToDoc(src: string): SpecDoc {
  const content = parseSpecMarkdown(src, { tables: true }).map(blockToNode);
  return { type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] };
}

// ---- document -> Markdown -------------------------------------------------------------------

export interface SpecDocSerializeOptions {
  /** The editor's live label for a ref; absent keeps the label stored in the node. Called only
   * from the editor's onUpdate, i.e. only for a language the author actually edited. */
  refLabel?: (kind: SpecRefKind, id: string, stored: string) => string;
}

function encodeHref(href: string): string {
  // Percent-encode characters that break the parser's link syntax.
  // The parser's LINK_RE is [^)\s]*, so we must encode space, (, ), tab, newline.
  return href
    .replace(/ /g, '%20')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/\t/g, '%09')
    .replace(/\n/g, '%0A');
}

function linkHref(node: SpecDocNode): string | undefined {
  // A ref never sits inside a link run -- see inlineToNodes.
  if (node.type === 'specRef') return undefined;
  const href = node.marks?.find((m) => m.type === 'link')?.attrs?.href;
  return typeof href === 'string' ? href : undefined;
}

function hasMark(node: SpecDocNode, type: string): boolean {
  return Boolean(node.marks?.some((m) => m.type === type));
}

function isRefKind(value: unknown): value is SpecRefKind {
  return typeof value === 'string' && (SPEC_REF_KINDS as readonly string[]).includes(value);
}

function serializeRef(node: SpecDocNode, options: SpecDocSerializeOptions): string {
  const { kind, id, label } = node.attrs ?? {};
  const stored = typeof label === 'string' ? label : '';
  // A malformed node (pasted HTML, a future schema) degrades to its visible text rather than a
  // token the parser would reject -- losing the link, never the words.
  if (!isRefKind(kind) || typeof id !== 'string' || !id) return `@${stored}`;
  return formatSpecRefMarkdown(kind, id, options.refLabel?.(kind, id, stored) ?? stored);
}

function plain(node: SpecDocNode, lineBreak: string, options: SpecDocSerializeOptions): string {
  if (node.type === 'hardBreak') return lineBreak;
  if (node.type === 'specRef') return serializeRef(node, options);
  const text = node.text ?? '';
  // For code-marked text, wrap in backticks. If the text contains backticks,
  // split on them and wrap each non-empty segment in backticks separately,
  // with literal backticks between them. This prevents backticks in the code
  // from reactivating Markdown syntax (e.g., bold, links).
  if (hasMark(node, 'code')) {
    if (text.includes('`')) {
      // Example: "a`b" → split ["a", "b"] → ["`a`", "`", "`b`"] → "`a```b`"
      const segments = text.split('`');
      const parts: string[] = [];
      for (let i = 0; i < segments.length; i++) {
        if (segments[i]) {
          parts.push(`\`${segments[i]}\``);
        }
        // Add literal backtick after each segment except the last
        if (i < segments.length - 1) {
          parts.push('`');
        }
      }
      return parts.join('');
    }
    return `\`${text}\``;
  }
  return text;
}

type Wrap = 'link' | 'bold' | 'strike' | 'italic';
// The order for marks that cover the same words.
const WRAPS: readonly Wrap[] = ['link', 'bold', 'strike', 'italic'];

/** What makes neighbours share a mark: the link's target, or the mark itself. Undefined: no such
 * mark. A hardBreak never has one, so it ends every mark (the parser reads each line on its own). */
function wrapKey(node: SpecDocNode, wrap: Wrap): string | undefined {
  if (node.type === 'hardBreak') return undefined;
  if (wrap === 'link') return linkHref(node) || undefined;
  return hasMark(node, wrap) ? wrap : undefined;
}

/** `*inner*` or `~~inner~~`, with the spaces at its ends moved outside. Null when the parser would
 * not read it back as that mark between these neighbours. */
function wrapTight(inner: string, wrap: 'italic' | 'strike', before: string, after: string): string | null {
  const core = inner.trim();
  if (!core || (wrap === 'italic' && !/^\s/.test(inner) && before === '*')) return null;
  const at = inner.indexOf(core);
  const lead = inner.slice(0, at);
  const trail = inner.slice(at + core.length);
  const mark = wrap === 'italic' ? '*' : '~~';
  const wrapped = `${mark}${core}${mark}`;
  const prev = lead || before;
  const end = (wrap === 'italic' ? emphasisEnd : strikeEnd)(`${prev}${wrapped}${trail || after}`, prev.length);
  return end === prev.length + wrapped.length - mark.length ? `${lead}${wrapped}${trail}` : null;
}

// At each step the mark that covers the most of what follows goes outside, so a mark is never
// closed and opened again because of a shorter one inside it.
function serializeInline(source: SpecDocNode[], lineBreak: string, options: SpecDocSerializeOptions, open: readonly Wrap[] = []): string {
  const nodes = [...source];
  const outerWrap = (i: number): { wrap: Wrap; end: number } | null => {
    let best: { wrap: Wrap; end: number } | null = null;
    for (const wrap of WRAPS) {
      if (open.includes(wrap)) continue;
      const key = wrapKey(nodes[i], wrap);
      if (key === undefined) continue;
      let end = i + 1;
      while (end < nodes.length && wrapKey(nodes[end], wrap) === key) end += 1;
      if (!best || end > best.end) best = { wrap, end };
    }
    return best;
  };
  let out = '';
  // The last character before the next mark. '' after a closing `**`, which the parser consumes
  // whole; '*' when a literal `*` or an italic's end stands there and would join the next `*`.
  let before = '';
  for (let i = 0; i < nodes.length; ) {
    const run = outerWrap(i);
    if (!run) {
      const text = plain(nodes[i], lineBreak, options);
      out += text;
      before = text.slice(-1) || before;
      i += 1;
      continue;
    }
    const { wrap, end } = run;
    const inner = serializeInline(nodes.slice(i, end), lineBreak, options, [...open, wrap]);
    if (wrap === 'link') {
      out += `[${inner}](${encodeHref(linkHref(nodes[i]) ?? '')})`;
      before = ')';
    } else if (wrap === 'bold') {
      out += `**${inner}**`;
      before = inner.endsWith('*') ? '*' : '';
    } else {
      const next = end < nodes.length ? outerWrap(end)?.wrap : undefined;
      const after = next ? { link: '[', bold: '**', strike: '~~', italic: '*' }[next] : end < nodes.length ? plain(nodes[end], lineBreak, options) : '';
      const text = wrapTight(inner, wrap, before, after);
      if (text === null) {
        // The words stay without this mark, and are written again as if they never had it.
        for (let k = i; k < end; k += 1) nodes[k] = { ...nodes[k], marks: nodes[k].marks?.filter((m) => m.type !== wrap) };
        continue;
      }
      out += text;
      before = text.slice(-1);
    }
    i = end;
  }
  return out;
}

function isList(node: SpecDocNode): boolean {
  return node.type === 'bulletList' || node.type === 'orderedList';
}

/** A node's text where only inline content fits (a table cell, a list item's line). A paragraph
 * or heading serializes as itself; anything nested deeper is joined by spaces, so no words are lost. */
function inlineText(node: SpecDocNode, lineBreak: string, options: SpecDocSerializeOptions): string {
  const children = node.content ?? [];
  const isBlock = (child: SpecDocNode) => child.type !== 'text' && child.type !== 'hardBreak' && child.type !== 'specRef';
  if (!children.some(isBlock)) return serializeInline(children, lineBreak, options);
  return children
    .map((child) => inlineText(child, ' ', options).trim())
    .filter(Boolean)
    .join(' ');
}

// An item with no text and nothing (non-empty) nested under it -- what Enter at the end of a
// list leaves behind. Serialized it would be a bare `- ` / `2. ` marker, which the form's trim
// turns into `-` and the parser then reads as a stray paragraph, so it is dropped like an empty
// paragraph is.
function isEmptyItem(item: SpecDocNode): boolean {
  return (item.content ?? []).every((child) =>
    isList(child) ? keptItems(child).length === 0 : inlineText(child, ' ', {}).trim() === '',
  );
}

function keptItems(list: SpecDocNode): SpecDocNode[] {
  return (list.content ?? []).filter((item) => !isEmptyItem(item));
}

function serializeList(list: SpecDocNode, depth: number, options: SpecDocSerializeOptions): string {
  const indent = '  '.repeat(depth);
  const start = typeof list.attrs?.start === 'number' ? list.attrs.start : 1;
  return keptItems(list)
    .map((item, i) => {
      const marker = list.type === 'orderedList' ? `${start + i}. ` : '- ';
      const continuation = `\n${indent}  `;
      const lines: string[] = [];
      let first = true;
      for (const child of item.content ?? []) {
        if (isList(child)) {
          if (keptItems(child).length === 0) continue;
          if (first) lines.push(`${indent}${marker}`);
          first = false;
          lines.push(serializeList(child, depth + 1, options));
        } else {
          const text = inlineText(child, continuation, options);
          lines.push(first ? `${indent}${marker}${text}` : `${indent}  ${text}`);
          first = false;
        }
      }
      return lines.join('\n');
    })
    .join('\n');
}

function spanOf(cell: SpecDocNode, attr: 'colspan' | 'rowspan'): number {
  const value = cell.attrs?.[attr];
  return typeof value === 'number' && value > 1 ? value : 1;
}

/** A cell's text on one line: its line breaks and the ends of its paragraphs are `<br>`. */
function cellText(cell: SpecDocNode, options: SpecDocSerializeOptions): string {
  return (cell.content ?? [])
    .map((child) => inlineText(child, '<br>', options).trim())
    .filter(Boolean)
    .join('<br>');
}

/** The table's cell texts by column. Pipe tables cannot merge cells, so a merged cell keeps its
 * text in its first position and leaves the other positions it covers empty. */
function tableGrid(table: SpecDocNode, options: SpecDocSerializeOptions): string[][] {
  // covered[column] = how many further rows a rowspan from above still occupies.
  const covered: number[] = [];
  return (table.content ?? []).map((row) => {
    const cells: string[] = [];
    const skipCovered = () => {
      while ((covered[cells.length] ?? 0) > 0) {
        covered[cells.length] -= 1;
        cells.push('');
      }
    };
    for (const cell of row.content ?? []) {
      skipCovered();
      let text = escapeTableCell(cellText(cell, options));
      for (let i = 0; i < spanOf(cell, 'colspan'); i += 1) {
        covered[cells.length] = spanOf(cell, 'rowspan') - 1;
        cells.push(text);
        text = '';
      }
    }
    skipCovered();
    return cells;
  });
}

// The first row is the header whatever its cell type: the syntax has no table without one. Every
// row is padded to the widest, so no cell of the document is dropped.
function serializeTable(table: SpecDocNode, options: SpecDocSerializeOptions): string {
  const rows = tableGrid(table, options);
  const width = Math.max(0, ...rows.map((cells) => cells.length));
  if (width === 0) return '';
  const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`;
  const [head, ...body] = rows;
  return [line(head), line(Array<string>(width).fill('---')), ...body.map(line)].join('\n');
}

function serializeBlocks(nodes: SpecDocNode[], options: SpecDocSerializeOptions): string {
  return nodes
    .map((node) => serializeBlock(node, options))
    .filter((block) => block !== '')
    .join('\n\n');
}

function serializeQuote(quote: SpecDocNode, options: SpecDocSerializeOptions): string {
  const text = serializeBlocks(quote.content ?? [], options);
  if (!text) return '';
  const lines = text.split('\n').map((line) => (line ? `> ${line}` : '>'));
  // `> 3 màn` alone reads as a comparison; an empty first line opens the quote before it.
  return (quoteContent(lines[0], false) === null ? ['>', ...lines] : lines).join('\n');
}

function serializeBlock(node: SpecDocNode, options: SpecDocSerializeOptions): string {
  if (isList(node)) return serializeList(node, 0, options);
  if (node.type === 'table') return serializeTable(node, options);
  if (node.type === 'blockquote') return serializeQuote(node, options);
  if (node.type === 'codeBlock') {
    const code = (node.content ?? []).map((child) => child.text ?? '').join('');
    return code.trim() ? formatSpecCode(typeof node.attrs?.language === 'string' ? node.attrs.language : '', code) : '';
  }
  if (node.type === 'heading') {
    const text = serializeInline(node.content ?? [], ' ', options).trim();
    return text ? `${'#'.repeat(headingLevel(node.attrs?.level))} ${text}` : '';
  }
  const text = serializeInline(node.content ?? [], '\n', options);
  return text.trim() ? text : '';
}

export function specDocToMarkdown(doc: SpecDoc, options: SpecDocSerializeOptions = {}): string {
  return serializeBlocks(doc.content ?? [], options);
}
