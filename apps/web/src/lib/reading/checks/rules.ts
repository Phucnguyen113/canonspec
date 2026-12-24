// The reading checks (design 2026-12-22-spec-rewrite §5.7) as pure functions of a loaded
// `ReadingModel`: no database, no LLM. Each returns its findings; `CHECKS` says which are errors
// (a write that would leave one is refused) and which are warnings.
import { findQuote } from '../issue';
import type { CheckId, Finding, ModelAc, ModelElement, ReadingModel } from './types';

type Rule = (m: ReadingModel) => Finding[];

const short = (text: string, max = 60) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const has = (m: ReadingModel) => {
  const set = new Set(m.pieces);
  return (key: string) => set.has(key);
};
/** Every element of the model, with the kind a message names it by. */
function elements(m: ReadingModel): (ModelElement & { kind: string })[] {
  return [
    ...m.items.map((e) => ({ ...e, kind: 'item' })),
    ...m.parts.map((e) => ({ ...e, kind: 'part' })),
    ...m.acs.map((e) => ({ ...e, kind: 'ac' })),
    ...m.questions.map((e) => ({ ...e, kind: 'question' })),
    ...m.others,
  ];
}
const ownedTexts = (m: ReadingModel) => elements(m).filter((e) => e.owned);

/** The piece an AC key is split from: `AC-2.1` → `AC-2`. */
const acBase = (key: string) => /^(AC-\d+)(?:\.\d+)?$/.exec(key)?.[1] ?? null;

/** An owned card is written from its own piece: item `X` from `item:X`, `AC-n(.m)` from `AC-n`, `Qn` from `Qn` (when the piece is in the file). */
const ownPieces: Rule = (m) => {
  const inFile = has(m);
  const out: Finding[] = [];
  const need = (e: ModelElement, piece: string | null) => {
    if (e.owned && piece && inFile(piece) && !e.rewritten.includes(piece)) {
      out.push({ check: 'own-pieces', key: e.key, message: `${e.key} is not written from its own piece ${piece}: name it in sources` });
    }
  };
  for (const e of m.items) need(e, `item:${e.key}`);
  for (const e of m.acs) need(e, acBase(e.key));
  for (const e of m.questions) need(e, /^Q\d+$/.test(e.key) ? e.key : null);
  return out;
};

/** Once the scope is owned, every piece is shown in a rewritten element or dropped. */
const coverage: Rule = (m) =>
  m.owned
    ? [
        ...m.notShown.map((key): Finding => ({ check: 'coverage', key, message: 'no element shows this piece: write it into an element or drop it' })),
        ...m.notRewritten.map((key): Finding => ({ check: 'coverage', key, message: 'shown only verbatim: rewrite it into an element or drop it' })),
      ]
    : [];

const sectionName = (code: string | null) => (code === null ? 'no section' : `section ${code}`);
const oneTarget: Rule = (m) =>
  m.acs
    .filter((a) => a.owned)
    .flatMap((a): Finding[] => {
      if (a.targets.length !== 1) {
        return [{ check: 'one-target', key: a.key, message: `has ${a.targets.length} targets: an AC tests exactly one item or part` }];
      }
      const t = a.targets[0];
      if (a.section !== t.section) {
        return [{ check: 'one-target', key: a.key, message: `is in ${sectionName(a.section)}, its target ${t.key} in ${sectionName(t.section)}` }];
      }
      return [];
    });

const cardAcOrGap: Rule = (m) => {
  const targeted = new Set(m.acs.flatMap((a) => a.targets.map((t) => t.key)));
  return m.items
    .filter((i) => i.owned && !targeted.has(i.key) && !i.gaps.trim())
    .map((i) => ({ check: 'card-ac-or-gap', key: i.key, message: 'no AC tests this card and it has no spec gap: write an AC or say in gaps what the spec leaves open' }));
};

const splitNumbering: Rule = (m) =>
  m.acs
    .filter((a) => a.owned)
    .flatMap((a) =>
      a.rewritten
        .filter((p) => /^AC-\d+$/.test(p) && a.key !== p && !a.key.startsWith(`${p}.`))
        .map((p): Finding => ({ check: 'split-numbering', key: a.key, message: `written from ${p}: key it ${p} or ${p}.m` })),
    );

const NOT_WORD = '[\\p{L}\\p{M}\\p{N}_]';
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PAREN = /[(（][^()（）]*[)）]/gu;
const LATIN = /\p{Script=Latin}/u;
const lower = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();

/** A screen of the project as a reference reads it: its id as a word, its whole name, and the parts of the name that may stand for it. */
export type ScreenRef = { id: string; name: string; pattern: RegExp; whole: string; names: string[] };

/**
 * The names a reference may give after the screen id: the whole name, and each part of it of 3
 * characters or more (split on ` — `, ` – `, ` - `, then the text inside and outside parentheses).
 * `Loan Registration (貸出登録) — Đăng ký cho mượn sách` → also `Loan Registration (貸出登録)`,
 * `Loan Registration`, `貸出登録`, `Đăng ký cho mượn sách`. Lower case, NFC.
 */
export function nameParts(name: string): string[] {
  const whole = lower(name);
  const parts = whole
    .split(/\s+[—–-]\s+/)
    .flatMap((seg) => [seg, seg.replace(PAREN, ' '), ...[...seg.matchAll(PAREN)].map((x) => x[0].slice(1, -1))])
    .map(lower)
    .filter((x) => x.length >= 3);
  return [...new Set([whole, ...parts])].filter(Boolean);
}

/** The project's screens as references, their patterns compiled once (per check run). */
export function screenRefs(screens: ReadingModel['screens']): ScreenRef[] {
  return screens.map((s) => ({
    id: s.id,
    name: s.name,
    pattern: new RegExp(`(?<!${NOT_WORD})${escapeRegExp(s.id.normalize('NFC'))}(?!${NOT_WORD})`, 'giu'),
    whole: lower(s.name),
    names: nameParts(s.name),
  }));
}

/** Where `name` starts within 3 characters after `end` (lower case), or -1. */
function nameAfter(lowered: string, end: number, name: string): number {
  const at = lowered.slice(end, end + 3 + name.length).indexOf(name);
  return at >= 0 && at <= 3 ? end + at : -1;
}

/** The spans of `text` (NFC) holding a screen's whole name written right after its id. */
function screenNameSpans(text: string, refs: ScreenRef[]): [number, number][] {
  const lowered = text.toLowerCase();
  const out: [number, number][] = [];
  for (const r of refs) {
    if (!r.whole) continue;
    for (const x of text.matchAll(r.pattern)) {
      const at = nameAfter(lowered, x.index + x[0].length, r.whole);
      if (at >= 0) out.push([at, at + r.whole.length]);
    }
  }
  return out;
}

const JA_RUN = /`?[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+`?/gu;
/** A sentence ends at `.`, `!`, `?` followed by whitespace or the end, at a newline, or at a table cell's end. */
const SENTENCE_END = /[.!?](?=\s|$)|[\n|]/;
const MEANING = /[(（][^()（）]*\p{Script=Latin}[^()（）]*[)）]/u;
/** `text` with what is inside each parenthesis blanked (same length), so a `.` in a meaning does not end its sentence. */
const blankParens = (text: string) => text.replace(PAREN, (p) => `${p[0]}${'_'.repeat(p.length - 2)}${p[p.length - 1]}`);

/**
 * The Japanese runs of `text` with no `( … )` (or `（ … ）`) holding a Latin letter after them in the
 * same sentence. A run inside such a parenthesis is itself a meaning's reading and is not checked,
 * nor is one inside a screen's whole name written after its id (`refs`).
 */
export function japaneseWithoutMeaning(text: string, refs: ScreenRef[] = []): string[] {
  const nfc = text.normalize('NFC');
  const skip = [
    ...screenNameSpans(nfc, refs),
    ...[...nfc.matchAll(PAREN)].filter((p) => LATIN.test(p[0])).map((p): [number, number] => [p.index, p.index + p[0].length]),
  ];
  const out: string[] = [];
  for (const match of nfc.matchAll(JA_RUN)) {
    const from = match.index;
    const to = from + match[0].length;
    if (skip.some(([a, b]) => from >= a && to <= b)) continue;
    const rest = nfc.slice(to);
    const end = blankParens(rest).search(SENTENCE_END);
    if (!MEANING.test(end < 0 ? rest : rest.slice(0, end))) out.push(match[0].replace(/`/g, ''));
  }
  return out;
}
const japaneseMeaning: Rule = (m) => {
  const refs = screenRefs(m.screens);
  return ownedTexts(m).flatMap((e) =>
    e.texts.flatMap((t): Finding[] => {
      const runs = [...new Set(japaneseWithoutMeaning(t.text, refs))];
      if (!runs.length) return [];
      const named = runs.slice(0, 3).join(', ') + (runs.length > 3 ? ` and ${runs.length - 3} more` : '');
      return [{ check: 'japanese-meaning', key: e.key, message: `${t.field}: ${named} needs its meaning in Latin letters in ( … ) in the same sentence` }];
    }),
  );
};

const BARE_PHRASES = ['màn hình này', 'màn này', 'màn chi tiết', 'màn trước', 'màn sau', 'màn kia'];
const BARE_PHRASE = new RegExp(`(?<!${NOT_WORD})(?:${BARE_PHRASES.join('|')})(?!${NOT_WORD})`, 'giu');
/**
 * The bare screen references in `text`: the listed phrases, and screen ids not followed within 3
 * characters by the screen's name or a part of it (`nameParts`).
 */
export function bareScreenRefs(text: string, refs: ScreenRef[]): string[] {
  const nfc = text.normalize('NFC');
  const lowered = nfc.toLowerCase();
  const out = [...nfc.matchAll(BARE_PHRASE)].map((x) => `"${x[0]}"`);
  for (const r of refs) {
    for (const x of nfc.matchAll(r.pattern)) {
      const end = x.index + x[0].length;
      if (r.names.length && !r.names.some((n) => nameAfter(lowered, end, n) >= 0)) out.push(`${x[0]} without its name "${r.name}"`);
    }
  }
  return out;
}
const bareScreenRef: Rule = (m) => {
  const refs = screenRefs(m.screens);
  return ownedTexts(m).flatMap((e) =>
    e.texts.flatMap((t): Finding[] => {
      const found = [...new Set(bareScreenRefs(t.text, refs))];
      return found.length ? [{ check: 'bare-screen-ref', key: e.key, message: `${t.field}: ${found.join(', ')}: name the screen by its id and name` }] : [];
    }),
  );
};

const LIST_MARKER = /^\s*(?:[-*+]|\d+[.)])\s+/;
/** A Markdown table line: a row (`| … |`) or a separator (`---|:---:`). */
const isTableLine = (line: string) => {
  const t = line.trim();
  return t.startsWith('|') || /^:?-{3,}:?(?:\s*\|\s*:?-{3,}:?)*\s*\|?$/.test(t);
};
/**
 * The sentences of `text` worth comparing: split on `. `, `! `, `? `, newlines and list markers;
 * whitespace-normalised, lower case, 40 characters or more. Table lines are left out (a table
 * header repeats by design).
 */
export function sentencesOf(text: string): string[] {
  return text
    .split('\n')
    .filter((line) => !isTableLine(line))
    .flatMap((line) => line.replace(LIST_MARKER, '').split(/(?<=[.!?])\s+/))
    .map((s) => s.replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '').toLowerCase())
    .filter((s) => s.length >= 40);
}

/** A sentence in two elements; a sentence repeated between two ACs is not one (rule 3, "one place only", is about rules, not test steps). */
const duplicateText: Rule = (m) => {
  const first = new Map<string, { id: string; kind: string; key: string }>();
  const out: Finding[] = [];
  for (const e of ownedTexts(m)) {
    const id = `${e.kind}:${e.key}`;
    const mine = new Set(e.texts.flatMap((t) => sentencesOf(t.text)));
    for (const s of mine) {
      const was = first.get(s);
      if (!was) first.set(s, { id, kind: e.kind, key: e.key });
      // ACs are test cases that each state their own setup and result (split ACs share their source's Given).
      else if (was.id !== id && !(was.kind === 'ac' && e.kind === 'ac')) out.push({ check: 'duplicate-text', key: e.key, message: `repeats a sentence of ${was.kind} ${was.key}: "${short(s)}": keep it in one place` });
    }
  }
  return out;
};

const itemBox: Rule = (m) =>
  m.items
    .filter((i) => i.owned && !i.box && !i.noBoxReason)
    .map((i) => ({ check: 'item-box', key: i.key, message: 'no box on the design and no noBox reason: draw its box or say why it has none' }));

/** An AC waiting on a closed question (Ruling 23: an answered one may still be partly open, so it is left alone). */
const waitQuestion: Rule = (m) =>
  m.acs
    .filter((a): a is ModelAc & { wait: NonNullable<ModelAc['wait']> } => a.wait?.status === 'closed')
    .map((a) => ({ check: 'wait-question', key: a.key, message: `waits on ${a.wait.key}, which is closed: the wait no longer applies; remove it or rewrite the AC from the answer` }));

const issueQuote: Rule = (m) =>
  m.questions.flatMap((q) =>
    q.sides.flatMap((s): Finding[] => {
      const at = s.hash.slice(0, 7);
      const fix = `write ${q.key} again with a fresh issue, or without issue`;
      if (s.text === null) return [{ check: 'issue-quote', key: q.key, message: `side "${s.label}": no text of ${s.piece} at ${at} is stored — ${fix}` }];
      if (!findQuote(s.text, s.quote)) return [{ check: 'issue-quote', key: q.key, message: `side "${s.label}": the quote is not in ${s.piece} at ${at} — ${fix}` }];
      return [];
    }),
  );

export const CHECKS: Record<CheckId, { level: 'error' | 'warning'; run: Rule }> = {
  'own-pieces': { level: 'error', run: ownPieces },
  coverage: { level: 'warning', run: coverage },
  'one-target': { level: 'warning', run: oneTarget },
  'card-ac-or-gap': { level: 'warning', run: cardAcOrGap },
  'split-numbering': { level: 'warning', run: splitNumbering },
  'japanese-meaning': { level: 'warning', run: japaneseMeaning },
  'bare-screen-ref': { level: 'warning', run: bareScreenRef },
  'duplicate-text': { level: 'warning', run: duplicateText },
  'item-box': { level: 'warning', run: itemBox },
  'wait-question': { level: 'warning', run: waitQuestion },
  'issue-quote': { level: 'error', run: issueQuote },
};

/** The checks a project scope runs: its text and coverage (it has no cards, ACs or questions). */
export const PROJECT_CHECKS: readonly CheckId[] = ['coverage', 'japanese-meaning', 'bare-screen-ref', 'duplicate-text'];

/** Runs the given checks (all by default) and splits the findings by level. */
export function runChecks(m: ReadingModel, ids: readonly CheckId[] = Object.keys(CHECKS) as CheckId[]): { errors: Finding[]; warnings: Finding[] } {
  const errors: Finding[] = [];
  const warnings: Finding[] = [];
  for (const id of ids) (CHECKS[id].level === 'error' ? errors : warnings).push(...CHECKS[id].run(m));
  return { errors, warnings };
}
