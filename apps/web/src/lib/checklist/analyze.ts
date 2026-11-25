// Inspect and import, without the database (contract C3): what a checklist file holds, what a
// profile reads from it, and -- given the project's screens and their acceptance criteria -- the
// per-criterion result every row and run adds up to. The Prisma side (lib/checklist/server.ts)
// loads the project and records the results.
import { acCode } from '@canonspec/shared';
import type { TestResult } from '@/lib/export/excel/compose-test-workbook';
import { colLetter, textAt, type SheetGrid } from './grid';
import {
  activeRunsOf,
  findHeaderBand,
  guessHeaderBand,
  mapColumns,
  readTable,
  rowKind,
  type ColumnMap,
  type HeaderBand,
  type ParsedRow,
  type ParsedTable,
  type RunResult,
} from './layout';
import { DEFAULT_AC_PATTERN, normHeader, normWord, profileReadsSheet, type ResolvedProfile } from './profile';

// ---- screens ----

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Finds a project screen code in a text, case-insensitive, as a whole token (not inside a longer
 * word or number); the longest code wins when several match. */
export function screenFinder(codes: string[]): (text: string | undefined) => string | null {
  const sorted = [...new Set(codes)].sort((a, b) => b.length - a.length);
  const res = sorted.map((code) => [code, new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(code)}(?![\\p{L}\\p{N}])`, 'iu')] as const);
  return (text) => {
    if (!text) return null;
    for (const [code, re] of res) if (re.test(text)) return code;
    return null;
  };
}

// ---- reading sheets with a profile ----

export interface ProfiledSheet {
  grid: SheetGrid;
  band: HeaderBand | null;
  map: ColumnMap | null;
  table: ParsedTable | null;
}

/** The sheets the profile reads (name filters, hidden state), each with its table if the header is found. */
export function applyProfile(grids: SheetGrid[], profile: ResolvedProfile): ProfiledSheet[] {
  return grids
    .filter((g) => profileReadsSheet(profile, g))
    .map((grid) => {
      const band = findHeaderBand(grid, profile.headerMatch);
      if (!band) return { grid, band: null, map: null, table: null };
      const map = mapColumns(band, profile);
      const active = activeRunsOf(grid, band, map);
      const table = readTable(grid, band, map, profile, active.some(Boolean) ? active : undefined);
      return { grid, band, map, table };
    });
}

/** The screen of each row: the sheet name, else the row's screen column (or only one of them when
 * the profile says `screen.from`). An empty screen cell means "same as the row above", as a
 * checklist written block by block leaves it. */
export function rowScreens(sheet: ProfiledSheet, profile: ResolvedProfile, find: (t: string | undefined) => string | null): (string | null)[] {
  const fromSheet = profile.screenFrom === 'column' ? null : find(sheet.grid.name);
  let above: string | null = null;
  return (sheet.table?.rows ?? []).map((row) => {
    if (fromSheet) return fromSheet;
    if (profile.screenFrom === 'sheet') return null;
    if (row.fields.screen) above = find(row.fields.screen);
    return above;
  });
}

// ---- inspect ----

export interface InspectColumn {
  col: string;
  header: string;
  samples: string[];
}

export interface InspectSheet {
  name: string;
  hidden: boolean;
  headerRow: number | null;
  columns: InspectColumn[];
  dataRows: number;
  groupRows: number;
  resultWords: Record<string, number>;
  acRefs: number;
}

export interface InspectProfileSheet {
  name: string;
  screenCode: string | null;
  rows: number;
  groupRows: number;
  refs: number;
  unknownResults: Record<string, number>;
  missingColumns: string[];
}

export interface InspectReport {
  sheets: InspectSheet[];
  profile?: { name: string; sheets: InspectProfileSheet[] };
}

const RESULT_HEADER = ['result', '結果', '判定', 'status', 'ステータス', 'kết quả'];
const KNOWN_RESULT_WORDS = new Set(
  ['pass', 'passed', 'ok', 'fail', 'failed', 'ng', 'pending', 'n/a', 'na', 'blocked', 'block', 'skip', 'skipped', 'not run', 'not tested',
    'untested', 'done', 'hold', 'on hold', 'cancel', 'cancelled', '保留', '対象外', '合格', '不合格', '済', '未'].map(normWord),
);

function isResultHeader(header: string): boolean {
  return header.split(/\r?\n/).map(normHeader).some((l) => RESULT_HEADER.some((w) => l.startsWith(w)));
}

function dataRowNumbers(grid: SheetGrid, band: HeaderBand): { data: number[]; groups: number } {
  const data: number[] = [];
  let groups = 0;
  for (let r = band.bottom + 1; r <= grid.rowCount; r++) {
    const k = rowKind(grid, r, band);
    if (k === 'data') data.push(r);
    else if (k === 'group') groups += 1;
  }
  return { data, groups };
}

function countAcRefs(texts: string[], pattern: string): number {
  let n = 0;
  for (const t of texts) {
    const seen = new Set<string>();
    for (const m of t.slice(0, 20_000).matchAll(new RegExp(pattern, 'gi'))) seen.add(String(Number(m[1] ?? m[0].replace(/\D+/g, ''))));
    n += seen.size;
  }
  return n;
}

function inspectSheet(grid: SheetGrid, profile: ResolvedProfile | undefined): InspectSheet {
  const band = (profile && profileReadsSheet(profile, grid) ? findHeaderBand(grid, profile.headerMatch) : null) ?? guessHeaderBand(grid);
  if (!band) return { name: grid.name, hidden: grid.hidden, headerRow: null, columns: [], dataRows: 0, groupRows: 0, resultWords: {}, acRefs: 0 };
  const { data, groups } = dataRowNumbers(grid, band);
  const columns: InspectColumn[] = [];
  const resultCols: number[] = [];
  const profileResultCols = profile && profileReadsSheet(profile, grid) ? mapColumns(band, profile).runs.map((r) => r.result) : null;
  for (let c = band.firstCol; c <= band.lastCol; c++) {
    const header = band.headers[c] ?? '';
    const values = data.map((r) => textAt(grid, r, c).trim()).filter(Boolean);
    const samples = [...new Set(values)].slice(0, 3).map((s) => (s.length > 80 ? `${s.slice(0, 79)}…` : s));
    if (header || values.length) columns.push({ col: colLetter(c), header, samples });
    const looksLikeResults = values.length >= 3 && values.filter((v) => KNOWN_RESULT_WORDS.has(normWord(v))).length >= values.length * 0.6;
    if (profileResultCols ? profileResultCols.includes(c) : (header && isResultHeader(header) && !/expect|期待/i.test(header)) || looksLikeResults) resultCols.push(c);
  }
  const resultWords: Record<string, number> = {};
  for (const c of resultCols) for (const r of data) {
    const w = textAt(grid, r, c).trim();
    if (w) resultWords[w] = (resultWords[w] ?? 0) + 1;
  }
  const pattern = profile?.acPattern ?? DEFAULT_AC_PATTERN;
  const rowTexts = data.map((r) => (grid.rows[r] ?? []).map((cell) => cell?.text ?? '').join('\n'));
  return { name: grid.name, hidden: grid.hidden, headerRow: band.bottom, columns, dataRows: data.length, groupRows: groups, resultWords, acRefs: countAcRefs(rowTexts, pattern) };
}

export function inspectGrids(grids: SheetGrid[], opts: { profile?: ResolvedProfile; sheet?: RegExp; screenCodes: string[] }): InspectReport {
  const chosen = opts.sheet ? grids.filter((g) => opts.sheet!.test(g.name)) : grids;
  const report: InspectReport = { sheets: chosen.map((g) => inspectSheet(g, opts.profile)) };
  if (opts.profile) {
    const profile = opts.profile;
    const find = screenFinder(opts.screenCodes);
    report.profile = {
      name: profile.name,
      sheets: applyProfile(chosen, profile).map((s) => {
        if (!s.table || !s.map) {
          return { name: s.grid.name, screenCode: null, rows: 0, groupRows: 0, refs: 0, unknownResults: {}, missingColumns: profile.headerMatch.map((m) => `header: ${m}`) };
        }
        const screens = [...new Set(rowScreens(s, profile, find).filter((c): c is string => !!c))];
        const unknownResults: Record<string, number> = {};
        for (const row of s.table.rows) for (const run of row.runs) if (run.kind === 'unknown') unknownResults[run.word] = (unknownResults[run.word] ?? 0) + 1;
        return {
          name: s.grid.name,
          screenCode: screens.length ? screens.join(', ') : null,
          rows: s.table.rows.length,
          groupRows: s.table.groups.length,
          refs: s.table.rows.reduce((n, r) => n + r.ac.length, 0),
          unknownResults,
          missingColumns: s.map.missing,
        };
      }),
    };
  }
  return report;
}

// ---- import ----

export interface ScreenInfo {
  code: string;
  /** Current screen version (latest ScreenVersion number), null when the screen has none. */
  version: number | null;
  acNumbers: number[];
}

export type AcAggregate = 'ok' | 'ng' | 'hold' | 'na' | null;

export interface ImportScreen {
  screenCode: string;
  sheets: string[];
  rows: number;
  results: { pass: number; fail: number; pending: number; na: number; blank: number };
  ac: { code: string; result: AcAggregate; rows: number; failing: string[] }[];
  rowsWithoutAc: string[];
  acWithoutRows: string[];
  olderSpecRows: string[];
  specVersion: number | null;
  /** AC codes rows point at that this screen does not have. */
  unknownAcRefs: string[];
}

export interface ImportReport {
  screens: ImportScreen[];
  unmatchedSheets: string[];
  /** Sheets the profile reads where its header row was not found. */
  sheetsWithoutHeader: string[];
  rowsWithoutScreen: number;
  unknownResults: Record<string, number>;
}

export interface AcRecord {
  screenCode: string;
  number: number;
  result: TestResult;
  testedAt: Date | null;
  tester: string | null;
  bugId: string | null;
  note: string;
}

const RANK: Record<RunResult, number> = { fail: 5, pending: 4, blank: 3, unknown: 3, pass: 2, na: 1 };

/** fail > pending > blank (in progress) > pass > n/a, over every run given. */
export function aggregate(kinds: RunResult[]): AcAggregate {
  if (kinds.length === 0) return null;
  const top = kinds.reduce((a, b) => (RANK[b] > RANK[a] ? b : a));
  switch (top) {
    case 'fail':
      return 'ng';
    case 'pending':
      return 'hold';
    case 'pass':
      return 'ok';
    case 'na':
      return 'na';
    default:
      return null;
  }
}

const rowAggregate = (row: ParsedRow) => aggregate(row.runs.map((r) => r.kind));

const capList = (ids: string[], max: number) => (ids.length > max ? [...ids.slice(0, max), `+${ids.length - max} more`] : ids);

function recordFor(screenCode: string, number: number, result: Exclude<AcAggregate, null>, rows: ParsedRow[]): AcRecord {
  let latest: { date: Date; tester: string | null } | null = null;
  let anyTester: string | null = null;
  const bugs: string[] = [];
  for (const row of rows) for (const run of row.runs) {
    if (run.tester) anyTester = run.tester;
    if (run.date && (!latest || run.date >= latest.date)) latest = { date: run.date, tester: run.tester };
    if (run.bug && !bugs.includes(run.bug) && (run.kind === 'fail' || result !== 'ng')) bugs.push(run.bug);
  }
  const kinds = rows.map(rowAggregate);
  const pass = kinds.filter((k) => k === 'ok').length;
  const failing = rows.filter((r) => rowAggregate(r) === 'ng').map((r) => r.label);
  const note = `${rows.length} rows: ${pass} pass, ${failing.length} fail${failing.length ? ` (${capList(failing, 5).join(', ')})` : ''}`;
  const day = latest?.date ?? null;
  return {
    screenCode,
    number,
    result,
    // Recorded like the test-spec import: a calendar day, at local noon.
    testedAt: day ? new Date(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 12) : null,
    tester: latest ? (latest.tester ?? anyTester) : anyTester,
    bugId: bugs.length ? bugs.slice(0, 3).join(', ') : null,
    note,
  };
}

export function planImport(sheets: ProfiledSheet[], screens: ScreenInfo[], profile: ResolvedProfile): { report: ImportReport; records: AcRecord[] } {
  const find = screenFinder(screens.map((s) => s.code));
  const byCode = new Map(screens.map((s) => [s.code, s]));
  const perScreen = new Map<string, { sheets: Set<string>; rows: ParsedRow[] }>();
  const report: ImportReport = { screens: [], unmatchedSheets: [], sheetsWithoutHeader: [], rowsWithoutScreen: 0, unknownResults: {} };
  for (const sheet of sheets) {
    if (!sheet.table) {
      report.sheetsWithoutHeader.push(sheet.grid.name);
      continue;
    }
    const codes = rowScreens(sheet, profile, find);
    if (sheet.table.rows.length && codes.every((c) => c === null)) report.unmatchedSheets.push(sheet.grid.name);
    sheet.table.rows.forEach((row, i) => {
      for (const run of row.runs) if (run.kind === 'unknown') report.unknownResults[run.word] = (report.unknownResults[run.word] ?? 0) + 1;
      const code = codes[i];
      if (!code) {
        report.rowsWithoutScreen += 1;
        return;
      }
      const entry = perScreen.get(code) ?? { sheets: new Set<string>(), rows: [] };
      entry.sheets.add(sheet.grid.name);
      entry.rows.push(row);
      perScreen.set(code, entry);
    });
  }
  const records: AcRecord[] = [];
  for (const [code, { sheets: names, rows }] of [...perScreen].sort((a, b) => a[0].localeCompare(b[0]))) {
    const info = byCode.get(code)!;
    const known = new Set(info.acNumbers);
    const results = { pass: 0, fail: 0, pending: 0, na: 0, blank: 0 };
    for (const row of rows) for (const run of row.runs) results[run.kind === 'unknown' ? 'blank' : run.kind] += 1;
    const byAc = new Map<number, ParsedRow[]>();
    const unknownAc = new Set<number>();
    for (const row of rows) for (const n of row.ac) {
      if (!known.has(n)) {
        unknownAc.add(n);
        continue;
      }
      byAc.set(n, [...(byAc.get(n) ?? []), row]);
    }
    const ac = [...byAc].sort((a, b) => a[0] - b[0]).map(([n, acRows]) => {
      const result = aggregate(acRows.flatMap((r) => r.runs.map((run) => run.kind)));
      if (result) records.push(recordFor(code, n, result, acRows));
      return { code: acCode(n), result, rows: acRows.length, failing: acRows.filter((r) => rowAggregate(r) === 'ng').map((r) => r.label) };
    });
    report.screens.push({
      screenCode: code,
      sheets: [...names],
      rows: rows.length,
      results,
      ac,
      rowsWithoutAc: rows.filter((r) => !r.ac.some((n) => known.has(n))).map((r) => r.label),
      acWithoutRows: info.acNumbers.filter((n) => !byAc.has(n)).sort((a, b) => a - b).map(acCode),
      olderSpecRows: info.version === null ? [] : rows.filter((r) => r.specVersion !== null && r.specVersion < info.version!).map((r) => r.label),
      specVersion: info.version,
      unknownAcRefs: [...unknownAc].sort((a, b) => a - b).map(acCode),
    });
  }
  return { report, records };
}
