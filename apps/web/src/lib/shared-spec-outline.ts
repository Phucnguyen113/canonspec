import { parseSpecMarkdown, stripMarkdown, type SpecMdBlock, type SpecMdInline } from '@canonspec/shared';

/** What the shared-spec list shows of a spec before it is opened. */
export type SharedSpecOutline = {
  /** The first paragraph as one line of prose; the whole text for a spec that has none. */
  summary: string;
  /** The top-level headings, each with its place among ALL headings of the text (the rendered text is searched by that). */
  sections: { index: number; title: string }[];
  /** Whether opening it shows anything the summary does not. */
  hasMore: boolean;
};

// Two lines of the list at its widest; a longer summary is cut on screen.
const SUMMARY_FITS = 160;
// The summary is where a reader expects one; its label only repeats that.
const SUMMARY_LABEL_RE = /^(?:Tóm tắt|Summary|概要|要約)\s*[:：]\s*/iu;

function inlineText(nodes: SpecMdInline[]): string {
  return nodes
    .map((n) => (n.t === 'br' ? ' ' : n.t === 'ref' ? n.label : 'v' in n ? n.v : inlineText(n.c)))
    .join('');
}
/** The blocks in reading order, a quote replaced by what it holds. */
function flat(blocks: SpecMdBlock[]): SpecMdBlock[] {
  return blocks.flatMap((b) => (b.t === 'quote' ? flat(b.c) : [b]));
}
const isParagraph = (b: SpecMdBlock) => b.t === 'p';
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

export function sharedSpecOutline(markdown: string): SharedSpecOutline {
  const blocks = parseSpecMarkdown(markdown, { tables: true });
  const headings = flat(blocks).flatMap((b) => (b.t === 'h' ? [{ level: b.level ?? 4, title: oneLine(inlineText(b.c)) }] : []));
  // A text with one top heading (its own title) lists the level below it.
  const levels = [...new Set(headings.map((h) => h.level))].sort((a, b) => a - b);
  const top = levels.find((level) => headings.filter((h) => h.level === level).length > 1) ?? levels[0];
  // A quote is a note about the text, so it stands in only when there is no paragraph of its own.
  const first = blocks.find(isParagraph) ?? flat(blocks).find(isParagraph);
  const text = first ? oneLine(inlineText(first.c)) : oneLine(stripMarkdown(markdown));
  const summary = text.replace(SUMMARY_LABEL_RE, '');
  return {
    summary,
    sections: headings.flatMap((h, index) => (h.level === top && h.title ? [{ index, title: h.title }] : [])),
    hasMore: blocks.length > 1 || (blocks.length === 1 && blocks[0].t !== 'p') || summary.length > SUMMARY_FITS,
  };
}
