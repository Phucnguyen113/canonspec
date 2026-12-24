// Tham chiếu spec (2026-09-30-spec-references): a `@` mention inside spec logic that points at
// another mục spec, màn, section, thiết kế or spec dùng chung of the same project. Stored as a
// Markdown link with a private scheme, so the one Markdown string stays the source of truth and
// every reader that already goes through spec-markdown.ts learns the token in one place:
//
//   [@Ad_CL_002 · #5 Nút xác nhận](spec:node/clx9…)
//
// By id, never by display code: badges get renumbered, screen codes change, and `logic` carries
// one copy per language -- a code-based reference would silently point at the wrong thing. The
// bracket text is the LAST KNOWN label, read only once the target is gone.

export const SPEC_REF_KINDS = ['node', 'screen', 'section', 'design', 'shared', 'flow', 'actor'] as const;
export type SpecRefKind = (typeof SPEC_REF_KINDS)[number];
export type RefKey = `${SpecRefKind}:${string}`;

// Ids are cuids (Screen/Node/Section/SharedSpec) or randomUUIDs (Design) -- both fit. The cap
// mirrors the MCP idSchema's, so an id that can travel through a tool can travel through a ref.
const ID = '[A-Za-z0-9_-]{1,200}';
const KINDS = SPEC_REF_KINDS.join('|');
const HREF_RE = new RegExp(`^spec:(${KINDS})\\/(${ID})$`);
const KEY_RE = new RegExp(`^(${KINDS}):(${ID})$`);
// Same bracket/paren shape as spec-markdown.ts's LINK_RE, restricted to ref hrefs.
const REF_LINK_RE = new RegExp(`\\[([^\\]]*)\\]\\((spec:(?:${KINDS})\\/${ID})\\)`, 'g');

export function parseSpecRefHref(href: string): { kind: SpecRefKind; id: string } | null {
  const match = HREF_RE.exec(href);
  return match ? { kind: match[1] as SpecRefKind, id: match[2] } : null;
}

export function specRefHref(kind: SpecRefKind, id: string): string {
  return `spec:${kind}/${id}`;
}

export function refKey(kind: SpecRefKind, id: string): RefKey {
  return `${kind}:${id}`;
}

export function parseRefKey(key: string): { kind: SpecRefKind; id: string } | null {
  const match = KEY_RE.exec(key);
  return match ? { kind: match[1] as SpecRefKind, id: match[2] } : null;
}

/** A label comes from a person-typed name and lands inside `[...]`: brackets would end the link
 * early, `*` and backticks would start bold/code spans the parser then reads across the token,
 * a newline would split the line the parser reads it from, and a pipe would shift the cells of a
 * table row the token is written into. */
export function sanitizeRefLabel(label: string): string {
  const clean = label
    .replace(/\[/g, '(')
    .replace(/\]/g, ')')
    .replace(/[*`]/g, '')
    .replace(/\|/g, '/')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^@+/, '');
  return clean || '?';
}

export function formatSpecRefMarkdown(kind: SpecRefKind, id: string, label: string): string {
  return `[@${sanitizeRefLabel(label)}](${specRefHref(kind, id)})`;
}

/** Rewrites the bracket label of every ref token, leaving everything else byte-identical. Used
 * to scrub labels that must not reach a customer (a shared spec's code and name). Regex, not the
 * parser: a token inside a code span is relabelled too, which is harmless -- it is only text. */
export function rewriteRefLabels(markdown: string, relabel: (kind: SpecRefKind, id: string, label: string) => string): string {
  return markdown.replace(REF_LINK_RE, (_whole, label: string, href: string) => {
    const ref = parseSpecRefHref(href);
    if (!ref) return _whole;
    return formatSpecRefMarkdown(ref.kind, ref.id, relabel(ref.kind, ref.id, label.replace(/^@/, '')));
  });
}

/** Turns every ref token into a plain Markdown link for a rendered copy of the spec (the repo
 * sync writes one file per screen, so a ref becomes a relative link between those files). When
 * `toHref` returns null the target has no file to link to, and the token degrades to its bare
 * label. Same regex scope as rewriteRefLabels; everything else stays byte-identical. */
export function rewriteRefLinks(markdown: string, toHref: (kind: SpecRefKind, id: string, label: string) => string | null): string {
  return markdown.replace(REF_LINK_RE, (whole, label: string, href: string) => {
    const ref = parseSpecRefHref(href);
    if (!ref) return whole;
    const text = label.replace(/^@/, '');
    const target = toHref(ref.kind, ref.id, text);
    return target === null ? text : `[${text}](${target})`;
  });
}
