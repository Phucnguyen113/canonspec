// A synthetic release checklist with the three layouts real QA workbooks mix in one file
// (2026-11-25-agent-first-design, "What a real QA checklist looks like"). All content is invented.
//
//   "Members", "Schedule"   admin sheets (a member list for dropdowns, a test schedule)
//   "LG_001 ログイン"        layout 1: header on row 6, bilingual JP/EN headers, plain-number IDs
//   "ORD_002"               layout 2: summary block with COUNTIF formulas, header on row 8,
//                           one result column, QA IDs (JF001-AC-01, VP-LOGIC-078), text dates
//   "ORD_002 (old)"         hidden draft of layout 2 (must be skipped)
//   "PRF_003"               layout 3: header on row 10, two result groups (main / sub device)
import ExcelJS from 'exceljs';

export const SCREEN_CODES = ['LG_001', 'ORD_002', 'PRF_003'] as const;

const day = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));

function setRow(ws: ExcelJS.Worksheet, r: number, values: (ExcelJS.CellValue | undefined)[]) {
  values.forEach((v, i) => {
    if (v !== undefined && v !== '') ws.getRow(r).getCell(i + 1).value = v;
  });
}

function styleHeader(ws: ExcelJS.Worksheet, r: number, cols: number) {
  for (let c = 1; c <= cols; c++) {
    const cell = ws.getRow(r).getCell(c);
    cell.font = { bold: true };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9E1F2' } };
    cell.alignment = { wrapText: true, vertical: 'middle' };
    cell.border = { top: { style: 'thin' }, bottom: { style: 'thin' }, left: { style: 'thin' }, right: { style: 'thin' } };
  }
  ws.getRow(r).height = 48;
}

function styleData(ws: ExcelJS.Worksheet, from: number, to: number, cols: number) {
  for (let r = from; r <= to; r++) {
    for (let c = 1; c <= cols; c++) {
      const cell = ws.getRow(r).getCell(c);
      cell.border = { top: { style: 'thin' }, bottom: { style: 'thin' }, left: { style: 'thin' }, right: { style: 'thin' } };
      cell.alignment = { wrapText: true, vertical: 'top' };
    }
  }
}

function group(ws: ExcelJS.Worksheet, r: number, text: string, cols: number) {
  ws.getRow(r).getCell(1).value = text;
  ws.getRow(r).getCell(1).font = { bold: true, color: { argb: 'FF1F4E79' } };
  ws.getRow(r).getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
  ws.mergeCells(r, 1, r, cols);
}

function summaryBlock(ws: ExcelJS.Worksheet, top: number, resultCol: string, firstData: number, cached: { total: number; pass: number; pending: number }) {
  const range = `${resultCol}${firstData}:${resultCol}200`;
  setRow(ws, top, [undefined, 'Total', { formula: `COUNTA(A${firstData}:A200)`, result: cached.total }]);
  setRow(ws, top + 1, [undefined, 'Passed', { formula: `COUNTIF(${range},"Pass")`, result: cached.pass }]);
  // Counts "Fail" while the rows say "Failed" -- as in a real summary block.
  setRow(ws, top + 2, [undefined, 'Failed', { formula: `COUNTIF(${range},"Fail")`, result: 0 }]);
  setRow(ws, top + 3, [undefined, 'Pending', { formula: `COUNTIF(${range},"Pending")`, result: cached.pending }]);
  setRow(ws, top + 4, [undefined, 'N/A', 7]); // hard-coded
  setRow(ws, top + 5, [undefined, 'Remain', { formula: `C${top}-C${top + 1}-C${top + 2}-C${top + 3}-C${top + 4}`, result: 0 }]);
}

function membersSheet(wb: ExcelJS.Workbook) {
  const ws = wb.addWorksheet('Members');
  ['Members', 'Hana', 'Kenji', 'Lan', 'Minh', 'AI'].forEach((n, i) => (ws.getCell(`A${i + 1}`).value = n));
}

function scheduleSheet(wb: ExcelJS.Workbook) {
  const ws = wb.addWorksheet('Schedule');
  setRow(ws, 1, ['Phase', 'Start', 'End', 'Owner']);
  setRow(ws, 2, ['Round 1', day(2026, 11, 2), day(2026, 11, 6), 'Hana']);
  setRow(ws, 3, ['Round 2', day(2026, 11, 9), day(2026, 11, 13), 'Lan']);
}

/** Layout 1: title rows, header on row 6 with bilingual headers. */
function layout1(wb: ExcelJS.Workbook) {
  const ws = wb.addWorksheet('LG_001 ログイン');
  ws.getCell('A1').value = 'テスト仕様書 / Test specification';
  ws.getCell('A2').value = 'Project: Demo shop';
  ws.getCell('A3').value = 'Version: 1.0';
  setRow(ws, 6, [
    'テストケースID\nTC ID', '画面/機能\nScreen/Function(*)', '大項目\nBig item', '中項目\nMedium item', '前提条件\nPre-condition',
    'テスト観点\nTest View Point(*)', '手順\nSteps', '期待値\nExpect Result (*)', '結果\nResult (*)', '実施日 \nExecuted Date (*)', 'テスター\nTester (*)', '備考\nNote',
  ]);
  styleHeader(ws, 6, 12);
  group(ws, 7, 'Normal checklist', 12);
  setRow(ws, 8, [1, 'ログイン / Login', 'UI', 'Form', 'Logged out', 'Layout', 'Open the login page',
    { richText: [{ text: 'Email ' }, { text: 'and', font: { bold: true } }, { text: ' password fields are shown' }] },
    'PASS', day(2026, 11, 3), 'Hana', 'Spec v2 · AC-1']);
  setRow(ws, 9, [2, undefined, 'Validation', 'Email', 'Logged out', 'Input check', 'Submit an empty form', 'An error is shown', 'Failed', day(2026, 11, 4), 'Hana', 'AC-2; bug #12']);
  setRow(ws, 10, [3, undefined, 'Validation', 'Password', 'Logged out', 'Input check', 'Paste a 300-character password', 'Accepted up to 128', 'N/A', undefined, 'Hana', 'AC-3']);
  setRow(ws, 11, [4, undefined, 'UI', 'Footer', 'Logged out', 'Layout', 'Scroll down', 'Footer links are shown']);
  group(ws, 12, 'Error cases', 12);
  setRow(ws, 13, [5, undefined, 'Validation', 'Email', 'Logged out', 'Input check', 'Type a@b', 'An error is shown', 'PASS', day(2026, 11, 5), 'Kenji', 'Spec v3 · AC-2']);
  styleData(ws, 8, 13, 12);
  ws.getColumn(8).width = 40;
}

const LAYOUT2_HEADER = [
  'ID', 'Screen name/Function', 'Role', 'Big item', 'Medium item', 'Small item', 'Pre-condition', 'Check content', 'Expected', 'Priority',
  'Result check\nChrome\n1920x1080\n125%', 'Tester', 'Execute date', 'Notes',
];

/** Layout 2: summary block, header on row 8, one result column. */
function layout2(wb: ExcelJS.Workbook, name: string, hidden: boolean) {
  const ws = wb.addWorksheet(name);
  ws.getCell('A1').value = 'Checklist – Orders';
  summaryBlock(ws, 2, 'K', 9, { total: 7, pass: 2, pending: 1 });
  setRow(ws, 8, LAYOUT2_HEADER);
  styleHeader(ws, 8, 14);
  ws.views = [{ state: 'frozen', ySplit: 8 }];
  [14, 18, 10, 12, 14, 14, 20, 30, 30, 9, 14, 12, 14, 28].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  group(ws, 9, 'New data', 14);
  if (hidden) {
    ws.state = 'hidden';
    setRow(ws, 10, ['JF001-AC-01', 'Order list', 'Admin', 'UI', 'Breadcrumb', 'Home link', 'Signed in', '1. Open orders', '1. Breadcrumb shows Home > Orders', 'Low', 'Failed', 'Lan', '01/11/2026', 'Spec v1 · AC-1']);
    return;
  }
  setRow(ws, 10, ['JF001-AC-01', 'Order list', 'Admin', 'UI', 'Breadcrumb', 'Home link', 'Signed in as Admin', '1. Open the order list', '1. Breadcrumb shows Home > Orders', 'Low', 'Pass', 'Lan + AI', '05/11/2026\n12/11/2026', 'Spec v4 · AC-1']);
  setRow(ws, 11, ['JF001-AC-02', 'Order list', 'Admin', 'Search', 'Keyword', '', 'Signed in as Admin', '1. Search "abc"', '1. Matching orders are listed', 'Medium', 'Pending', 'AI', '12/11/2026', 'AC-2, AC-3']);
  setRow(ws, 12, ['VP-LOGIC-078', 'Order list', 'Admin', 'Search', 'Paging', '', '25 orders exist', '1. Open page 2', '1. Orders 21-25 are shown', 'High', 'Failed', 'Lan', '13/11/2026', 'Spec v4 · AC-3']);
  group(ws, 13, 'Tab テンプレート', 14);
  setRow(ws, 14, ['VP-LOGIC-079', 'Order list', 'Staff', 'Tab', 'Template', '', 'Signed in as Staff', '1. Open the Template tab', '1. The tab is read-only', 'Low', 'N/A', 'Lan', '13/11/2026', 'Extra viewpoint']);
  setRow(ws, 15, ['JF001-AC-04', 'Order list', 'Admin', 'Export', 'CSV', '', 'Signed in as Admin', '1. Click Export', '1. A CSV downloads', 'Medium', 'Pass', 'Lan', '14/11/2026', 'Spec v3 · AC-4']);
  styleData(ws, 10, 15, 14);
  for (let r = 10; r <= 40; r++) {
    ws.getCell(`K${r}`).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Pass,Failed,Pending,N/A"'] };
    ws.getCell(`L${r}`).dataValidation = { type: 'list', allowBlank: true, formulae: ['Members!$A$2:$A$6'] };
  }
}

const LAYOUT3_HEADER = [
  'ID', 'Screen name/Function', 'Role', 'Big item', 'Medium item', 'Pre-condition', 'Check content', 'Expected', 'Priority',
  'Result check\nmain device\nChrome\n1920x1080\n125%', 'Tester', 'Execute date \nmain device', 'Notes\nmain device',
  'Result check\nsub-device\nSafari\n1280x800', 'Tester', 'Execute date\nsub-device', 'Notes \nsub-device',
];

/** Layout 3: summary block, header on row 10, two result groups (main device, sub device). */
function layout3(wb: ExcelJS.Workbook) {
  const ws = wb.addWorksheet('PRF_003');
  ws.getCell('A1').value = 'Checklist – Profile';
  summaryBlock(ws, 2, 'J', 11, { total: 6, pass: 1, pending: 0 });
  ws.getCell('A9').value = 'Main device: Chrome · Sub device: Safari';
  setRow(ws, 10, LAYOUT3_HEADER);
  styleHeader(ws, 10, 17);
  group(ws, 11, 'Normal checklist', 17);
  const d = (n: number) => day(2026, 11, n);
  setRow(ws, 12, ['PRF-01', 'Profile', 'Agent', 'UI', 'Avatar', 'Signed in', 'Open the profile', 'The avatar is shown', 'Medium', 'PASS', 'Minh', d(10), 'Spec v1 · AC-1', 'Pass', 'Minh', d(11), '']);
  setRow(ws, 13, ['PRF-02', 'Profile', 'Agent', 'Edit', 'Name', 'Signed in', 'Change the name', 'The new name is saved', 'Medium', 'PASS', 'Minh', d(10), 'AC-2', 'PENDING', 'Minh', d(11), 'Safari crash']);
  setRow(ws, 14, ['PRF-03', 'Profile', 'Agent', 'Edit', 'Phone', 'Signed in', 'Change the phone', 'The phone is saved', 'Medium', 'Pass', 'Minh', d(10), 'AC-3']);
  setRow(ws, 15, ['PRF-04', 'Profile', 'Agent', 'Edit', 'Fax', 'Signed in', 'Change the fax', 'No fax field', 'Medium', 'N/A', 'Minh', d(10), 'AC-4', 'N/A', 'Minh', d(11), '']);
  setRow(ws, 16, ['PRF-05', 'Profile', 'Agent', 'Edit', 'Email', 'Signed in', 'Change the email', 'A confirmation mail is sent', 'Medium', 'Blocked', 'Minh', d(10), 'AC-5', 'Pass', 'Minh', d(12), '']);
  styleData(ws, 12, 16, 17);
}

export async function buildSyntheticChecklist(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  membersSheet(wb);
  scheduleSheet(wb);
  layout1(wb);
  layout2(wb, 'ORD_002', false);
  layout2(wb, 'ORD_002 (old)', true);
  layout3(wb);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** A header merged over two rows: ID / Expected span rows 1-2, a device title spans two columns on
 * row 1, and row 2 holds Result / Tester under each device. */
export async function buildTwoRowHeaderChecklist(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('PRF_003');
  setRow(ws, 1, ['ID', 'Expected', 'Main device: Chrome', undefined, 'Sub device: Safari']);
  ws.mergeCells('A1:A2');
  ws.mergeCells('B1:B2');
  ws.mergeCells('C1:D1');
  ws.mergeCells('E1:F1');
  setRow(ws, 2, [undefined, undefined, 'Result', 'Tester', 'Result', 'Tester']);
  setRow(ws, 3, ['T-1', 'Shown', 'Pass', 'Minh', 'Failed', 'Lan']);
  setRow(ws, 4, ['T-2', 'Saved', 'Pass', 'Minh', 'Pass', 'Lan']);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Profile for layouts 2 and 3 (`ID | … | Result check | Tester | Execute date | Notes`). */
export const ADMIN_PROFILE = {
  name: 'admin-cl',
  sheets: { include: '^(ORD|PRF)_' },
  header: { match: ['ID', 'Expected'] },
  columns: {
    id: 'ID',
    screen: 'Screen name/Function',
    role: 'Role',
    area: ['Big item', 'Medium item', 'Small item'],
    precondition: 'Pre-condition',
    steps: 'Check content',
    expected: 'Expected',
    priority: 'Priority',
    notes: 'Notes',
  },
  runs: [
    { env: 'Chrome', result: 'Result check', tester: 'Tester', date: 'Execute date', note: 'Notes' },
    { env: 'Safari', result: 'Result check', tester: 'Tester', date: 'Execute date', note: 'Notes' },
  ],
  results: { pass: ['Pass', 'Passed'], fail: ['Fail', 'Failed'], pending: ['Pending'], na: ['N/A'] },
};

/** Profile for layout 1 (bilingual headers on row 6). */
export const JP_PROFILE = {
  name: 'jp-cl',
  sheets: { include: '^LG_' },
  header: { match: ['TC ID', 'Expect Result'] },
  columns: {
    id: 'TC ID',
    screen: 'Screen/Function',
    area: ['Big item', 'Medium item'],
    precondition: 'Pre-condition',
    viewpoint: 'Test View Point',
    steps: 'Steps',
    expected: 'Expect Result',
    notes: 'Note',
  },
  runs: [{ result: 'Result', tester: 'Tester', date: 'Executed Date' }],
  results: { pass: ['PASS'], fail: ['Failed'], na: ['N/A'] },
};
