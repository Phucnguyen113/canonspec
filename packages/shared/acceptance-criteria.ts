// Pure helpers for per-screen acceptance criteria (AC): code, TSV export, rule coverage.

import { classifyLinkHref, LINK_RE } from './spec-markdown';

export function acCode(number: number): string {
  return `AC-${number}`;
}

// What to show: the original ID of an imported AC (`AC-31`) when it has one, else `AC-n`.
export function acCodeLabel(ac: { number: number; externalKey?: string | null }): string {
  return ac.externalKey ? ac.externalKey : acCode(ac.number);
}

/** `[@label](spec:…)` -> `label`. Same notion of "real ref" as parseSpecInline (LINK_RE +
 * classifyLinkHref, skipping code spans); rewrites only the ref ranges so every other character
 * of the source (bold, links, lists) stays byte-identical. */
export function stripRefMarkdown(text: string): string {
  let out = '';
  let at = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i + 1) {
        i = end + 1;
        continue;
      }
    } else if (ch === '[') {
      const link = LINK_RE.exec(text.slice(i));
      if (link) {
        if (classifyLinkHref(link[2]) === 'ref') {
          out += text.slice(at, i) + link[1].replace(/^@/, '');
          at = i + link[0].length;
        }
        i += link[0].length;
        continue;
      }
    }
    i += 1;
  }
  return out + text.slice(at);
}

export type AcTsvRow = {
  code: string;
  rules: { name: string; code: string }[];
  given: string;
  when: string;
  then: string;
  verify: 'auto' | 'manual';
};

// A cell starting with one of these is read as a formula by Sheets/Excel; a leading `'` keeps it text.
const FORMULA_START_RE = /^[=+\-@]/;

function cell(value: string): string {
  const flat = stripRefMarkdown(value).replace(/[\t\r\n]+/g, ' ');
  return FORMULA_START_RE.test(flat) ? `'${flat}` : flat;
}

export function buildAcTsv(
  rows: readonly AcTsvRow[],
  opts: {
    showCodes: boolean;
    headers: [string, string, string, string, string, string, string];
    verifyLabels: { auto: string; manual: string };
  },
): string {
  const lines = [opts.headers.map(cell).join('\t')];
  for (const r of rows) {
    const rules = r.rules.map((x) => (opts.showCodes ? `${x.name} (${x.code})` : x.name)).join('; ');
    lines.push([r.code, rules, r.given, r.when, r.then, opts.verifyLabels[r.verify], ''].map(cell).join('\t'));
  }
  return lines.join('\n');
}

/** Included screen-scoped business rules that no AC targets. */
export function uncoveredRules<T extends { id: string; specScope: string; include: boolean }>(
  nodes: readonly T[],
  targetedNodeIds: ReadonlySet<string>,
): T[] {
  return nodes.filter((n) => n.specScope === 'screen' && n.include && !targetedNodeIds.has(n.id));
}
