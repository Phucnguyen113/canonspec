import type { Loc, ReadFilter, ReadingAc, ReadingCard, SpecBundle, SpecBundleBacklink, SpecBundleReading } from '@canonspec/shared';
import { logicCodeLabel } from './logic';
import { metaMatches } from './read-model';
import { backlinksFor } from './refs';

// What the collapsed sections of an item hold (item-sections.tsx), as pure functions: this
// package has no DOM harness, so the component stays markup.

export type SectionKind = 'ac' | 'question' | 'rule' | 'source';

/** The ACs of a card: its own, then those that sit under an earlier card and also target this one. */
export function cardAcs(reading: SpecBundleReading, cardId: string): ReadingAc[] {
  const own = reading.cards.find((c) => c.id === cardId)?.acs ?? [];
  const shared = reading.cards.flatMap((c) => (c.id === cardId ? [] : c.acs.filter((a) => a.alsoOn?.includes(cardId))));
  return [...own, ...shared];
}

/** The cards an AC targets besides the one it is shown under, in card order. */
export function otherTargets(reading: SpecBundleReading, ac: ReadingAc, cardId: string): ReadingCard[] {
  if (!ac.alsoOn) return [];
  return reading.cards.filter((c) => c.id !== cardId && (ac.alsoOn!.includes(c.id) || c.acs.includes(ac)));
}

// `BR-3`, `UI-2` or `B12`: a whole code, not the head of `BR-30`, `BR-3.1` or `BR-3-1`.
const CODE = /(^|[^\w-])([A-Z][A-Z0-9_]*-\d+|[A-Z]{1,3}\d+)(?![\w-]|\.\d)/g;
const RULE_CODE = /^[A-Z][A-Z0-9_]*-\d+$/;
// `tải lại trang (F5)`, `phím F5`: a key of the keyboard, not an item.
const KEYBOARD = /(?:tải lại(?: trang)?|phím)\s*\(?$/i;
// A link says itself what it points at; the code in its label may be another screen's,
// unless it stays on the page (`[BR-3](#br-3)`).
const LINK = /\[[^\]]*\]\((?!#)[^)]*\)/g;

/** Whether the words around a code give it to another screen: `(B1, nút sửa) ở sc0102`, `BR-3 của sc0102`, `sc0102 Chi tiết (B1 đến B12)`. */
function otherScreenTest(ownId: unknown): (before: string, after: string) => boolean {
  // Screens of a project share the form of their IDs; one with no digits gives nothing to go by.
  if (typeof ownId !== 'string' || !/\d/.test(ownId)) return () => false;
  const form = ownId.replace(/[^\w]/g, '\\$&').replace(/\d+/g, (d) => `\\d{${d.length}}`);
  const pre = new RegExp(`(?:^|[^\\w-])(${form})(?!\\w)[^().,;:|\\n]*(?:\\([^()\\n]*)?$`);
  const post = new RegExp(`^(?:[^()\\n]{0,60}\\))?\\s*(?:ở|của)\\s+(${form})(?!\\w)`);
  return (before, after) => [pre.exec(before), post.exec(after)].some((m) => m !== null && m[1] !== ownId);
}

function codesIn(locs: (Loc | undefined)[], isOther: (before: string, after: string) => boolean): string[] {
  const text = locs.flatMap((l) => Object.values(l ?? {})).join('\n').replace(LINK, ' ');
  const codes = new Set<string>();
  for (const m of text.matchAll(CODE)) {
    const start = m.index + m[1].length;
    // After a slash it is a list (`BR-1/BR-2`) only when a code stands before it; `sc0102/BR-3` is another screen's.
    if (m[1] === '/' && !/[A-Z]-?\d+$/.test(text.slice(0, m.index))) continue;
    if (/^F\d+$/.test(m[2]) && KEYBOARD.test(text.slice(0, start))) continue;
    if (isOther(text.slice(Math.max(0, start - 160), start), text.slice(start + m[2].length, start + m[2].length + 160))) continue;
    codes.add(m[2]);
  }
  return [...codes];
}

interface CodeIndex {
  // Rules by code, and every item's or rule's own code.
  rules: Map<string, string>;
  own: Map<string, string>;
  // What each item or rule writes out.
  named: Map<string, string[]>;
}

const indexes = new WeakMap<SpecBundle, CodeIndex>();

/**
 * The codes the texts of a screen write out (`theo BR-3`, `ô từ ngày (B9)`): imported specs name
 * rules and items this way, with no ref. Built once per bundle: every card asks for it.
 */
function codeIndex(bundle: SpecBundle): CodeIndex {
  const known = indexes.get(bundle);
  if (known) return known;
  const isOther = otherScreenTest(bundle.screen?.meta?.screenId);
  const entries = bundle.reading
    ? bundle.reading.cards.map((c) => ({ id: c.id, code: c.key, rule: c.kind === 'part', texts: [c.description, c.facts, c.gaps] }))
    : [
        ...(bundle.nodes ?? []).map((n) => ({ id: n.id, code: n.externalKey, rule: false, texts: [bundle.specs?.[n.id]?.logic] })),
        ...(bundle.logic ?? []).map((r) => ({ id: r.id, code: logicCodeLabel(r), rule: true, texts: [r.logic] })),
      ];
  const index: CodeIndex = { rules: new Map(), own: new Map(), named: new Map() };
  for (const e of entries) {
    if (e.code) index.own.set(e.id, e.code);
    // ERRORS, HISTORY and the like are parts too, but not rules.
    if (e.rule && e.code && RULE_CODE.test(e.code)) index.rules.set(e.code, e.id);
    index.named.set(e.id, codesIn(e.texts, isOther));
  }
  indexes.set(bundle, index);
  return index;
}

/** Rules an item's text names by code, then rules whose text names the item's own code. */
function rulesByCode(bundle: SpecBundle, nodeId: string): { named: string[]; naming: string[] } {
  const { rules, own, named } = codeIndex(bundle);
  const code = own.get(nodeId);
  return {
    named: (named.get(nodeId) ?? []).flatMap((c) => rules.get(c) ?? []),
    naming: code ? [...rules.values()].filter((id) => named.get(id)?.includes(code)) : [],
  };
}

/**
 * RefKeys of the rules tied to an item: rules its text links to or names by code, then rules of
 * this screen that link to it or name it. A customer's file names only rules it already holds.
 */
export function relatedRules(bundle: SpecBundle, nodeId: string): string[] {
  const { refs } = bundle;
  const self = `node:${nodeId}`;
  const linked = [...(refs?.outgoing?.[self] ?? []), ...(refs?.outgoing?.[`reading:${nodeId}`] ?? [])].filter((key) => {
    const target = refs?.targets[key];
    return target?.isRule && !target.broken && (target.exported || bundle.reading !== undefined);
  });
  const byCode = rulesByCode(bundle, nodeId);
  const parts = (bundle.reading?.cards ?? []).filter((c) => c.kind === 'part').map((c) => c.id);
  const rules = new Set([...(bundle.logic ?? []).map((r) => r.id), ...parts].map((id) => `node:${id}`));
  const mentioning = backlinksFor(bundle, self).map((b) => b.from).filter((from) => rules.has(from));
  // A draft rule gives no backlink; its own text says what it mentions.
  const drafts = parts.filter((id) => refs?.outgoing?.[`reading:${id}`]?.includes(self as never)).map((id) => `node:${id}`);
  return [...new Set<string>([...linked, ...byCode.named.map((id) => `node:${id}`), ...mentioning, ...drafts, ...byCode.naming.map((id) => `node:${id}`)])].filter((key) => key !== self);
}

/** Where else an item is mentioned: its backlinks without the rules `relatedRules` lists. */
export function otherBacklinks(bundle: SpecBundle, nodeId: string): SpecBundleBacklink[] {
  const listed = new Set(relatedRules(bundle, nodeId));
  return backlinksFor(bundle, `node:${nodeId}`).filter((b) => !listed.has(b.from));
}

/** Whether what a filter looks for sits in this section of the card. */
export function cardMatchesSection(card: ReadingCard, acs: ReadingAc[], kind: SectionKind, filter: ReadFilter): boolean {
  if (kind === 'ac') return acs.some((a) => metaMatches(a, filter));
  if (kind === 'question') return card.questions.some((q) => metaMatches(q, filter));
  if (kind === 'source') return metaMatches(card, filter) || (filter === 'notRewritten' && card.unrewritten.length > 0);
  return false;
}

export function defaultOpen(o: { openAll: boolean; filter: ReadFilter | null; matches: boolean }): boolean {
  return o.openAll || (o.filter !== null && o.matches);
}
