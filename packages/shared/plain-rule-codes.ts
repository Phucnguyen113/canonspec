// Hand-typed `BR-n` codes in spec logic (2026-10-16-business-rules-readable-refs, section 4).
// Never converted silently: find reports them, link rewrites only on an explicit author action.
//
// parseSpecMarkdown does not expose source offsets and link must rewrite the ORIGINAL string, so
// this scans the raw text line by line with the parser's own rules for what is NOT plain text:
// a code span (backtick pair, non-empty) and a `[..](..)` link/ref (LINK_RE, shared). Everything
// else -- including inside **strong** -- is text.

import type { LocMap } from './loc-access';
import { formatSpecRefMarkdown } from './spec-ref';
import { classifyLinkHref, LINK_RE } from './spec-markdown';

export type PlainRuleCodeHit = { code: string; ruleNumber: number; match?: { id: string; name: LocMap } };

type RuleRef = { id: string; ruleNumber: number; name: LocMap };

// One boundary rule for find and link: not preceded by a Latin letter/digit, `BR-` upper-case
// only, digits not followed by a digit (CJK and punctuation are boundaries).
const CODE_RE = /BR-(\d+)(?!\d)/y;
const ALNUM_RE = /[A-Za-z0-9]/;

type Occurrence = {
  start: number;
  end: number;
  n: number;
  // Set when the code sits in the label of a link the parser flattens to plain text.
  wrapper?: { start: number; end: number; labelStart: number; labelEnd: number };
};

/** Codes in line[from, to) as plain text, boundary rule included. Offsets are line-relative. */
function codesIn(line: string, from: number, to: number): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let i = from; i < to; i += 1) {
    // Manual previous-char check instead of a lookbehind (old Safari throws on it at load).
    if (line[i] !== 'B' || (i > 0 && ALNUM_RE.test(line[i - 1]))) continue;
    CODE_RE.lastIndex = i;
    const m = CODE_RE.exec(line);
    if (m && i + m[0].length <= to) {
      out.push([i, i + m[0].length, Number(m[1])]);
      i += m[0].length - 1;
    }
  }
  return out;
}

/** Every plain-text code occurrence in `src`, in source order. */
function scan(src: string): Occurrence[] {
  const out: Occurrence[] = [];
  let lineStart = 0;
  for (const line of src.split('\n')) {
    let i = 0;
    let textFrom = 0;
    const flushText = (to: number) => {
      for (const [s, e, n] of codesIn(line, textFrom, to)) out.push({ start: lineStart + s, end: lineStart + e, n });
    };
    while (i < line.length) {
      const ch = line[i];
      if (ch === '`') {
        const end = line.indexOf('`', i + 1);
        if (end > i + 1) {
          flushText(i);
          i = end + 1;
          textFrom = i;
          continue;
        }
      } else if (ch === '[') {
        const link = LINK_RE.exec(line.slice(i));
        if (link) {
          flushText(i);
          const end = i + link[0].length;
          if (classifyLinkHref(link[2]) === 'text') {
            // The parser keeps only the label, as raw text: scan it, remember the whole link.
            const wrapper = { start: lineStart + i, end: lineStart + end, labelStart: lineStart + i + 1, labelEnd: lineStart + i + 1 + link[1].length };
            for (const [s, e, n] of codesIn(line, i + 1, i + 1 + link[1].length)) {
              out.push({ start: lineStart + s, end: lineStart + e, n, wrapper });
            }
          }
          i = end;
          textFrom = i;
          continue;
        }
      }
      i += 1;
    }
    flushText(line.length);
    lineStart += line.length + 1;
  }
  return out;
}

export function findPlainRuleCodes(markdown: string, rules: readonly RuleRef[]): PlainRuleCodeHit[] {
  const byNumber = new Map(rules.map((r) => [r.ruleNumber, r]));
  const seen = new Set<number>();
  const hits: PlainRuleCodeHit[] = [];
  for (const { n } of scan(markdown)) {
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
  const ref = (n: number) => {
    const hit = byNumber.get(n);
    return hit?.match ? formatSpecRefMarkdown('node', hit.match.id, labelFor(hit)) : null;
  };
  let out = '';
  let at = 0;
  const occs = scan(markdown);
  for (let k = 0; k < occs.length; k += 1) {
    const { start, end, n, wrapper } = occs[k];
    if (wrapper) {
      // An unsafe-href link renders as its label only, so replace the whole link with the label
      // (codes -> refs); a label with no matched code stays untouched.
      const inLink = occs.filter((o) => o.wrapper === wrapper);
      k += inLink.length - 1;
      if (!inLink.some((o) => ref(o.n))) continue;
      out += markdown.slice(at, wrapper.start);
      let p = wrapper.labelStart;
      for (const o of inLink) {
        const r = ref(o.n);
        if (!r) continue;
        out += markdown.slice(p, o.start) + r;
        p = o.end;
      }
      out += markdown.slice(p, wrapper.labelEnd);
      at = wrapper.end;
      continue;
    }
    const r = ref(n);
    if (!r) continue;
    out += markdown.slice(at, start) + r;
    at = end;
  }
  return out + markdown.slice(at);
}
