// Independent ID count for `canonspec import`: regexes over the raw file text, on purpose NOT sharing code with the
// parser (formats/ssot.mjs). The report compares these lists with what the parser put in the bundle, so a parser bug
// shows up as a mismatch instead of a silent drop. `comparePieces` does the same for the source pieces: every element
// of a bundle must name pieces the bundle holds.

import { normalizeText } from './markdown.mjs';

/**
 * @typedef {{ items: string[], anchors: string[], br: string[], ui: string[], acs: string[], questions: string[] }} Counts
 * @typedef {{ kind: keyof Counts | 'pieces', missingInBundle: string[], extraInBundle: string[],
 *   unsourced?: string[], named?: Array<{ element: string, piece: string }> }} Mismatch  the last two on `pieces` only
 */

const ITEM_CELL = /^[A-Z]{1,3}\d+$/;
const AC_CELL = /^AC-\d+$/;
const Q_CELL = /^Q\d+$/;
// Struck out by the BrSE (removed, kept for history): a key cell wholly struck out (`~~AC-12~~`), and a rule list item
// whose key sits inside a strike (`- ~~**UI-4. Name.**~~<a id="ui-4"></a> …`). Neither is counted. A cell struck only
// in part (`A5 ~~A1~~`) is no key either (the patterns below need the whole cell), so the parser's key is reported.
const STRUCK = /^\s*~~\s*[^~]+?\s*~~\s*$/;
const STRUCK_RULE_LINE = /^\s*[-*]\s+[*~\s]*~~[*~\s]*(?:BR|UI)-\d+\b/;
const ANCHOR_TAG = /<a\s[^>]*>\s*<\/a>/gi;

function firstCell(line) {
  const t = line.trim();
  if (!t.startsWith('|')) return null;
  const rest = t.slice(1);
  const end = rest.search(/(?<!\\)\|/);
  return (end === -1 ? rest : rest.slice(0, end)).trim();
}

function rowKeys(text, pattern) {
  const out = [];
  for (const line of normalizeText(text).split('\n')) {
    const cell = firstCell(line);
    if (cell !== null && !STRUCK.test(cell) && pattern.test(cell)) out.push(cell);
  }
  return out;
}

const uniq = (xs) => [...new Set(xs)];

function anchorKeys(text, prefix) {
  const re = new RegExp(`<a\\s+id=["']${prefix}-(\\d+)["']`, 'gi');
  const live = normalizeText(text)
    .split('\n')
    .filter((line) => !STRUCK_RULE_LINE.test(line.replace(ANCHOR_TAG, '')))
    .join('\n');
  return uniq([...live.matchAll(re)].map((m) => `${prefix.toUpperCase()}-${m[1]}`));
}

/** @returns {Counts} ID lists found by regex in the raw spec text, QA text and parsed annotation-boxes JSON. */
export function countInFile(specText, qaText, boxes) {
  const anchors = [];
  if (boxes && typeof boxes === 'object') {
    for (const entry of Object.values(boxes)) {
      if (entry && typeof entry === 'object' && entry.boxes && typeof entry.boxes === 'object') anchors.push(...Object.keys(entry.boxes));
    }
  }
  const items = uniq(rowKeys(specText, ITEM_CELL));
  // A box with no item row cannot become an anchor (the parser lists it as box-without-item), so it is not counted.
  return {
    items,
    anchors: uniq(anchors).filter((k) => items.includes(k)),
    br: anchorKeys(specText, 'br'),
    ui: anchorKeys(specText, 'ui'),
    acs: uniq(rowKeys(specText, AC_CELL)),
    questions: qaText ? uniq(rowKeys(qaText, Q_CELL)) : [],
  };
}

function diff(inFile, inBundle) {
  const f = new Set(inFile);
  const b = new Set(inBundle);
  return {
    missingInBundle: inFile.filter((k) => !b.has(k)),
    extraInBundle: uniq(inBundle).filter((k) => !f.has(k)),
  };
}

/** What the bundle holds, in the same shape as `Counts`. MESSAGES / STATES rules have no anchor and are not counted. */
function bundleCounts(bundle) {
  const ruleKeys = (bundle.rules ?? []).map((r) => r.key);
  return {
    items: (bundle.items ?? []).map((i) => i.key),
    anchors: (bundle.items ?? []).filter((i) => i.designKey != null || i.bbox != null).map((i) => i.key),
    br: ruleKeys.filter((k) => /^BR-\d+$/.test(k)),
    ui: ruleKeys.filter((k) => /^UI-\d+$/.test(k)),
    acs: (bundle.acs ?? []).map((a) => a.key),
    questions: (bundle.questions ?? []).map((q) => String(q.key).replace(/^.*\//, '')),
  };
}

/** @returns {Mismatch[]} one entry per kind whose file list and bundle list differ. */
export function compareCounts(file, bundle) {
  const inBundle = bundleCounts(bundle);
  const out = [];
  for (const kind of ['items', 'anchors', 'br', 'ui', 'acs', 'questions']) {
    const d = diff(file[kind] ?? [], inBundle[kind]);
    if (d.missingInBundle.length || d.extraInBundle.length) out.push({ kind, ...d });
  }
  return out;
}

/**
 * Elements without their source: every piece key an element names that `bundle.pieces` does not hold, and (by element
 * key) every element that names no piece, or an item / rule / AC / question / actor without its own piece (an actor's
 * is its roles-table row, `<overview>#role:<slug>`). Exempt, as there is
 * nothing to name: a shared spec with no text (the server skips it and leaves its row as it is), and an overview with
 * no text and no actors (the server still writes its empty body, with no source link).
 * Besides `missingInBundle` (all of these keys), the mismatch says which is which: `unsourced`, element keys with no
 * piece of their own (or none at all); `named`, pieces an element names that the file does not have (left out when
 * the element is already in `unsourced`).
 * @returns {Mismatch[]} empty, or one `pieces` mismatch
 */
export function comparePieces(bundle) {
  const have = new Set((bundle.pieces ?? []).map((p) => p.key));
  const { screen, sections = [], items = [], rules = [], acs = [], questions = [], sharedSpecs = [], overview } = bundle;
  const elements = [
    ...(screen ? [[screen.screenId, screen]] : []),
    ...sections.map((s) => [s.code, s]),
    ...[...items, ...rules, ...acs, ...questions, ...sharedSpecs].map((e) => [String(e.key).replace(/^.*\/(?=Q\d+$)/, ''), e]),
    ...(overview ? [['overview', overview], ...(overview.actors ?? []).map((a) => [a.name, a])] : []),
  ];
  const named = elements.flatMap(([element, e]) => (e.pieces ?? []).filter((k) => !have.has(k)).map((piece) => ({ element, piece })));
  const unsourced = [];
  const noText = new Set(sharedSpecs.filter((s) => s.logic === ''));
  if (overview && overview.body === '' && !overview.actors?.length) noText.add(overview);
  for (const [key, e] of elements) if (!e.pieces?.length && !noText.has(e)) unsourced.push(key);
  const need = (key, matches) => {
    if (![...have].some(matches)) unsourced.push(key);
  };
  for (const { key } of items) need(key, (k) => k === `item:${key}`);
  // MESSAGES / STATES name table rows or a text piece; naming at least one (above) is all they need.
  for (const { key } of rules) if (key !== 'MESSAGES' && key !== 'STATES') need(key, (k) => k === key);
  for (const { key } of acs) need(key, (k) => k === key);
  for (const q of questions) {
    const id = String(q.key).replace(/^.*\//, '');
    need(id, (k) => k === id);
  }
  for (const a of overview?.actors ?? []) {
    if (!(a.pieces ?? []).some((k) => k.includes('#role:') && have.has(k))) unsourced.push(a.name);
  }
  const missing = [...named.map((n) => n.piece), ...unsourced];
  if (!missing.length) return [];
  const bare = new Set(unsourced);
  return [{ kind: 'pieces', missingInBundle: uniq(missing), extraInBundle: [], unsourced: uniq(unsourced), named: named.filter((n) => !bare.has(n.element)) }];
}
