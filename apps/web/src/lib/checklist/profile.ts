// Checklist profile (contract C1, 2026-11-25-agent-first plan): how one team's checklist workbook
// is laid out -- which header texts name which columns, which words mean pass / fail, where the
// rows point at acceptance criteria. Written by the agent after `checklist inspect`, confirmed by
// the person once, committed as `.canonspec/qa/<name>.profile.json`. Pure: no database.
import { z } from 'zod';

export const COLUMN_KEYS = ['id', 'screen', 'role', 'area', 'precondition', 'steps', 'expected', 'priority', 'notes', 'viewpoint', 'testData'] as const;
export type ColumnKey = (typeof COLUMN_KEYS)[number];

export const RESULT_KINDS = ['pass', 'fail', 'pending', 'na'] as const;
export type ResultKind = (typeof RESULT_KINDS)[number];

const headerText = z.string().trim().min(1).max(200);
const headerTexts = z.union([headerText, z.array(headerText).min(1).max(10)]);
const words = z.array(z.string().trim().min(1).max(100)).max(50);
const pattern = z.string().min(1).max(300);

export const checklistProfileSchema = z.object({
  name: z.string().trim().min(1).max(100),
  sheets: z
    .object({ include: pattern.optional(), exclude: pattern.optional(), skipHidden: z.boolean().optional() })
    .optional(),
  header: z.object({ match: z.array(headerText).min(1).max(20) }),
  columns: z.object(Object.fromEntries(COLUMN_KEYS.map((k) => [k, headerTexts.optional()])) as Record<ColumnKey, z.ZodOptional<typeof headerTexts>>),
  runs: z
    .array(
      z.object({
        env: z.string().trim().max(100).optional(),
        result: headerText,
        tester: headerText.optional(),
        date: headerText.optional(),
        note: headerText.optional(),
        bug: headerText.optional(),
      }),
    )
    .max(10),
  results: z.object({ pass: words.min(1), fail: words.min(1), pending: words.optional(), na: words.optional() }),
  refs: z
    .object({ columns: z.array(z.enum(COLUMN_KEYS)).max(COLUMN_KEYS.length).optional(), ac: pattern.optional(), specVersion: pattern.optional() })
    .optional(),
  screen: z.object({ from: z.enum(['sheet', 'column']).optional() }).optional(),
  dateFormat: z.enum(['dmy', 'mdy', 'ymd']).optional(),
});

export type ChecklistProfile = z.infer<typeof checklistProfileSchema>;
export type RunSpec = ChecklistProfile['runs'][number];

export class ChecklistError extends Error {}

export const DEFAULT_REF_COLUMNS: ColumnKey[] = ['id', 'notes'];
export const DEFAULT_AC_PATTERN = 'AC-(\\d+)';
export const DEFAULT_SPEC_VERSION_PATTERN = 'Spec v(\\d+)';

/** A profile with its defaults filled in and its patterns compiled. */
export interface ResolvedProfile {
  raw: ChecklistProfile;
  name: string;
  sheetInclude: RegExp | null;
  sheetExclude: RegExp | null;
  skipHidden: boolean;
  headerMatch: string[];
  columns: Partial<Record<ColumnKey, string[]>>;
  runs: RunSpec[];
  /** Normalised word -> kind. */
  results: Map<string, ResultKind>;
  /** Normalised word -> the word as the profile spells it. */
  spelling: Map<string, string>;
  /** The first word of each kind, as the profile spells it (what `checklist_update` writes). */
  resultWord: Record<ResultKind, string | null>;
  refColumns: ColumnKey[];
  acPattern: string;
  specVersionPattern: string;
  screenFrom: 'sheet' | 'column' | null;
  dateFormat: 'dmy' | 'mdy' | 'ymd';
}

// Patterns run over cell text on the server. A quantified group that itself holds a quantifier
// ("(a+)+") is the classic catastrophic-backtracking shape; none of the patterns a checklist needs
// has one, so it is refused rather than risked.
const NESTED_QUANTIFIER = /\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)\s*[+*{]/;

function compile(source: string, what: string, flags: string): RegExp {
  if (NESTED_QUANTIFIER.test(source)) throw new ChecklistError(`${what}: nested quantifiers are not allowed`);
  try {
    return new RegExp(source, flags);
  } catch {
    throw new ChecklistError(`${what}: not a valid regular expression`);
  }
}

export const normWord = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

/** Parses and checks a profile (an object, or JSON text). Throws ChecklistError with the reason. */
export function resolveProfile(input: unknown): ResolvedProfile {
  let value = input;
  if (typeof input === 'string') {
    try {
      value = JSON.parse(input);
    } catch {
      throw new ChecklistError('profile: not valid JSON');
    }
  }
  const parsed = checklistProfileSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ChecklistError(`profile: ${issue?.path.join('.') || '(root)'}: ${issue?.message ?? 'invalid'}`);
  }
  const p = parsed.data;
  const results = new Map<string, ResultKind>();
  const spelling = new Map<string, string>();
  const resultWord = { pass: null, fail: null, pending: null, na: null } as Record<ResultKind, string | null>;
  for (const kind of RESULT_KINDS) {
    for (const word of p.results[kind] ?? []) {
      const key = normWord(word);
      if (results.has(key) && results.get(key) !== kind) throw new ChecklistError(`profile: results: "${word}" is listed under two kinds`);
      results.set(key, kind);
      if (!spelling.has(key)) spelling.set(key, word);
      resultWord[kind] ??= word;
    }
  }
  const columns: Partial<Record<ColumnKey, string[]>> = {};
  for (const key of COLUMN_KEYS) {
    const v = p.columns[key];
    if (v !== undefined) columns[key] = Array.isArray(v) ? v : [v];
  }
  const acPattern = p.refs?.ac ?? DEFAULT_AC_PATTERN;
  const specVersionPattern = p.refs?.specVersion ?? DEFAULT_SPEC_VERSION_PATTERN;
  compile(acPattern, 'refs.ac', 'gi');
  compile(specVersionPattern, 'refs.specVersion', 'i');
  return {
    raw: p,
    name: p.name,
    sheetInclude: p.sheets?.include ? compile(p.sheets.include, 'sheets.include', 'i') : null,
    sheetExclude: p.sheets?.exclude ? compile(p.sheets.exclude, 'sheets.exclude', 'i') : null,
    skipHidden: p.sheets?.skipHidden ?? true,
    headerMatch: p.header.match,
    columns,
    runs: p.runs,
    results,
    spelling,
    resultWord,
    refColumns: p.refs?.columns ?? DEFAULT_REF_COLUMNS,
    acPattern,
    specVersionPattern,
    screenFrom: p.screen?.from ?? null,
    dateFormat: p.dateFormat ?? 'dmy',
  };
}

/** Does the profile read this sheet at all (name filters and hidden state)? */
export function profileReadsSheet(profile: ResolvedProfile, sheet: { name: string; hidden: boolean }): boolean {
  if (profile.skipHidden && sheet.hidden) return false;
  if (profile.sheetInclude && !profile.sheetInclude.test(sheet.name)) return false;
  if (profile.sheetExclude && profile.sheetExclude.test(sheet.name)) return false;
  return true;
}

// ---- header text matching (C1) ----

/** NFKC, lower case, whitespace collapsed, a trailing `(*)` or `*` (the "required" mark) dropped. */
export function normHeader(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s*\(\*\)$/, '')
    .replace(/\s*\*+$/, '')
    .trim();
}

const headerForms = (cell: string) => [normHeader(cell), ...cell.split(/\r?\n/).map(normHeader)].filter(Boolean);

/** A header cell matches a profile text when the whole cell, or one of its lines, starts with it. */
export function headerMatches(cell: string, wanted: string): boolean {
  const w = normHeader(wanted);
  return w !== '' && headerForms(cell).some((f) => f.startsWith(w));
}

/** The whole cell, or one of its lines, equals the profile text. */
export function headerEquals(cell: string, wanted: string): boolean {
  const w = normHeader(wanted);
  return w !== '' && headerForms(cell).some((f) => f === w);
}
