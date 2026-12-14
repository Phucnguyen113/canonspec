// Spec-logic Markdown <-> the document JSON the authoring editor (Tiptap/ProseMirror) edits.
// Pure JSON on both sides so it is tested here, DB-less, and packages/shared never imports Tiptap.
//
// Loading goes through parseSpecMarkdown, the same parser the viewer renders with, so what an
// author edits is what a reader sees. Saving produces a canonical string (see
// docs/archive/superpowers/specs/2026-09-28-spec-markdown-editor-design.md §3); the editor only calls it
// after a user edit -- an untouched field keeps its original bytes.

import { parseSpecMarkdown, type SpecMdBlock, type SpecMdInline, type SpecMdList } from './spec-markdown';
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

function inlineToNodes(nodes: SpecMdInline[], marks: SpecDocMark[] = []): SpecDocNode[] {
  const out: SpecDocNode[] = [];
  for (const n of nodes) {
    if (n.t === 'br') out.push({ type: 'hardBreak' });
    else if (n.t === 'text') {
      if (n.v) out.push(marks.length ? { type: 'text', text: n.v, marks } : { type: 'text', text: n.v });
    } else if (n.t === 'code') {
      // Tiptap's code mark excludes every other mark, so code drops the surrounding ones.
      if (n.v) out.push({ type: 'text', text: n.v, marks: [{ type: 'code' }] });
    } else if (n.t === 'strong') {
      out.push(...inlineToNodes(n.c, marks.some((m) => m.type === 'bold') ? marks : [...marks, { type: 'bold' }]));
    } else if (n.t === 'ref') {
      // Bold is the one mark a ref keeps: a link around a ref cannot be written back (the
      // parser's link label cannot hold another link), so it is dropped here, not on save.
      const kept = marks.filter((m) => m.type === 'bold');
      const node: SpecDocNode = { type: 'specRef', attrs: { kind: n.kind, id: n.id, label: n.label } };
      out.push(kept.length ? { ...node, marks: kept } : node);
    } else {
      out.push(...inlineToNodes(n.c, [...marks, { type: 'link', attrs: { href: n.href } }]));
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

function blockToNode(block: SpecMdBlock): SpecDocNode {
  if (block.t === 'p') return paragraph(block.c);
  if (block.t === 'h') {
    const content = inlineToNodes(block.c);
    return content.length ? { type: 'heading', attrs: { level: 4 }, content } : { type: 'heading', attrs: { level: 4 } };
  }
  return listToNode(block);
}

export function specMarkdownToDoc(src: string): SpecDoc {
  const content = parseSpecMarkdown(src).map(blockToNode);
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

/** Runs of adjacent items sharing `key`, in order. */
function runs<T, K>(items: T[], key: (item: T) => K): { key: K; items: T[] }[] {
  const out: { key: K; items: T[] }[] = [];
  for (const item of items) {
    const k = key(item);
    const last = out[out.length - 1];
    if (last && last.key === k) last.items.push(item);
    else out.push({ key: k, items: [item] });
  }
  return out;
}

// Link outermost, bold inside it. A hardBreak carries no marks, so it always ends both runs --
// which is what keeps `**` from spanning a line (the parser reads each line on its own).
function serializeInline(nodes: SpecDocNode[], lineBreak: string, options: SpecDocSerializeOptions): string {
  return runs(nodes, linkHref)
    .map((linkRun) => {
      const inner = runs(linkRun.items, (n) => hasMark(n, 'bold'))
        .map((boldRun) => {
          const text = boldRun.items.map((n) => plain(n, lineBreak, options)).join('');
          return boldRun.key ? `**${text}**` : text;
        })
        .join('');
      return linkRun.key ? `[${inner}](${encodeHref(linkRun.key)})` : inner;
    })
    .join('');
}

function isList(node: SpecDocNode): boolean {
  return node.type === 'bulletList' || node.type === 'orderedList';
}

// An item with no text and nothing (non-empty) nested under it -- what Enter at the end of a
// list leaves behind. Serialized it would be a bare `- ` / `2. ` marker, which the form's trim
// turns into `-` and the parser then reads as a stray paragraph, so it is dropped like an empty
// paragraph is.
function isEmptyItem(item: SpecDocNode): boolean {
  return (item.content ?? []).every((child) =>
    isList(child) ? keptItems(child).length === 0 : serializeInline(child.content ?? [], ' ', {}).trim() === '',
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
          const text = serializeInline(child.content ?? [], continuation, options);
          lines.push(first ? `${indent}${marker}${text}` : `${indent}  ${text}`);
          first = false;
        }
      }
      return lines.join('\n');
    })
    .join('\n');
}

function serializeBlock(node: SpecDocNode, options: SpecDocSerializeOptions): string {
  if (isList(node)) return serializeList(node, 0, options);
  if (node.type === 'heading') {
    const text = serializeInline(node.content ?? [], ' ', options).trim();
    return text ? `#### ${text}` : '';
  }
  const text = serializeInline(node.content ?? [], '\n', options);
  return text.trim() ? text : '';
}

export function specDocToMarkdown(doc: SpecDoc, options: SpecDocSerializeOptions = {}): string {
  return (doc.content ?? [])
    .map((node) => serializeBlock(node, options))
    .filter((block) => block !== '')
    .join('\n\n');
}
