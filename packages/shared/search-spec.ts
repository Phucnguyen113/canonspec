// Pure spec search for the `search_spec` MCP tool (2026-09-28-spec-search-mcp). DB-free on
// purpose: the tool loads one project's rows and hands them here, so every ranking rule is
// testable without Postgres. Substring matching, not tokenising -- Japanese has no word spaces --
// with the vocabulary gap (abbreviations, synonyms, other languages) bridged by the calling agent
// passing several terms, not by anything clever here.
import type { LocMap } from './loc-access';
import { parseRuleCodeQuery } from './item-code';
import { normalizeSearchText } from './normalize-logic';
import { emphasisEnd, quoteContent, splitSpecTables } from './spec-markdown';

export type SearchField = 'itemName' | 'logic' | 'minMaxDefault' | 'section' | 'screenName' | 'ruleCode';

// Display order for matchedFields, and the weight each field contributes per distinct term.
const FIELD_ORDER: readonly SearchField[] = ['itemName', 'logic', 'minMaxDefault', 'section', 'screenName'];
const FIELD_WEIGHT: Record<SearchField, number> = { itemName: 3, logic: 2, minMaxDefault: 2, section: 1, screenName: 1, ruleCode: 0 };
const RULE_CODE_SCORE = 100;
// Only these make an item a hit. Screen/section text is shared by every item under it, so a match
// there alone would return a whole screen's worth of unrelated items.
const OWN_FIELDS: ReadonlySet<SearchField> = new Set(['itemName', 'logic', 'minMaxDefault']);
// Where the snippet is cut from, most informative first.
const SNIPPET_FIELDS: readonly SearchField[] = ['logic', 'minMaxDefault', 'itemName'];

export const MIN_SEARCH_TERM_LENGTH = 2;
export const SEARCH_SNIPPET_CHARS = 200;

export interface FoldedText {
  text: string;
  // origIndex[i] = index in the original string of the character folded text[i] came from.
  origIndex: number[];
}

/**
 * Cheap whole-string fold used for matching (term keys and every entry's `match` text): NFKC, then
 * normalizeSearchText's diacritic/`đ`/case fold, whitespace-collapsed and trimmed -- no origIndex,
 * so it's O(length) with a single native `.normalize()` call instead of one per code point.
 * `normalizeSearchText`/NFKC applied to a whole string can occasionally disagree in edge cases
 * with `foldForSearch`'s per-code-point pass below (e.g. a combining sequence NFKC only reorders
 * when seen alongside its neighbours) -- rare enough to accept for matching, and `snippetFrom`
 * falls back gracefully on the rare occasion the two disagree on where a match starts.
 */
function quickFold(value: string): string {
  return normalizeSearchText(value.normalize('NFKC')).replace(/\s+/g, ' ').trim();
}

/**
 * NFKC (full-width `ＪＦ` → `jf`), then normalizeSearchText's diacritic/`đ`/case fold, with
 * whitespace runs collapsed to one space and trimmed. Folded one code point at a time so each
 * output character can be traced back to the original -- snippets are cut from the original text,
 * which the user must be able to read, not from the folded one. Used only where that traceability
 * is needed (snippetFrom); everywhere else uses the cheaper quickFold above.
 */
export function foldForSearch(value: string): FoldedText {
  let text = '';
  const origIndex: number[] = [];
  let offset = 0;
  for (const ch of value) {
    const folded = normalizeSearchText(ch.normalize('NFKC')).replace(/\s+/g, ' ');
    for (let k = 0; k < folded.length; k++) {
      const out = folded[k];
      if (out === ' ' && (text === '' || text.endsWith(' '))) continue;
      text += out;
      origIndex.push(offset);
    }
    offset += ch.length;
  }
  if (text.endsWith(' ')) {
    text = text.slice(0, -1);
    origIndex.pop();
  }
  return { text, origIndex };
}

/** Just enough markdown removal that `**Tối đa**` matches "toi da" and snippets read as prose.
 * Bracketed screen codes like `[Ad_JF_004]` are content, so only `[text](url)` links unwrap.
 * A table becomes one line per row, its cells joined by ` · `. */
export function stripMarkdown(markdown: string): string {
  return splitSpecTables(markdown)
    .map((part) =>
      'text' in part
        ? stripInlineMarkdown(stripBlockMarkers(stripLinks(stripEmphasis(part.text))))
        : part.rows.map((row) => row.map((cell) => stripInlineMarkdown(stripLinks(stripEmphasis(cell)))).filter(Boolean).join(' · ')).join('\n'),
    )
    .join('\n');
}

// The single `*` pairs the parser reads as italic; any other `*` is text (`*必須`).
function stripEmphasis(text: string): string {
  if (!text.includes('*')) return text;
  return text.split('\n').map(stripLineEmphasis).join('\n');
}

function stripLineEmphasis(line: string): string {
  let out = '';
  for (let i = 0; i < line.length; ) {
    const end = line[i] === '*' ? emphasisEnd(line, i) : -1;
    if (end !== -1) {
      out += stripLineEmphasis(line.slice(i + 1, end));
      i = end + 1;
      continue;
    }
    const token = /^(?:`[^`]+`|\*\*)/.exec(line.slice(i))?.[0] ?? line[i];
    out += token;
    i += token.length;
  }
  return out;
}

function stripLinks(text: string): string {
  return text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1');
}

// Line-start syntax; never applied to a table cell, which holds inline content only.
function stripBlockMarkers(text: string): string {
  let inQuote = false;
  return text
    .split('\n')
    .map((line) => {
      const quoted = quoteContent(line, inQuote);
      inQuote = quoted !== null;
      return quoted ?? line;
    })
    .join('\n')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]*(?:[-*+]|\d+\.)[ \t]+/gm, '');
}

function stripInlineMarkdown(text: string): string {
  return text.replace(/`[^`]+`|<br\s*\/?>/gi, (token) => (token[0] === '`' ? token : ' ')).replace(/\*\*|__|~~|`/g, '');
}

export interface SearchSpecRow {
  nodeId: string;
  badge: number;
  ruleNumber?: number | null;
  externalKey?: string | null;
  specScope?: string;
  screenId: string;
  screenCode: string;
  screenName: string;
  screenDescription: string | null;
  screenStatus: string;
  itemName: LocMap;
  logic: LocMap | null;
  // Non-null min/max/default/formatPlaceholder values, in that order.
  constraints: string[];
  sectionName: LocMap | null;
}

export interface SearchSpecOptions {
  // Preferred language for the snippet; the rest of `languages` are still searched.
  language: string;
  languages: readonly string[];
  limit: number;
}

export interface SearchSpecHit<R extends SearchSpecRow> {
  row: R;
  score: number;
  matchedTerms: string[];
  matchedFields: SearchField[];
  snippet: string;
  // Omitted when the snippet came from a language-less field (constraints).
  snippetLanguage?: string;
}

export type SearchSpecResult<R extends SearchSpecRow> =
  | { ok: true; hits: SearchSpecHit<R>[]; truncated: boolean }
  | { ok: false; error: string };

interface Entry {
  language?: string;
  original: string;
  // quickFold(original) -- matching only. Snippet cutting re-folds `original` with foldForSearch
  // on demand (see snippetFrom), so no origIndex is kept here.
  match: string;
}

interface Term {
  raw: string;
  key: string;
}

function entry(original: string, language?: string): Entry {
  return { language, original, match: quickFold(original) };
}

function locEntries(loc: LocMap | null, languageOrder: readonly string[], transform: (text: string) => string = (t) => t): Entry[] {
  if (!loc) return [];
  const entries: Entry[] = [];
  for (const language of languageOrder) {
    const text = loc[language];
    if (text && text.trim()) entries.push(entry(transform(text), language));
  }
  return entries;
}

// Re-folds `original` with the exact per-code-point foldForSearch, just for this one entry, to
// map the match back to original-text indices -- see quickFold's doc comment for why matching
// uses the cheap fold but this one call still needs the precise, traceable one.
function snippetFrom(original: string, term: string): string {
  const mapped = foldForSearch(original);
  let at = mapped.text.indexOf(term);
  let termLength = term.length;
  if (at < 0) {
    // quickFold (matching) and foldForSearch (cutting) disagreed on this string -- fall back to
    // the text start with a zero-length window so a snippet is still produced, not thrown away.
    at = 0;
    termLength = 0;
  }
  const start = mapped.origIndex.length > 0 ? mapped.origIndex[at] : 0;
  const end = termLength > 0 ? mapped.origIndex[at + termLength - 1] + 1 : start;
  const lead = Math.max(0, Math.floor((SEARCH_SNIPPET_CHARS - (end - start)) / 2));
  let to = Math.min(original.length, Math.max(start - lead, 0) + SEARCH_SNIPPET_CHARS);
  let from = Math.max(0, to - SEARCH_SNIPPET_CHARS);
  // from/to are UTF-16 indices and can land inside an astral character's surrogate pair. Widen
  // `from` back by one to keep a split pair whole (snippet grows by at most 1 char); pull `to`
  // back by one to drop a dangling half rather than emit a lone surrogate.
  if (from > 0 && isLowSurrogate(original.charCodeAt(from))) from -= 1;
  if (to < original.length && isHighSurrogate(original.charCodeAt(to - 1))) to -= 1;
  const body = original.slice(from, to).replace(/\s+/g, ' ').trim();
  return `${from > 0 ? '…' : ''}${body}${to < original.length ? '…' : ''}`;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function compareHits<R extends SearchSpecRow>(a: SearchSpecHit<R>, b: SearchSpecHit<R>): number {
  const approved = (hit: SearchSpecHit<R>) => (hit.row.screenStatus === 'approved' ? 0 : 1);
  return (
    b.score - a.score ||
    approved(a) - approved(b) ||
    a.row.screenCode.localeCompare(b.row.screenCode) ||
    a.row.badge - b.row.badge ||
    a.row.nodeId.localeCompare(b.row.nodeId)
  );
}

export function searchSpecItems<R extends SearchSpecRow>(
  rows: readonly R[],
  terms: readonly string[],
  options: SearchSpecOptions,
): SearchSpecResult<R> {
  const seen = new Set<string>();
  const folded: Term[] = [];
  for (const raw of terms) {
    const key = quickFold(raw);
    if (key.length < MIN_SEARCH_TERM_LENGTH || seen.has(key)) continue;
    seen.add(key);
    folded.push({ raw, key });
  }
  if (folded.length === 0) {
    return {
      ok: false,
      error: `every term was shorter than ${MIN_SEARCH_TERM_LENGTH} characters after folding case, width and diacritics -- pass longer terms`,
    };
  }

  const ruleCodes = new Map<number, string>();
  for (const raw of terms) {
    const n = parseRuleCodeQuery(raw);
    if (n !== null && !ruleCodes.has(n)) ruleCodes.set(n, raw);
  }
  const keyTerms = new Map<string, string>();
  for (const raw of terms) {
    const k = raw.trim().toLowerCase();
    if (k && !keyTerms.has(k)) keyTerms.set(k, raw);
  }
  const languageOrder = [options.language, ...options.languages.filter((l) => l !== options.language)];
  const hits: SearchSpecHit<R>[] = [];

  for (const row of rows) {
    const fields: Record<SearchField, Entry[]> = {
      itemName: locEntries(row.itemName, languageOrder),
      logic: locEntries(row.logic, languageOrder, stripMarkdown),
      minMaxDefault: row.constraints.length > 0 ? [entry(row.constraints.join(' · '))] : [],
      section: locEntries(row.sectionName, languageOrder),
      ruleCode: [],
      screenName: [row.screenName, row.screenDescription ?? ''].filter((t) => t.trim()).map((t) => entry(t)),
    };

    let score = 0;
    let ownMatch = false;
    const matchedTerms = new Set<string>();
    const matchedFields: SearchField[] = [];
    // `BR-n` is the rule's code, not text in any field: match it by number, above any text match.
    // An item with an original ID (`BR-3`, `UI-6`) matches that ID instead, case-insensitively.
    const keyTerm = row.externalKey ? keyTerms.get(row.externalKey.trim().toLowerCase()) : undefined;
    if (keyTerm !== undefined) {
      score += RULE_CODE_SCORE;
      ownMatch = true;
      matchedTerms.add(keyTerm);
      matchedFields.push('ruleCode');
    } else if (!row.externalKey && row.specScope === 'screen' && row.ruleNumber != null && ruleCodes.has(row.ruleNumber)) {
      score += RULE_CODE_SCORE;
      ownMatch = true;
      matchedTerms.add(ruleCodes.get(row.ruleNumber)!);
      matchedFields.push('ruleCode');
    }
    for (const field of FIELD_ORDER) {
      let fieldMatched = false;
      for (const term of folded) {
        if (fields[field].some((e) => e.match.includes(term.key))) {
          score += FIELD_WEIGHT[field];
          matchedTerms.add(term.raw);
          fieldMatched = true;
        }
      }
      if (fieldMatched) {
        matchedFields.push(field);
        if (OWN_FIELDS.has(field)) ownMatch = true;
      }
    }
    if (!ownMatch) continue;

    let snippet = '';
    let snippetLanguage: string | undefined;
    search: for (const field of SNIPPET_FIELDS) {
      for (const candidate of fields[field]) {
        for (const term of folded) {
          if (candidate.match.includes(term.key)) {
            snippet = snippetFrom(candidate.original, term.key);
            snippetLanguage = candidate.language;
            break search;
          }
        }
      }
    }

    // A hit found only by its BR code has no text match: show the item's name instead.
    if (!snippet && matchedFields.includes('ruleCode')) {
      const named = fields.itemName.find((e) => e.original.trim());
      if (named) {
        snippet = snippetFrom(named.original, '');
        snippetLanguage = named.language;
      }
    }

    hits.push({
      row,
      score,
      matchedTerms: folded.filter((t) => matchedTerms.has(t.raw)).map((t) => t.raw),
      matchedFields,
      snippet,
      ...(snippetLanguage ? { snippetLanguage } : {}),
    });
  }

  hits.sort(compareHits);
  return { ok: true, hits: hits.slice(0, options.limit), truncated: hits.length > options.limit };
}
