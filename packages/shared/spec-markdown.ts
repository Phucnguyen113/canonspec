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

import { parseSpecRefHref, type SpecRefKind } from './spec-ref';

export type SpecMdInline =
  | { t: 'text'; v: string }
  | { t: 'strong'; c: SpecMdInline[] }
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

export type SpecMdBlock = { t: 'p'; c: SpecMdInline[] } | { t: 'h'; c: SpecMdInline[] } | SpecMdList;

const HEADING_RE = /^[ \t]{0,3}#{1,6}[ \t]+(.*)$/;
const LIST_RE = /^([ \t]*)(-|(\d{1,9})\.)[ \t]+(.*)$/;
const LEADING_WS_RE = /^[ \t]*/;
export const LINK_RE = /^\[([^\]]*)\]\(([^)\s]*)\)/;
const SAFE_HREF_RE = /^(?:https?:|mailto:)/i;

/** How parseSpecInline treats a `[label](href)`: a spec ref, a safe link, or plain label text. */
export function classifyLinkHref(href: string): 'ref' | 'link' | 'text' {
  if (parseSpecRefHref(href)) return 'ref';
  return SAFE_HREF_RE.test(href) ? 'link' : 'text';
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

export function parseSpecMarkdown(src: string): SpecMdBlock[] {
  const blocks: SpecMdBlock[] = [];
  let para: { t: 'p'; c: SpecMdInline[] } | null = null;
  let list: SpecMdList | null = null;

  for (const line of src.replace(/\r\n?/g, '\n').split('\n')) {
    if (line.trim() === '') {
      para = null;
      list = null;
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      para = null;
      list = null;
      blocks.push({ t: 'h', c: parseSpecInline(heading[1].trimEnd()) });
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

    list = null;
    if (para) {
      para.c.push({ t: 'br' }, ...parseSpecInline(line));
    } else {
      para = { t: 'p', c: parseSpecInline(line) };
      blocks.push(para);
    }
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
    } else if (ch === '*' && src[i + 1] === '*') {
      const end = src.indexOf('**', i + 2);
      if (end > i + 2) {
        flush();
        out.push({ t: 'strong', c: parseSpecInline(src.slice(i + 2, end)) });
        i = end + 2;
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
