// Reads the test spec workbook (テスト仕様書, compose-test-workbook.ts) after QA filled in the
// results, and stores each criterion's latest result. Rows are matched by the hidden criterion-id
// column, columns by the hidden key row, so QA may add columns, sort rows or rename headers. A
// workbook without the key row is refused rather than guessed at.
import 'server-only';
import * as XLSX from 'xlsx';
import { acCode } from '@canonspec/shared';
import { prisma } from '@/lib/prisma';
import { TEST_RESULTS, type TestResult } from '@/lib/export/excel/compose-test-workbook';
import { workbookLabels } from '@/lib/export/excel/labels';

export class TestImportError extends Error {}

const KEY_SCAN_ROWS = 30;
const MAX_BYTES = 10 * 1024 * 1024;

/** Every wording of a result the workbook was ever exported in (ja / vi / en), plus the codes. */
function resultWords(): Map<string, TestResult> {
  const map = new Map<string, TestResult>();
  for (const lang of ['ja', 'vi', 'en']) {
    workbookLabels(lang).results.forEach((word, i) => map.set(word.trim().toLowerCase(), TEST_RESULTS[i]!));
  }
  for (const code of TEST_RESULTS) map.set(code, code);
  return map;
}

export interface ParsedResult {
  acId: string;
  result: TestResult;
  testedAt: Date | null;
  tester: string | null;
  bugId: string | null;
  note: string | null;
}

const text = (v: unknown) => (v == null || v instanceof Date ? '' : String(v)).trim();

function toDate(value: unknown): Date | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return new Date(value.getFullYear(), value.getMonth(), value.getDate(), 12);
  const m = /^\s*(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})/.exec(text(value));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12) : null;
}

/** `invalid` = rows whose result cell holds a word that is not one of the results. */
export function parseTestWorkbook(buffer: Buffer): { results: ParsedResult[]; invalid: string[] } {
  if (buffer.length > MAX_BYTES) throw new TestImportError('The file is larger than 10 MB.');
  let book: XLSX.WorkBook;
  try {
    book = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  } catch {
    throw new TestImportError('This is not an Excel file that can be read.');
  }
  const words = resultWords();
  const results: ParsedResult[] = [];
  const invalid: string[] = [];
  let found = false;
  for (const name of book.SheetNames) {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[name]!, { header: 1, defval: null, raw: true });
    const keyIndex = rows.slice(0, KEY_SCAN_ROWS).findIndex((r) => Array.isArray(r) && r.includes('tc:id'));
    if (keyIndex === -1) continue;
    found = true;
    const keys = rows[keyIndex] as unknown[];
    const col = (k: string) => keys.indexOf(k);
    const c = { id: col('tc:id'), no: col('tc:no'), result: col('tc:result'), on: col('tc:testedOn'), tester: col('tc:tester'), bug: col('tc:bug'), note: col('tc:note') };
    for (const row of rows.slice(keyIndex + 1)) {
      if (!Array.isArray(row)) continue;
      const acId = text(row[c.id]);
      const word = text(row[c.result]);
      if (!acId || !word) continue;
      const result = words.get(word.toLowerCase());
      if (!result) {
        invalid.push(`${name} ${text(row[c.no]).split('\n')[0]}: "${word}"`);
        continue;
      }
      const cell = (i: number) => (i === -1 ? null : text(row[i]) || null);
      results.push({ acId, result, testedAt: c.on === -1 ? null : toDate(row[c.on]), tester: cell(c.tester), bugId: cell(c.bug), note: cell(c.note) });
    }
  }
  if (!found) throw new TestImportError('No test sheet found in this file: export the test specification from Canonspec and fill in the results there.');
  return { results, invalid };
}

export interface RecordAcResultsSummary {
  /** "EXP_001 AC-3" codes whose result was recorded or changed. */
  updated: string[];
  unchanged: number;
  /** Results whose criterion no longer exists in this project. */
  unknown: number;
  /** "EXP_001 AC-3" codes whose result was tested on an earlier day than the result already
   * recorded (an older copy of the file): kept as they were, not overwritten. */
  older: string[];
  /** Counts of the results now recorded for the criteria given. */
  totals: Record<TestResult, number>;
}

export interface ImportTestResultsSummary extends RecordAcResultsSummary {
  invalid: string[];
}

/** Stores each criterion's latest result: an older test day never overwrites a newer one, and the
 * write leaves the criterion's `updatedAt` alone. Shared by the test-spec import and the checklist
 * import. Callers authorize (editor) first. */
export async function recordAcResults(projectId: string, results: ParsedResult[]): Promise<RecordAcResultsSummary> {
  const acs = await prisma.acceptanceCriterion.findMany({
    where: { id: { in: results.map((r) => r.acId) }, screen: { projectId } },
    select: { id: true, number: true, lastResult: true, lastTestedAt: true, lastTester: true, lastBugId: true, lastNote: true, screen: { select: { screenId: true } } },
  });
  const byId = new Map(acs.map((a) => [a.id, a]));
  const summary: RecordAcResultsSummary = { updated: [], unchanged: 0, unknown: 0, older: [], totals: { ok: 0, ng: 0, hold: 0, na: 0 } };
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  for (const r of results) {
    const ac = byId.get(r.acId);
    if (!ac) {
      summary.unknown++;
      continue;
    }
    if (r.testedAt && ac.lastTestedAt && day(r.testedAt) < day(ac.lastTestedAt)) {
      summary.older.push(`${ac.screen.screenId} ${acCode(ac.number)}`);
      if ((TEST_RESULTS as readonly string[]).includes(ac.lastResult ?? '')) summary.totals[ac.lastResult as TestResult]++;
      continue;
    }
    summary.totals[r.result]++;
    const same =
      ac.lastResult === r.result &&
      (ac.lastTestedAt?.toDateString() ?? null) === (r.testedAt?.toDateString() ?? null) &&
      ac.lastTester === r.tester &&
      ac.lastBugId === r.bugId &&
      ac.lastNote === r.note;
    if (same) {
      summary.unchanged++;
      continue;
    }
    // Raw, so `updatedAt` stays the criterion's own last edit: it is what an agent passes back as
    // expectedUpdatedAt, and what "the spec changed after this criterion" compares against. A test
    // run is not an edit of the criterion.
    await prisma.$executeRaw`UPDATE "AcceptanceCriterion" SET "lastResult" = ${r.result}, "lastTestedAt" = ${r.testedAt}, "lastTester" = ${r.tester}, "lastBugId" = ${r.bugId}, "lastNote" = ${r.note} WHERE "id" = ${ac.id}`;
    summary.updated.push(`${ac.screen.screenId} ${acCode(ac.number)}`);
  }
  return summary;
}

/** Stores the latest result of every criterion in the file. Callers authorize (editor) first. */
export async function importTestResultsCore(projectId: string, buffer: Buffer): Promise<ImportTestResultsSummary> {
  const { results, invalid } = parseTestWorkbook(buffer);
  const recorded = await recordAcResults(projectId, results);
  return { updated: recorded.updated, unchanged: recorded.unchanged, unknown: recorded.unknown, invalid, older: recorded.older, totals: recorded.totals };
}
