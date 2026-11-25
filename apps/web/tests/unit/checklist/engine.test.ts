// Checklist engine (2026-11-25-agent-first, contracts C1/C2/C3) against a synthetic workbook that
// mixes the three layouts real QA checklists use. Pure: no database.
import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { aggregate, applyProfile, inspectGrids, planImport, screenFinder, type ScreenInfo } from '@/lib/checklist/analyze';
import { buildChecklist, stampLine, stretchFormula } from '@/lib/checklist/export';
import { parseCsv, readGrids, serializeCsv, valueText } from '@/lib/checklist/grid';
import { findHeaderBand, mapColumns, parseTextDates } from '@/lib/checklist/layout';
import { ChecklistError, headerMatches, normHeader, resolveProfile } from '@/lib/checklist/profile';
import { inspectText, importText } from '@/lib/checklist/report';
import { applyChecklistUpdates, resultWordFor } from '@/lib/checklist/update';
import { ADMIN_PROFILE, buildSyntheticChecklist, buildTwoRowHeaderChecklist, JP_PROFILE, SCREEN_CODES } from './fixtures/synthetic-workbook';

const SCREENS: ScreenInfo[] = [
  { code: 'LG_001', version: 3, acNumbers: [1, 2, 3, 4] },
  { code: 'ORD_002', version: 4, acNumbers: [1, 2, 3, 4, 5] },
  { code: 'PRF_003', version: 1, acNumbers: [1, 2, 3, 4, 5] },
];

async function grids() {
  return readGrids(await buildSyntheticChecklist(), 'release.xlsx');
}

describe('header matching (C1)', () => {
  it('normalises case, spaces, line breaks and the required mark', () => {
    expect(normHeader('  Expect   Result (*) ')).toBe('expect result');
    expect(normHeader('Tester *')).toBe('tester');
    expect(normHeader('ＩＤ')).toBe('id'); // NFKC: full-width letters
  });

  it('matches the whole cell or one of its lines by prefix; "Expect Result" is not "Result"', () => {
    expect(headerMatches('期待値\nExpect Result (*)', 'Result')).toBe(false);
    expect(headerMatches('結果\nResult (*)', 'Result')).toBe(true);
    expect(headerMatches('テストケースID\nTC ID', 'TC ID')).toBe(true);
    expect(headerMatches('テストケースID\nTC ID', 'テストケースID')).toBe(true);
    expect(headerMatches('Result check\nChrome\n1920x1080\n125%', 'Result check')).toBe(true);
    expect(headerMatches('Notes \nsub-device', 'Notes')).toBe(true);
  });
});

describe('reading files', () => {
  it('reads every sheet with its hidden state; rich text joined, formula results, real dates', async () => {
    const g = await grids();
    expect(g.map((s) => [s.name, s.hidden])).toEqual([
      ['Members', false],
      ['Schedule', false],
      ['LG_001 ログイン', false],
      ['ORD_002', false],
      ['ORD_002 (old)', true],
      ['PRF_003', false],
    ]);
    const lg = g[2]!;
    expect(lg.rows[8]![8]!.text).toBe('Email and password fields are shown');
    expect(lg.rows[8]![10]!.date?.toISOString()).toBe('2026-11-03T00:00:00.000Z');
    const ord = g[3]!;
    expect(ord.rows[3]![3]).toMatchObject({ text: '2', formula: true });
    // A group row merged across the table: the first cell spans it, the others are slaves.
    expect(ord.rows[9]![1]).toMatchObject({ text: 'New data', span: 14 });
    expect(ord.rows[9]![5]).toMatchObject({ text: '', slave: { row: 9, col: 1 } });
  });

  it('maps exceljs values to text', () => {
    expect(valueText({ formula: 'A1', result: 3.1000000000000001 } as ExcelJS.CellFormulaValue)).toEqual({ text: '3.1', formula: true });
    expect(valueText({ text: 'Spec', hyperlink: 'https://example.com' })).toEqual({ text: 'Spec' });
    expect(valueText({ error: '#N/A' } as ExcelJS.CellErrorValue)).toEqual({ text: '' });
    expect(valueText(true)).toEqual({ text: 'TRUE' });
  });

  it('reads a csv as one sheet named after the file (quoted fields, line breaks, BOM, semicolons)', async () => {
    const csv = '﻿ID;Expected;Result\n"A-1";"line 1\nline ""2""";Pass\nA-2;x;\n';
    const [sheet] = await readGrids(Buffer.from(csv), 'exports/Login cases.csv');
    expect(sheet!.name).toBe('Login cases');
    expect(sheet!.rows[2]![2]!.text).toBe('line 1\nline "2"');
    expect(sheet!.rowCount).toBe(3);
    expect(parseCsv(serializeCsv([['a,b', 'c"d', 'e\nf']]))).toEqual([['a,b', 'c"d', 'e\nf']]);
  });

  it('refuses files it cannot read', async () => {
    await expect(readGrids(Buffer.from('not a zip'), 'x.xlsx')).rejects.toThrow(ChecklistError);
    await expect(readGrids(Buffer.from('a'), 'x.pdf')).rejects.toThrow(/\.xlsx or \.csv/);
  });
});

describe('profiles', () => {
  it('fills defaults and maps result words case-insensitively', () => {
    const p = resolveProfile(ADMIN_PROFILE);
    expect(p.skipHidden).toBe(true);
    expect(p.refColumns).toEqual(['id', 'notes']);
    expect(p.results.get('pass')).toBe('pass');
    expect(p.resultWord).toEqual({ pass: 'Pass', fail: 'Fail', pending: 'Pending', na: 'N/A' });
  });

  it('refuses invalid profiles with the reason', () => {
    expect(() => resolveProfile({ ...ADMIN_PROFILE, header: { match: [] } })).toThrow(/header\.match/);
    expect(() => resolveProfile({ ...ADMIN_PROFILE, refs: { ac: '(' } })).toThrow(/refs\.ac: not a valid/);
    expect(() => resolveProfile({ ...ADMIN_PROFILE, refs: { ac: '(a+)+' } })).toThrow(/nested quantifiers/);
    expect(() => resolveProfile({ ...ADMIN_PROFILE, results: { pass: ['OK'], fail: ['ok'] } })).toThrow(/two kinds/);
    expect(() => resolveProfile('{')).toThrow(/not valid JSON/);
  });
});

describe('inspect', () => {
  it('finds the three layouts\' header rows, columns, group rows, result words and AC refs; admin sheets have none', async () => {
    const report = inspectGrids(await grids(), { screenCodes: [...SCREEN_CODES] });
    const by = Object.fromEntries(report.sheets.map((s) => [s.name, s]));
    expect(by.Members!.headerRow).toBeNull();
    expect(by.Schedule!.headerRow).toBeNull();
    expect(by['LG_001 ログイン']).toMatchObject({ headerRow: 6, dataRows: 5, groupRows: 2, acRefs: 4, resultWords: { PASS: 2, Failed: 1, 'N/A': 1 } });
    expect(by.ORD_002).toMatchObject({ headerRow: 8, dataRows: 5, groupRows: 2, acRefs: 5, resultWords: { Pass: 2, Pending: 1, Failed: 1, 'N/A': 1 } });
    expect(by['ORD_002 (old)']).toMatchObject({ hidden: true, headerRow: 8 });
    expect(by.PRF_003).toMatchObject({ headerRow: 10, dataRows: 5, groupRows: 1, resultWords: { PASS: 2, Pass: 3, 'N/A': 2, PENDING: 1, Blocked: 1 } });
    const k = by.ORD_002!.columns.find((c) => c.col === 'K')!;
    expect(k.header).toBe('Result check\nChrome\n1920x1080\n125%');
    expect(k.samples).toEqual(['Pass', 'Pending', 'Failed']);
    // Layout 1: the Expect Result column is not taken for a result column.
    expect(by['LG_001 ログイン']!.resultWords).not.toHaveProperty('An error is shown');
  });

  it('with a profile: the screen of each sheet, unknown words, columns it cannot find; hidden sheets skipped', async () => {
    const report = inspectGrids(await grids(), { screenCodes: [...SCREEN_CODES], profile: resolveProfile(ADMIN_PROFILE) });
    expect(report.profile!.sheets).toEqual([
      { name: 'ORD_002', screenCode: 'ORD_002', rows: 5, groupRows: 2, refs: 5, unknownResults: {}, missingColumns: ['run 2 result: Result check'] },
      { name: 'PRF_003', screenCode: 'PRF_003', rows: 5, groupRows: 1, refs: 5, unknownResults: { Blocked: 1 }, missingColumns: ['area: Small item'] },
    ]);
    const text = inspectText(report);
    expect(text).toContain('ORD_002: header row 8, 5 data rows, 2 group rows, 5 AC refs');
    expect(text).toContain('unknown result words: "Blocked" ×1');
    expect(text).toMatch(/columns \(with sample values\):\n    A ID: "/);
  });

  it('a sheet laid out like an earlier one points at it instead of repeating its columns', () => {
    const col = (c: string, header: string) => ({ col: c, header, samples: ['x'] });
    const sheet = (name: string) => ({ name, hidden: false, headerRow: 8, dataRows: 1, groupRows: 0, resultWords: {}, acRefs: 0, columns: [col('A', 'ID'), col('B', 'Expected')] });
    const text = inspectText({ sheets: [sheet('S1'), sheet('S2')] } as never);
    expect(text).toContain('S2: header row 8');
    expect(text).toContain('columns: same as "S1"');
    expect(text.match(/A ID: "x"/g)).toHaveLength(1);
  });

  it('the sheet filter limits the sheets', async () => {
    const report = inspectGrids(await grids(), { screenCodes: [], sheet: /^PRF/i });
    expect(report.sheets.map((s) => s.name)).toEqual(['PRF_003']);
  });
});

describe('columns and runs', () => {
  it('two result groups titled alike are run 1 and run 2, each with its own tester / date / note', async () => {
    const prf = (await grids()).find((g) => g.name === 'PRF_003')!;
    const p = resolveProfile(ADMIN_PROFILE);
    const map = mapColumns(findHeaderBand(prf, p.headerMatch)!, p);
    expect(map.runs).toEqual([
      { env: 'Chrome', result: 10, tester: 11, date: 12, note: 13, bug: null },
      { env: 'Safari', result: 14, tester: 15, date: 16, note: 17, bug: null },
    ]);
    expect(map.columns.notes).toEqual([13]);
    expect(map.columns.area).toEqual([4, 5]);
  });

  it('a header merged over two rows: the band ends on the lower row and titles join', async () => {
    const [sheet] = await readGrids(await buildTwoRowHeaderChecklist(), 'two.xlsx');
    const p = resolveProfile({
      name: 'two', header: { match: ['ID', 'Expected'] }, columns: { id: 'ID', expected: 'Expected' },
      runs: [{ result: 'Result', tester: 'Tester' }, { result: 'Result', tester: 'Tester' }], results: { pass: ['Pass'], fail: ['Failed'] },
    });
    const band = findHeaderBand(sheet!, p.headerMatch)!;
    expect([band.top, band.bottom]).toEqual([1, 2]);
    expect(band.headers[5]).toBe('Sub device: Safari\nResult');
    const map = mapColumns(band, p);
    expect(map.runs.map((r) => [r.result, r.tester])).toEqual([[3, 4], [5, 6]]);
    const [s] = applyProfile([sheet!], p);
    expect(s!.table!.rows.map((r) => [r.id, r.runs.map((x) => x.kind)])).toEqual([
      ['T-1', ['pass', 'fail']],
      ['T-2', ['pass', 'pass']],
    ]);
  });

  it('dates written as text: several per cell, the format from the profile', () => {
    expect(parseTextDates('05/11/2026\n12/11/2026', 'dmy').map((d) => d.toISOString().slice(0, 10))).toEqual(['2026-11-05', '2026-11-12']);
    expect(parseTextDates('11/05/2026', 'mdy')[0]!.toISOString().slice(0, 10)).toBe('2026-11-05');
    expect(parseTextDates('2026年11月5日', 'dmy')[0]!.toISOString().slice(0, 10)).toBe('2026-11-05');
    expect(parseTextDates('31/02/2026', 'dmy')).toEqual([]);
  });
});

describe('import plan', () => {
  it('aggregates over rows and runs: fail > pending > blank > pass > n/a', () => {
    expect(aggregate(['pass', 'fail', 'pending'])).toBe('ng');
    expect(aggregate(['pass', 'pending', 'blank'])).toBe('hold');
    expect(aggregate(['pass', 'blank'])).toBeNull();
    expect(aggregate(['pass', 'unknown'])).toBeNull();
    expect(aggregate(['pass', 'na'])).toBe('ok');
    expect(aggregate(['na', 'na'])).toBe('na');
    expect(aggregate([])).toBeNull();
  });

  it('finds screen codes as whole tokens; the longest wins', () => {
    const find = screenFinder(['LG_001', 'LG_0010', 'ORD']);
    expect(find('LG_001 ログイン')).toBe('LG_001');
    expect(find('lg_0010')).toBe('LG_0010');
    expect(find('LG_00100')).toBeNull();
    expect(find('ORDERS')).toBeNull();
  });

  it('layouts 2 and 3: per AC results, rows without AC, AC without rows, older spec rows, unknown words', async () => {
    const p = resolveProfile(ADMIN_PROFILE);
    const { report, records } = planImport(applyProfile(await grids(), p), SCREENS, p);
    expect(report.screens.map((s) => s.screenCode)).toEqual(['ORD_002', 'PRF_003']);
    const ord = report.screens[0]!;
    expect(ord).toMatchObject({
      sheets: ['ORD_002'],
      rows: 5,
      results: { pass: 2, fail: 1, pending: 1, na: 1, blank: 0 },
      rowsWithoutAc: ['VP-LOGIC-079'],
      acWithoutRows: ['AC-5'],
      olderSpecRows: ['JF001-AC-04'],
      specVersion: 4,
      unknownAcRefs: [],
    });
    // AC-3 is referenced by two rows (one in the ID, one in Notes): pending + failed -> ng.
    expect(ord.ac).toEqual([
      { code: 'AC-1', result: 'ok', rows: 1, failing: [] },
      { code: 'AC-2', result: 'hold', rows: 1, failing: [] },
      { code: 'AC-3', result: 'ng', rows: 2, failing: ['VP-LOGIC-078'] },
      { code: 'AC-4', result: 'ok', rows: 1, failing: [] },
    ]);
    // The hidden draft (AC-1 failed there) is skipped.
    const prf = report.screens[1]!;
    expect(prf.ac.map((a) => [a.code, a.result])).toEqual([
      ['AC-1', 'ok'],
      ['AC-2', 'hold'],
      ['AC-3', null], // sub device not run yet
      ['AC-4', 'na'],
      ['AC-5', null], // "Blocked" is not a word of the profile
    ]);
    expect(report.unknownResults).toEqual({ Blocked: 1 });
    expect(report.unmatchedSheets).toEqual([]);

    const ac1 = records.find((r) => r.screenCode === 'ORD_002' && r.number === 1)!;
    // Two rounds in one text cell: the later date; its tester.
    expect(ac1).toMatchObject({ result: 'ok', tester: 'Lan + AI', note: '1 rows: 1 pass, 0 fail' });
    expect([ac1.testedAt!.getFullYear(), ac1.testedAt!.getMonth() + 1, ac1.testedAt!.getDate()]).toEqual([2026, 11, 12]);
    expect(records.find((r) => r.screenCode === 'ORD_002' && r.number === 3)).toMatchObject({ result: 'ng', note: '2 rows: 0 pass, 1 fail (VP-LOGIC-078)' });
    expect(records.filter((r) => r.screenCode === 'PRF_003').map((r) => r.number)).toEqual([1, 2, 4]);
    const text = importText(report, null);
    expect(text).toContain('ORD_002 (ORD_002): 5 rows · pass 2, fail 1, pending 1, n/a 1, blank 0');
    expect(text).toContain('Dry run: nothing recorded.');
  });

  it('layout 1: plain-number IDs, refs in Note, screen from the sheet name', async () => {
    const p = resolveProfile(JP_PROFILE);
    const { report, records } = planImport(applyProfile(await grids(), p), SCREENS, p);
    expect(report.screens).toHaveLength(1);
    expect(report.screens[0]).toMatchObject({
      screenCode: 'LG_001',
      rows: 5,
      results: { pass: 2, fail: 1, pending: 0, na: 1, blank: 1 },
      rowsWithoutAc: ['4'],
      acWithoutRows: ['AC-4'],
      olderSpecRows: ['1'],
    });
    expect(report.screens[0]!.ac.map((a) => [a.code, a.result, a.failing])).toEqual([
      ['AC-1', 'ok', []],
      ['AC-2', 'ng', ['2']],
      ['AC-3', 'na', []],
    ]);
    expect(records.find((r) => r.number === 3)).toMatchObject({ result: 'na', testedAt: null, tester: 'Hana' });
  });

  it('screen from the screen column when the sheet name has none (an empty cell repeats the row above)', async () => {
    const csv = 'ID,Screen,Expected,Result,Notes\nA-1,ORD_002 Orders,x,Pass,AC-1\nA-2,,y,Failed,AC-2\nA-3,Somewhere else,z,Pass,AC-1\n';
    const p = resolveProfile({ ...ADMIN_PROFILE, sheets: {}, columns: { id: 'ID', screen: 'Screen', expected: 'Expected', notes: 'Notes' }, runs: [{ result: 'Result' }] });
    const { report } = planImport(applyProfile(await readGrids(Buffer.from(csv), 'cases.csv'), p), SCREENS, p);
    expect(report.screens.map((s) => [s.screenCode, s.rows, s.ac.map((a) => `${a.code}:${a.result}`)])).toEqual([['ORD_002', 2, ['AC-1:ok', 'AC-2:ng']]]);
    expect(report.rowsWithoutScreen).toBe(1);
  });

  it('sheets with no screen of the project are reported', async () => {
    const p = resolveProfile(ADMIN_PROFILE);
    const { report } = planImport(applyProfile(await grids(), p), [{ code: 'OTHER_1', version: null, acNumbers: [] }], p);
    expect(report.screens).toEqual([]);
    expect(report.unmatchedSheets).toEqual(['ORD_002', 'PRF_003']);
    expect(report.rowsWithoutScreen).toBe(10);
  });
});

describe('export', () => {
  const rows = [
    { group: 'Normal checklist' },
    { screen: 'ORD_002', id: 'ORD-01', area: ['UI', 'Breadcrumb'], role: 'Admin', precondition: 'Signed in', steps: '1. Open', expected: '1. Shown', priority: 'Low', ac: [1, 2] },
    { screen: 'ORD_002', id: 'ORD-02', area: 'Search', steps: '1. Search', expected: '1. Listed', notes: 'Extra viewpoint', ac: [] },
    { group: 'Profile' },
    { screen: 'PRF_003', id: 'PRF-01', steps: 'Open', expected: 'Shown', ac: [3] },
  ];

  it('stamp line', () => {
    expect(stampLine(3, [1, 2])).toBe('Spec v3 · AC-1, AC-2');
    expect(stampLine(null, [4])).toBe('AC-4');
    expect(stampLine(2, [])).toBe('Spec v2');
  });

  it('stretches summary ranges that start below the header to the last row', () => {
    expect(stretchFormula('COUNTIF(K9:K200,"Pass")', 8, 14)).toBe('COUNTIF(K9:K14,"Pass")');
    expect(stretchFormula('COUNTIF($K$9:$K$200,"Pass")+A1', 8, 30)).toBe('COUNTIF($K$9:$K$30,"Pass")+A1');
    expect(stretchFormula('SUM(A1:A5)', 8, 14)).toBe('SUM(A1:A5)');
    // The template had a group row under the header; the export starts its rows right under it.
    expect(stretchFormula('COUNTIF(K10:K200,"Pass")', 8, 14)).toBe('COUNTIF(K9:K14,"Pass")');
  });

  it('without a template: a plain sheet per screen with the profile\'s headers, stamps, group rows; import reads it back', async () => {
    const p = resolveProfile(ADMIN_PROFILE);
    const versions = new Map<string, number | null>([['ORD_002', 4], ['PRF_003', 1]]);
    const built = await buildChecklist({ profile: p, rows, versions, knownScreens: new Set(SCREEN_CODES) });
    expect(built.sheets).toEqual(['ORD_002', 'PRF_003']);
    expect(built.rows).toBe(3);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(built.buffer as unknown as ArrayBuffer);
    const ws = wb.getWorksheet('ORD_002')!;
    expect(ws.getRow(1).getCell(1).value).toBe('ID');
    expect(ws.getRow(2).getCell(1).value).toBe('Normal checklist');
    expect(ws.getRow(3).getCell(1).value).toBe('ORD-01');
    const notesCol = (ws.getRow(1).values as unknown[]).indexOf('Notes');
    expect(ws.getRow(3).getCell(notesCol).value).toBe('Spec v4 · AC-1, AC-2');
    expect(ws.getRow(4).getCell(notesCol).value).toBe('Extra viewpoint\nSpec v4');

    const { report } = planImport(applyProfile(await readGrids(built.buffer, 'out.xlsx'), p), SCREENS, p);
    const ord = report.screens.find((s) => s.screenCode === 'ORD_002')!;
    expect(ord.rows).toBe(2);
    expect(ord.ac.map((a) => [a.code, a.result])).toEqual([['AC-1', null], ['AC-2', null]]);
    expect(ord.rowsWithoutAc).toEqual(['ORD-02']);
    expect(ord.olderSpecRows).toEqual([]);
  });

  it('with a template: header block, summary formulas stretched, styles and dropdowns of the first data row on new rows', async () => {
    const p = resolveProfile(ADMIN_PROFILE);
    const many = Array.from({ length: 30 }, (_, i) => ({ screen: 'ORD_002', id: `ORD-${i + 1}`, steps: 's', expected: 'e', ac: [1] }));
    const built = await buildChecklist({ profile: p, rows: many, versions: new Map([['ORD_002', 4]]), template: await buildSyntheticChecklist(), templateSheet: 'ORD_002' });
    expect(built.sheets).toEqual(['ORD_002']);
    expect(built.warnings.join('\n')).toContain('dropdowns that read another sheet were left out');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(built.buffer as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['ORD_002']);
    const ws = wb.getWorksheet('ORD_002')!;
    expect(ws.getCell('B3').value).toBe('Passed');
    // 30 rows below the header on row 8: the last is row 38.
    expect((ws.getCell('C3').value as ExcelJS.CellFormulaValue).formula).toBe('COUNTIF(K9:K38,"Pass")');
    expect((ws.getCell('C2').value as ExcelJS.CellFormulaValue).formula).toBe('COUNTA(A9:A38)');
    expect(ws.getCell('K8').value).toBe('Result check\nChrome\n1920x1080\n125%');
    expect(ws.getCell('K8').font?.bold).toBe(true);
    expect(ws.getColumn(9).width).toBe(30);
    expect(ws.getRow(8).height).toBe(48);
    expect(ws.getCell('A9').value).toBe('ORD-1');
    expect(ws.getCell('N9').value).toBe('Spec v4 · AC-1');
    expect(ws.getCell('A38').border?.top?.style).toBe('thin');
    expect(ws.getCell('K38').dataValidation).toMatchObject({ type: 'list', formulae: ['"Pass,Failed,Pending,N/A"'] });
    expect(ws.getCell('L38').dataValidation).toBeUndefined(); // read Members!, left out
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 8 });
  });

  it('into: the template\'s other sheets are kept, a taken name gets a suffix, cross-sheet dropdowns kept', async () => {
    const p = resolveProfile(ADMIN_PROFILE);
    const built = await buildChecklist({ profile: p, rows: rows.slice(0, 3), versions: new Map([['ORD_002', 4]]), template: await buildSyntheticChecklist(), templateSheet: 'ORD_002', into: true });
    expect(built.sheets).toEqual(['ORD_002 (2)']);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(built.buffer as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Members', 'Schedule', 'LG_001 ログイン', 'ORD_002', 'ORD_002 (old)', 'PRF_003', 'ORD_002 (2)']);
    const ws = wb.getWorksheet('ORD_002 (2)')!;
    expect(ws.getCell('A9').value).toBe('Normal checklist');
    expect(ws.getCell('A9').isMerged).toBe(true);
    expect(ws.getCell('L10').dataValidation).toMatchObject({ formulae: ['Members!$A$2:$A$6'] });
  });

  it('refuses a template without the profile\'s header and an empty export', async () => {
    const p = resolveProfile(ADMIN_PROFILE);
    await expect(buildChecklist({ profile: p, rows, versions: new Map(), template: await buildSyntheticChecklist(), templateSheet: 'Members' })).rejects.toThrow(/header row is not found/);
    await expect(buildChecklist({ profile: p, rows: [], versions: new Map() })).rejects.toThrow(/No rows/);
  });
});

describe('update', () => {
  it('writes result / tester / date / note for rows found by id, in the run asked for; other cells kept', async () => {
    const p = resolveProfile(ADMIN_PROFILE);
    const out = await applyChecklistUpdates(await buildSyntheticChecklist(), 'release.xlsx', p, [
      { id: 'PRF-03', run: 'Safari', result: 'pass', tester: 'Lan', date: '2026-11-20', note: 'rechecked' },
      { id: 'VP-LOGIC-078', result: 'Passed', tester: 'Lan' },
      { id: 'NOPE-1', result: 'pass' },
      { id: 'PRF-04', result: 'maybe' },
    ]);
    expect(out.updated).toBe(2);
    expect(out.notFound).toEqual(['NOPE-1']);
    expect(out.warnings).toEqual(['PRF-04: "maybe" is not a result word of the profile -- not written']);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(out.buffer as unknown as ArrayBuffer);
    const prf = wb.getWorksheet('PRF_003')!;
    expect(prf.getCell('N14').value).toBe('Pass');
    expect(prf.getCell('O14').value).toBe('Lan');
    expect((prf.getCell('P14').value as Date).toISOString().slice(0, 10)).toBe('2026-11-20');
    expect(prf.getCell('Q14').value).toBe('rechecked');
    expect(prf.getCell('J14').value).toBe('Pass'); // run 1 untouched
    const ord = wb.getWorksheet('ORD_002')!;
    expect(ord.getCell('K12').value).toBe('Passed');
    expect(ord.getCell('L12').value).toBe('Lan');
    expect(wb.getWorksheet('ORD_002 (old)')!.state).toBe('hidden');

    const { report } = planImport(applyProfile(await readGrids(out.buffer, 'release.xlsx'), p), SCREENS, p);
    expect(report.screens.find((s) => s.screenCode === 'PRF_003')!.ac.find((a) => a.code === 'AC-3')!.result).toBe('ok');
  });

  it('a note with no run note column goes into Notes and keeps the spec reference lines', async () => {
    const p = resolveProfile({ ...ADMIN_PROFILE, sheets: {}, runs: [{ result: 'Result', tester: 'Tester' }] });
    const csv = 'ID,Expected,Result,Tester,Notes\nA-1,x,,,"old remark\nSpec v3 · AC-2"\n';
    const out = await applyChecklistUpdates(Buffer.from(csv), 'cases.csv', p, [{ id: 'A-1', result: 'fail', note: 'button stays enabled' }]);
    expect(out.buffer.toString('utf8')).toContain('"Spec v3 · AC-2\nbutton stays enabled"');
  });

  it('a csv is written back as csv', async () => {
    const p = resolveProfile({ ...ADMIN_PROFILE, sheets: {}, runs: [{ result: 'Result', tester: 'Tester' }] });
    const out = await applyChecklistUpdates(Buffer.from('ID,Expected,Result,Tester\nA-1,x,,\n'), 'cases.csv', p, [{ id: 'A-1', result: 'fail', tester: 'Kenji' }]);
    expect(out.buffer.toString('utf8').replace(/^﻿/, '')).toBe('ID,Expected,Result,Tester\r\nA-1,x,Fail,Kenji\r\n');
  });

  it('result words: the profile\'s, or its first word for a kind', () => {
    const p = resolveProfile(ADMIN_PROFILE);
    expect(resultWordFor('passed', p)).toBe('Passed');
    expect(resultWordFor('ok', p)).toBe('Pass');
    expect(resultWordFor('NG', p)).toBe('Fail');
    expect(resultWordFor('hold', p)).toBe('Pending');
    expect(resultWordFor('maybe', p)).toBeNull();
  });
});
