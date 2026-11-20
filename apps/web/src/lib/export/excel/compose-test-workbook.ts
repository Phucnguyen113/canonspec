// テスト仕様書 workbook: the acceptance criteria as the QA team works them -- one sheet per screen
// with empty result / date / tester / bug columns, and a summary whose counts are live formulas,
// so the book stays correct while QA fills it in. Pure, like compose-spec-workbook.ts.
import ExcelJS from 'exceljs';
import type { WorkbookLabels } from './labels';
import { BORDER, HEADER_FILL, LANDSCAPE_FIT, TITLE_FONT, sheetNamer, styleHeaderCell } from './sheet-style';
import { formatDate, formatDateTime } from './compose-spec-workbook';

export const TEST_RESULTS = ['ok', 'ng', 'hold', 'na'] as const;
export type TestResult = (typeof TEST_RESULTS)[number];

export interface TestCase {
  /** The criterion's id: written in a hidden column so results import back to the right row. */
  id: string;
  /** "AC-3" */
  code: string;
  area?: string;
  /** "#3 金額", "BR-1 接待交際費の参加者" */
  targets: string[];
  given: string;
  when: string;
  then: string;
  verify: 'auto' | 'manual';
  suggested: boolean;
  /** The spec of a target changed after the criterion was last edited: it may need updating. */
  specChanged?: boolean;
  /** The latest result imported back, prefilled so QA carries on where they left off. */
  last?: { result: TestResult; testedAt: Date | null; tester: string | null; bugId: string | null; note: string | null } | null;
  /** The criterion or the spec it checks changed after `last` was tested: the case is run again, so
   * the result cells start empty (the summary counts it as not run) and the old result moves into
   * the note. */
  retest?: boolean;
}

export interface TestScreen {
  code: string;
  name: string;
  fixture: string | null;
  cases: TestCase[];
}

export interface TestWorkbookData {
  projectName: string;
  exportedAt: Date;
  screens: TestScreen[];
}

export const SUMMARY_SHEET = 'Summary';
const HEADER_ROW = 6;
export const TEST_KEY_ROW = 5;
/** Column keys of the hidden row above the header (lib/ac/import-test-results.ts finds columns by them). */
export const TEST_KEYS = ['tc:no', 'tc:area', 'tc:targets', 'tc:given', 'tc:when', 'tc:then', 'tc:verify', 'tc:result', 'tc:testedOn', 'tc:tester', 'tc:bug', 'tc:note', 'tc:id'] as const;
// Column letters of the case table; RESULT is what the summary counts.
const COLS = ['No', 'Area', 'Targets', 'Given', 'When', 'Then', 'Verify', 'Result', 'TestedOn', 'Tester', 'Bug', 'Note'] as const;
const RESULT_COL = 'H';

export function composeTestWorkbook(data: TestWorkbookData, labels: WorkbookLabels): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Canonspec';
  wb.created = data.exportedAt;
  const namer = sheetNamer([SUMMARY_SHEET]);
  const sheets = data.screens.map((s) => namer(s.code));
  const summary = wb.addWorksheet(SUMMARY_SHEET, { views: [{ state: 'frozen', ySplit: 5 }] });
  data.screens.forEach((screen, i) => addCaseSheet(wb, sheets[i]!, screen, labels));
  fillSummary(summary, data, labels, sheets);
  return wb;
}

function fillSummary(ws: ExcelJS.Worksheet, data: TestWorkbookData, labels: WorkbookLabels, sheets: string[]) {
  ws.getCell('A1').value = `${labels.testBookTitle} — ${labels.summary}`;
  ws.getCell('A1').font = TITLE_FONT;
  ws.getCell('A2').value = `${labels.project}: ${data.projectName}`;
  ws.getCell('A3').value = `${labels.exportedAt}: ${formatDateTime(data.exportedAt)}`;
  const header = [labels.colNo, labels.colScreenId, labels.colScreenName, labels.colCases, labels.colOk, labels.colNg, labels.colNotRun, labels.colProgress];
  header.forEach((h, i) => styleHeaderCell(ws.getRow(5).getCell(i + 1), h));
  const [ok, ng] = labels.results;
  data.screens.forEach((screen, i) => {
    const r = ws.getRow(6 + i);
    const ref = `'${sheets[i]!.replace(/'/g, "''")}'`;
    const first = HEADER_ROW + 1;
    const last = HEADER_ROW + Math.max(screen.cases.length, 1);
    const range = `${ref}!$${RESULT_COL}$${first}:$${RESULT_COL}$${last}`;
    r.getCell(1).value = i + 1;
    r.getCell(2).value = { text: screen.code, hyperlink: `#${ref}!A1` };
    r.getCell(2).font = { color: { argb: 'FF1E5AA8' }, underline: true };
    r.getCell(3).value = screen.name;
    r.getCell(4).value = screen.cases.length;
    r.getCell(5).value = { formula: `COUNTIF(${range},"${ok}")` };
    r.getCell(6).value = { formula: `COUNTIF(${range},"${ng}")` };
    r.getCell(7).value = { formula: `D${6 + i}-COUNTA(${range})` };
    r.getCell(8).value = { formula: `IF(D${6 + i}=0,0,COUNTA(${range})/D${6 + i})` };
    r.getCell(8).numFmt = '0%';
    for (let c = 1; c <= header.length; c++) r.getCell(c).border = BORDER;
  });
  const n = data.screens.length;
  const t = ws.getRow(6 + n);
  t.getCell(3).value = labels.total;
  if (n > 0) {
    for (const col of ['D', 'E', 'F', 'G']) t.getCell(col).value = { formula: `SUM(${col}6:${col}${5 + n})` };
    t.getCell('H').value = { formula: `IF(D${6 + n}=0,0,(D${6 + n}-G${6 + n})/D${6 + n})` };
    t.getCell('H').numFmt = '0%';
  }
  for (let c = 1; c <= header.length; c++) {
    t.getCell(c).font = { bold: true };
    t.getCell(c).fill = HEADER_FILL;
    t.getCell(c).border = BORDER;
  }
  [6, 18, 36, 10, 8, 8, 10, 10].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  ws.pageSetup = LANDSCAPE_FIT;
}

function addCaseSheet(wb: ExcelJS.Workbook, name: string, screen: TestScreen, labels: WorkbookLabels) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: HEADER_ROW }] });
  ws.getCell('A1').value = `${labels.testBookTitle} — ${screen.code} ${screen.name}`;
  ws.getCell('A1').font = TITLE_FONT;
  ws.getCell('A2').value = labels.fixture;
  ws.getCell('A2').font = { bold: true };
  ws.getCell('A3').value = screen.fixture?.trim() || labels.noFixture;
  ws.mergeCells('A3:L4');
  ws.getCell('A3').alignment = { vertical: 'top', wrapText: true };
  if (screen.fixture) {
    const lines = screen.fixture.split('\n').length;
    ws.getRow(3).height = Math.min(15 * Math.max(lines, 1), 300) / 2;
    ws.getRow(4).height = ws.getRow(3).height;
  }

  const header = [
    labels.colCaseNo,
    labels.colArea,
    labels.colTargets,
    labels.colGiven,
    labels.colWhen,
    labels.colThen,
    labels.colVerify,
    labels.colResult,
    labels.colTestedOn,
    labels.colTester,
    labels.colBug,
    labels.colNote,
  ];
  header.forEach((h, i) => styleHeaderCell(ws.getRow(HEADER_ROW).getCell(i + 1), h));
  TEST_KEYS.forEach((key, i) => (ws.getRow(TEST_KEY_ROW).getCell(i + 1).value = key));
  ws.getRow(TEST_KEY_ROW).hidden = true;
  ws.getColumn(TEST_KEYS.length).hidden = true;
  if (screen.cases.length === 0) ws.getCell(HEADER_ROW + 1, 1).value = labels.noCases;
  screen.cases.forEach((tc, i) => {
    const r = ws.getRow(HEADER_ROW + 1 + i);
    const retest = Boolean(tc.retest && tc.last);
    r.getCell(1).value = [tc.code, tc.suggested ? labels.suggested : null, tc.specChanged ? labels.specChanged : null, retest ? labels.retest : null]
      .filter(Boolean)
      .join('\n');
    r.getCell(2).value = tc.area ?? '';
    r.getCell(3).value = tc.targets.join('\n');
    r.getCell(4).value = tc.given;
    r.getCell(5).value = tc.when;
    r.getCell(6).value = tc.then;
    r.getCell(7).value = tc.verify === 'auto' ? labels.verifyAuto : labels.verifyManual;
    r.getCell(8).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: [`"${labels.results.join(',')}"`],
      showErrorMessage: true,
    };
    r.getCell(9).numFmt = 'yyyy/mm/dd';
    if (tc.last && retest) {
      const was = [
        labels.results[TEST_RESULTS.indexOf(tc.last.result)],
        tc.last.testedAt ? formatDate(tc.last.testedAt) : null,
        tc.last.tester,
        tc.last.bugId,
        tc.last.note,
      ].filter(Boolean);
      r.getCell(12).value = `${labels.previous}: ${was.join(' / ')}`;
    } else if (tc.last) {
      r.getCell(8).value = labels.results[TEST_RESULTS.indexOf(tc.last.result)] ?? '';
      if (tc.last.testedAt) r.getCell(9).value = tc.last.testedAt;
      r.getCell(10).value = tc.last.tester ?? '';
      r.getCell(11).value = tc.last.bugId ?? '';
      r.getCell(12).value = tc.last.note ?? '';
    }
    r.getCell(TEST_KEYS.length).value = tc.id;
    for (let c = 1; c <= COLS.length; c++) {
      r.getCell(c).border = BORDER;
      r.getCell(c).alignment = { vertical: 'top', wrapText: true };
    }
    if (tc.specChanged || retest) r.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFE0B2' } };
  });
  // Conditional colours on the result column: NG red, OK green.
  if (screen.cases.length > 0) {
    const ref = `${RESULT_COL}${HEADER_ROW + 1}:${RESULT_COL}${HEADER_ROW + screen.cases.length}`;
    ws.addConditionalFormatting({
      ref,
      rules: [
        { type: 'cellIs', operator: 'equal', formulae: [`"${labels.results[1]}"`], priority: 1, style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFF8D7DA' } } } },
        { type: 'cellIs', operator: 'equal', formulae: [`"${labels.results[0]}"`], priority: 2, style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFD4EDDA' } } } },
      ],
    });
  }
  [12, 14, 22, 36, 30, 40, 9, 9, 11, 11, 10, 20].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  ws.pageSetup = LANDSCAPE_FIT;
}
