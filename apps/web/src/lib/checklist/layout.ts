// Where the table is on a sheet and what each row says (contract C1): the header row (first row in
// the top 20 holding every `header.match` text, extended down over a header merged across two
// rows), columns found by header text, run columns, group rows and data rows. Pure.
import { cellAt, colLetter, textAt, type GridCell, type SheetGrid } from './grid';
import {
  COLUMN_KEYS,
  headerEquals,
  headerMatches,
  normHeader,
  normWord,
  type ColumnKey,
  type ResolvedProfile,
  type ResultKind,
} from './profile';

export const HEADER_SCAN_ROWS = 20;

export interface HeaderBand {
  /** First and last row of the header (the same row unless a header cell is merged downwards). */
  top: number;
  bottom: number;
  /** Header text per column (1-based), the band's rows joined by line breaks. */
  headers: string[];
  firstCol: number;
  lastCol: number;
}

/** Text of a cell for the header: a vertically merged header cell repeats its master's text. */
const headerCellText = (cell: GridCell | undefined) => cell?.text ?? '';

function bandAt(grid: SheetGrid, top: number): HeaderBand {
  let bottom = top;
  // A header cell merged downwards (ID over rows 9-10 while row 10 holds Result / Tester / ...)
  // puts the real column titles one row lower.
  while (bottom < Math.min(grid.rowCount, top + 3)) {
    const next = grid.rows[bottom + 1] ?? [];
    const continues = next.some((cell, c) => cell?.slave && cell.slave.col === c && cell.slave.row >= top && cell.slave.row <= bottom);
    if (!continues) break;
    bottom += 1;
  }
  const headers: string[] = [];
  let firstCol = 0;
  let lastCol = 0;
  for (let c = 1; c <= grid.colCount; c++) {
    const parts: string[] = [];
    for (let r = top; r <= bottom; r++) {
      const cell = cellAt(grid, r, c);
      if (!cell) continue;
      let t = '';
      if (!cell.slave) t = cell.text;
      else if (cell.slave.row < top) t = '';
      else if (cell.slave.col !== c) t = textAt(grid, cell.slave.row, cell.slave.col); // a group title over several columns
      if (t.trim() && !parts.includes(t.trim())) parts.push(t.trim());
    }
    headers[c] = parts.join('\n');
    if (headers[c]) {
      if (!firstCol) firstCol = c;
      lastCol = c;
    }
  }
  return { top, bottom, headers, firstCol, lastCol };
}

/** The header per the profile: the first row in the top 20 holding every `header.match` text. */
export function findHeaderBand(grid: SheetGrid, match: string[]): HeaderBand | null {
  for (let r = 1; r <= Math.min(grid.rowCount, HEADER_SCAN_ROWS); r++) {
    const texts = (grid.rows[r] ?? []).map(headerCellText).filter(Boolean);
    if (match.every((m) => texts.some((t) => headerMatches(t, m)))) return bandAt(grid, r);
  }
  return null;
}

const HEADER_WORDS = [
  'id', 'no', 'no.', '#', 'tc id', 'test case', 'result', 'expected', 'expect', 'tester', 'date', 'execute', 'note', 'remark', 'priority',
  'pre-condition', 'precondition', 'step', 'check', 'item', 'screen', 'function', 'role', 'category', 'description', 'title', 'status', 'bug',
  '期待', '結果', '確認', '項目', '備考', '手順', '前提', 'テスト', '画面', '機能', '優先', '担当', '実施', '日付', '判定',
];

function headerScore(cells: (GridCell | undefined)[]): { words: number; cells: number } {
  let words = 0;
  let count = 0;
  for (const cell of cells) {
    if (!cell || cell.slave || !cell.text.trim() || cell.date || cell.formula) continue;
    if (/^[\d\s.,%:/-]+$/.test(cell.text)) continue;
    if (cell.text.length > 80) continue;
    count += 1;
    const lines = cell.text.split(/\r?\n/).map(normHeader);
    if (lines.some((l) => HEADER_WORDS.some((w) => l.startsWith(w)))) words += 1;
  }
  return { words, cells: count };
}

/** Without a profile: the row in the top 20 that looks most like column titles. */
export function guessHeaderBand(grid: SheetGrid): HeaderBand | null {
  let best: { r: number; words: number; cells: number } | null = null;
  for (let r = 1; r <= Math.min(grid.rowCount, HEADER_SCAN_ROWS); r++) {
    const s = headerScore(grid.rows[r] ?? []);
    if (s.cells < 3 || s.words < 2) continue;
    if (!best || s.words > best.words || (s.words === best.words && s.cells > best.cells)) best = { r, ...s };
  }
  return best ? bandAt(grid, best.r) : null;
}

// ---- columns ----

export interface RunColumns {
  env: string | null;
  result: number;
  tester: number | null;
  date: number | null;
  note: number | null;
  bug: number | null;
}

export interface ColumnMap {
  columns: Partial<Record<ColumnKey, number[]>>;
  runs: RunColumns[];
  /** Profile texts with no header cell: "expected: Expected", "run 2 result: Result". */
  missing: string[];
}

/** The first header cell equal to the text, else the first that starts with it. */
function findColumn(band: HeaderBand, text: string, from = band.firstCol): number | null {
  let prefix: number | null = null;
  for (let c = from; c <= band.lastCol; c++) {
    const h = band.headers[c];
    if (!h) continue;
    if (headerEquals(h, text)) return c;
    if (prefix === null && headerMatches(h, text)) prefix = c;
  }
  return prefix;
}

function firstAtOrAfter(band: HeaderBand, text: string | undefined, from: number): number | null {
  if (!text) return null;
  for (let c = from; c <= band.lastCol; c++) if (band.headers[c] && headerMatches(band.headers[c]!, text)) return c;
  return null;
}

export function mapColumns(band: HeaderBand, profile: ResolvedProfile): ColumnMap {
  const columns: Partial<Record<ColumnKey, number[]>> = {};
  const missing: string[] = [];
  for (const key of COLUMN_KEYS) {
    const texts = profile.columns[key];
    if (!texts) continue;
    const found: number[] = [];
    for (const t of texts) {
      const c = findColumn(band, t);
      if (c === null) missing.push(`${key}: ${t}`);
      else found.push(c);
    }
    if (found.length) columns[key] = found;
  }
  const runs: RunColumns[] = [];
  const seen = new Map<string, number>();
  profile.runs.forEach((run, i) => {
    const key = normHeader(run.result);
    const k = seen.get(key) ?? 0;
    seen.set(key, k + 1);
    // The result column of run i is the k-th header cell matching its text (k counts only the runs
    // with the same text): two result groups both titled "Result" are run 1 and run 2.
    const matching: number[] = [];
    for (let c = band.firstCol; c <= band.lastCol; c++) if (band.headers[c] && headerMatches(band.headers[c]!, run.result)) matching.push(c);
    const col = matching[k];
    if (col === undefined) {
      missing.push(`run ${i + 1} result: ${run.result}`);
      return;
    }
    const part = (text: string | undefined, label: string) => {
      const c = firstAtOrAfter(band, text, col);
      if (text && c === null) missing.push(`run ${i + 1} ${label}: ${text}`);
      return c;
    };
    runs.push({ env: run.env ?? null, result: col, tester: part(run.tester, 'tester'), date: part(run.date, 'date'), note: part(run.note, 'note'), bug: part(run.bug, 'bug') });
  });
  return { columns, runs, missing };
}

// ---- rows ----

export type RunResult = ResultKind | 'blank' | 'unknown';

export interface ParsedRun {
  env: string | null;
  /** The word as written (trimmed). */
  word: string;
  kind: RunResult;
  tester: string | null;
  date: Date | null;
  note: string | null;
  bug: string | null;
}

export interface ParsedRow {
  sheet: string;
  row: number;
  id: string;
  /** id, or "Sheet!row" when the row has none. */
  label: string;
  fields: Partial<Record<ColumnKey, string>>;
  runs: ParsedRun[];
  /** AC numbers the row points at (refs.ac over the ref columns). */
  ac: number[];
  /** First refs.specVersion match in the ref columns. */
  specVersion: number | null;
}

export interface ParsedGroup {
  sheet: string;
  row: number;
  text: string;
}

const ownContent = (cell: GridCell | undefined) => !!cell && !cell.slave && !cell.formula && cell.text.trim() !== '';

/** "group" when the row's only typed cell is the table's first column (or one cell merged across the
 * table); "data" for any other row with typed content; null for an empty or formula-only row. */
export function rowKind(grid: SheetGrid, r: number, band: HeaderBand): 'group' | 'data' | null {
  const cells: number[] = [];
  for (let c = band.firstCol; c <= band.lastCol; c++) if (ownContent(cellAt(grid, r, c))) cells.push(c);
  if (cells.length === 0) return null;
  if (cells.length === 1) {
    const only = cellAt(grid, r, cells[0]!)!;
    if (cells[0] === band.firstCol || (only.span ?? 1) >= 3) return 'group';
  }
  return 'data';
}

// Dates written as text: "05/11/2026", "2026-11-05", "2026年11月5日", two rounds on two lines.
const DATE_TOKEN = /(\d{1,4})\s*[/.\-年]\s*(\d{1,2})\s*[/.\-月]\s*(\d{1,4})/g;

export function parseTextDates(text: string, format: 'dmy' | 'mdy' | 'ymd'): Date[] {
  const out: Date[] = [];
  for (const m of text.matchAll(DATE_TOKEN)) {
    const [a, b, c] = [m[1]!, m[2]!, m[3]!];
    let y: number, mo: number, d: number;
    if (a.length === 4 || format === 'ymd') [y, mo, d] = [Number(a), Number(b), Number(c)];
    else if (format === 'mdy') [y, mo, d] = [Number(c), Number(a), Number(b)];
    else [y, mo, d] = [Number(c), Number(b), Number(a)];
    if (y < 100) y += 2000;
    if (y < 1990 || y > 2200 || mo < 1 || mo > 12 || d < 1 || d > 31) continue;
    const date = new Date(Date.UTC(y, mo - 1, d));
    if (date.getUTCMonth() !== mo - 1) continue;
    out.push(date);
  }
  return out;
}

/** A run's date: a real date cell, else the latest date written in the text. */
export function cellDate(cell: GridCell | undefined, format: 'dmy' | 'mdy' | 'ymd'): Date | null {
  if (!cell) return null;
  if (cell.date) return cell.date;
  const dates = parseTextDates(cell.text, format);
  return dates.length ? dates.reduce((a, b) => (b > a ? b : a)) : null;
}

export function resultKind(word: string, profile: ResolvedProfile): RunResult {
  if (!word) return 'blank';
  return profile.results.get(normWord(word)) ?? 'unknown';
}

export function acNumbers(text: string, profile: ResolvedProfile): number[] {
  const re = new RegExp(profile.acPattern, 'gi');
  const out = new Set<number>();
  for (const m of text.slice(0, 20_000).matchAll(re)) {
    const n = Number(m[1] ?? m[0].replace(/\D+/g, ''));
    if (Number.isInteger(n) && n > 0) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

export function specVersionOf(text: string, profile: ResolvedProfile): number | null {
  const m = new RegExp(profile.specVersionPattern, 'i').exec(text.slice(0, 20_000));
  if (!m) return null;
  const n = Number(m[1] ?? m[0].replace(/\D+/g, ''));
  return Number.isInteger(n) ? n : null;
}

const fieldText = (grid: SheetGrid, r: number, cols: number[] | undefined) =>
  (cols ?? []).map((c) => textAt(grid, r, c).trim()).filter(Boolean).join(' / ');

export interface ParsedTable {
  rows: ParsedRow[];
  groups: ParsedGroup[];
}

export function readTable(grid: SheetGrid, band: HeaderBand, map: ColumnMap, profile: ResolvedProfile, activeRuns?: boolean[]): ParsedTable {
  const rows: ParsedRow[] = [];
  const groups: ParsedGroup[] = [];
  for (let r = band.bottom + 1; r <= grid.rowCount; r++) {
    const kind = rowKind(grid, r, band);
    if (!kind) continue;
    if (kind === 'group') {
      const c = (grid.rows[r] ?? []).findIndex((cell, i) => i >= band.firstCol && ownContent(cell));
      groups.push({ sheet: grid.name, row: r, text: textAt(grid, r, c).trim() });
      continue;
    }
    const fields: Partial<Record<ColumnKey, string>> = {};
    for (const key of COLUMN_KEYS) {
      const t = fieldText(grid, r, map.columns[key]);
      if (t) fields[key] = t;
    }
    const runs: ParsedRun[] = map.runs.flatMap((run, i) => {
      if (activeRuns && !activeRuns[i]) return [];
      const word = textAt(grid, r, run.result).trim();
      const opt = (c: number | null) => (c === null ? null : textAt(grid, r, c).trim() || null);
      return [{
        env: run.env,
        word,
        kind: resultKind(word, profile),
        tester: opt(run.tester),
        date: run.date === null ? null : cellDate(cellAt(grid, r, run.date), profile.dateFormat),
        note: opt(run.note),
        bug: opt(run.bug),
      }];
    });
    const refText = profile.refColumns.map((k) => fieldText(grid, r, map.columns[k])).join('\n');
    const id = fields.id ?? '';
    rows.push({ sheet: grid.name, row: r, id, label: id || `${grid.name}!${r}`, fields, runs, ac: acNumbers(refText, profile), specVersion: specVersionOf(refText, profile) });
  }
  return { rows, groups };
}

/** Runs whose result column is empty on every data row of the sheet: that environment was not part
 * of this round, so its blanks do not hold a criterion "in progress". */
export function activeRunsOf(grid: SheetGrid, band: HeaderBand, map: ColumnMap): boolean[] {
  return map.runs.map((run) => {
    for (let r = band.bottom + 1; r <= grid.rowCount; r++) if (rowKind(grid, r, band) === 'data' && textAt(grid, r, run.result).trim()) return true;
    return false;
  });
}

export const columnLabel = (c: number) => colLetter(c);
