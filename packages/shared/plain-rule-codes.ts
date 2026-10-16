// Hand-typed `BR-n` codes in spec logic (2026-10-16-business-rules-readable-refs, section 4).
// Never converted silently: find reports them, link rewrites only on an explicit author action.
//
// parseSpecMarkdown does not expose source offsets and link must rewrite the ORIGINAL string, so
// this scans the raw text line by line with the parser's own rules for what is NOT plain text:
// a code span (backtick pair, non-empty) and a `[..](..)` link/ref (LINK_RE, shared). Everything
// else -- including inside **strong** -- is text.

import type { LocMap } from './loc-access';
import { formatSpecRefMarkdown } from './spec-ref';
import { LINK_RE } from './spec-markdown';

export type PlainRuleCodeHit = { code: string; ruleNumber: number; match?: { id: string; name: LocMap } };

type RuleRef = { id: string; ruleNumber: number; name: LocMap };

// One boundary rule for find and link: not preceded by a Latin letter/digit, `BR-` upper-case
// only, digits not followed by a digit (CJK and punctuation are boundaries).
const CODE_RE = /(?<![A-Za-z0-9])BR-(\d+)(?!\d)/y;

/** Every plain-text code occurrence in `src`: [start, end, ruleNumber]. */
function scan(src: string): [number, number, number][] {
  const out: [number, number, number][] = [];
  let lineStart = 0;
  for (const line of src.split('\n')) {
    let i = 0;
    while (i < line.length) {
      const ch = line[i];
      if (ch === '`') {
        const end = line.indexOf('`', i + 1);
        if (end > i + 1) {
          i = end + 1;
          continue;
        }
      } else if (ch === '[') {
        const link = LINK_RE.exec(line.slice(i));
        if (link) {
          i += link[0].length;
          continue;
        }
      } else if (ch === 'B') {
        CODE_RE.lastIndex = i;
        const m = CODE_RE.exec(line);
        if (m) {
          out.push([lineStart + i, lineStart + i + m[0].length, Number(m[1])]);
          i += m[0].length;
          continue;
        }
      }
      i += 1;
    }
    lineStart += line.length + 1;
  }
  return out;
}

export function findPlainRuleCodes(markdown: string, rules: readonly RuleRef[]): PlainRuleCodeHit[] {
  const byNumber = new Map(rules.map((r) => [r.ruleNumber, r]));
  const seen = new Set<number>();
  const hits: PlainRuleCodeHit[] = [];
  for (const [, , n] of scan(markdown)) {
    if (seen.has(n)) continue;
    seen.add(n);
    const rule = byNumber.get(n);
    hits.push({ code: `BR-${n}`, ruleNumber: n, ...(rule ? { match: { id: rule.id, name: rule.name } } : {}) });
  }
  return hits;
}

export function linkPlainRuleCodes(
  markdown: string,
  hits: readonly PlainRuleCodeHit[],
  labelFor: (hit: PlainRuleCodeHit) => string,
): string {
  const byNumber = new Map(hits.filter((h) => h.match).map((h) => [h.ruleNumber, h]));
  let out = '';
  let at = 0;
  for (const [start, end, n] of scan(markdown)) {
    const hit = byNumber.get(n);
    if (!hit?.match) continue;
    out += markdown.slice(at, start) + formatSpecRefMarkdown('node', hit.match.id, labelFor(hit));
    at = end;
  }
  return out + markdown.slice(at);
}
