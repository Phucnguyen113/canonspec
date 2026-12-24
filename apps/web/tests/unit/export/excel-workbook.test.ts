// Excel deliverables (docs/archive/superpowers/specs/2026-11-20-offshore-pivot-design.md): the layout
// must import back through the existing Excel importer, and the customer file must follow the
// same audience rules as the HTML export.
import { beforeEach, describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import ExcelJS from 'exceljs';
import { parseSheet, CUSTOMER_SHARED_REF_LABEL } from '@canonspec/shared';
import { prisma } from '@/lib/prisma';
import { composeSpecWorkbook, HISTORY_SHEET, SCREEN_LIST_SHEET, sectionLetter, type SpecWorkbookData } from '@/lib/export/excel/compose-spec-workbook';
import { composeTestWorkbook, SUMMARY_SHEET } from '@/lib/export/excel/compose-test-workbook';
import { workbookLabels } from '@/lib/export/excel/labels';
import { sheetNamer } from '@/lib/export/excel/sheet-style';
import { buildWorkbook, workbookFileName } from '@/lib/export/excel/build-workbook';
import { loadSpecWorkbookData, loadTestWorkbookData, loadWorkbookProject } from '@/lib/export/excel/load-workbook-data';
import { createTestDesign, createTestNode, createTestProject, createTestScreen, createTestSection, createTestSharedSpec, createTestSpec } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

const ja = workbookLabels('ja');
const BBOX = { x: 0.1, y: 0.1, w: 0.2, h: 0.1 };

function sample(): SpecWorkbookData {
  return {
    projectName: '経費精算',
    languages: ['ja', 'vi'],
    primaryLanguage: 'ja',
    exportedAt: new Date('2026-11-20T10:00:00'),
    history: [{ date: new Date('2026-11-19T09:00:00'), screenCode: 'EXP_001', screenName: '経費申請登録', version: 1, author: '田中', reason: '' }],
    screens: [
      {
        code: 'EXP_001',
        name: '経費申請登録',
        status: 'approved',
        version: 3,
        updatedAt: new Date('2026-11-19T09:00:00'),
        designs: [],
        sections: [
          { code: 'S1', name: { ja: '入力項目', vi: 'Trường nhập' } },
          { code: 'S2', name: { ja: 'ボタン', vi: 'Nút' } },
        ],
        items: [
          { badge: 1, sectionIndex: 0, name: { ja: '申請日', vi: 'Ngày' }, type: 'Datepicker', required: true, default: '当日', format: 'YYYY/MM/DD', logic: { ja: '未来日不可', vi: 'Không chọn ngày tương lai' } },
          { badge: 2, sectionIndex: 0, name: { ja: '金額', vi: 'Số tiền' }, type: 'Textbox', required: true, min: '1', max: '1000000', logic: { ja: '半角数字', vi: 'Số' } },
          { badge: 3, sectionIndex: 1, name: { ja: '申請', vi: 'Gửi' }, type: 'Button', required: false, logic: { ja: '申請する', vi: 'Gửi đi' } },
        ],
        rules: [{ code: 'BR-1', name: { ja: '重複警告', vi: 'Cảnh báo trùng' }, logic: { ja: '確認を出す', vi: 'Hỏi lại' } }],
      },
    ],
  };
}

async function readBack(wb: ExcelJS.Workbook) {
  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  return XLSX.read(buffer, { type: 'buffer' });
}

function matrix(book: XLSX.WorkBook, sheet: string): string[][] {
  return XLSX.utils.sheet_to_json<string[]>(book.Sheets[sheet]!, { header: 1, defval: '', raw: false });
}

describe('Excel deliverables: layout', () => {
  it('a screen sheet imports back through the Excel importer with sections, items, validation and both logic columns', async () => {
    const book = await readBack(composeSpecWorkbook(sample(), ja));
    expect(book.SheetNames).toEqual([SCREEN_LIST_SHEET, 'EXP_001', HISTORY_SHEET]);
    const parsed = parseSheet(matrix(book, 'EXP_001'), { nameLine1: 'ja', nameLine2: 'vi', logicVn: 'vi', logicJp: 'ja' });
    expect(parsed.warnings).toEqual([]);
    expect(parsed.sections.map((s) => [s.code, s.name])).toEqual([
      ['A', { ja: '入力項目', vi: 'Trường nhập' }],
      ['B', { ja: 'ボタン', vi: 'Nút' }],
    ]);
    expect(parsed.items).toEqual([
      { sectionCode: 'A', itemName: { ja: '申請日', vi: 'Ngày' }, itemType: 'Datepicker', required: true, min: null, max: null, default: '当日', formatPlaceholder: 'YYYY/MM/DD', logic: { vi: 'Không chọn ngày tương lai', ja: '未来日不可' } },
      { sectionCode: 'A', itemName: { ja: '金額', vi: 'Số tiền' }, itemType: 'Textbox', required: true, min: '1', max: '1000000', default: null, formatPlaceholder: null, logic: { vi: 'Số', ja: '半角数字' } },
      { sectionCode: 'B', itemName: { ja: '申請', vi: 'Gửi' }, itemType: 'Button', required: false, min: null, max: null, default: null, formatPlaceholder: null, logic: { vi: 'Gửi đi', ja: '申請する' } },
    ]);
  });

  it('the item table shows an imported item\'s original ID in the first column', async () => {
    const data = sample();
    data.screens[0]!.items[0] = { ...data.screens[0]!.items[0]!, externalKey: 'B6' };
    const rows = matrix(await readBack(composeSpecWorkbook(data, ja)), 'EXP_001');
    expect(rows.some((r) => r[0] === 'B6' && r[1] === '申請日\nNgày')).toBe(true);
    expect(rows.some((r) => r[0] === '2' && r[1] === '金額\nSố tiền')).toBe(true);
  });

  it('business rules are listed under the table and never import as items', async () => {
    const book = await readBack(composeSpecWorkbook(sample(), ja));
    const rows = matrix(book, 'EXP_001');
    expect(rows.some((r) => r[0] === 'BR-1' && r[1] === '重複警告\nCảnh báo trùng')).toBe(true);
    expect(parseSheet(rows).items).toHaveLength(3);
  });

  it('the screen list links each screen and the history fills an empty first-version reason', async () => {
    const book = await readBack(composeSpecWorkbook(sample(), ja));
    const list = matrix(book, SCREEN_LIST_SHEET);
    expect(list[5]!.slice(0, 8)).toEqual(['1', 'EXP_001', '経費申請登録', '承認済', '3', '1', '3', '2026/11/19']);
    const history = matrix(book, HISTORY_SHEET);
    expect(history[5]!.slice(0, 6)).toEqual(['2026/11/19', 'EXP_001', '経費申請登録', '1', '田中', '新規作成']);
  });

  it('section letters and sheet names stay valid', () => {
    expect([0, 25, 26, 27].map(sectionLetter)).toEqual(['A', 'Z', 'AA', 'AB']);
    const name = sheetNamer([SCREEN_LIST_SHEET]);
    expect(name('screen_list')).toBe('screen_list (2)');
    expect(name('A/B:C*?[x]')).toBe('A_B_C___x_');
    expect(name('x'.repeat(40))).toHaveLength(31);
    expect(name('x'.repeat(40))).toBe(`${'x'.repeat(27)} (2)`);
  });

  it('the test book has a result list, and a summary whose formulas count the result column', async () => {
    const wb = composeTestWorkbook(
      {
        projectName: 'P',
        exportedAt: new Date('2026-11-20T10:00:00'),
        screens: [
          {
            code: 'EXP_001',
            name: '経費申請登録',
            fixture: '申請者: 田中',
            cases: [
              { id: 'ac1', code: 'AC-1', targets: ['#1 申請日'], given: 'g', when: 'w', then: 't', verify: 'manual', suggested: false },
              { id: 'ac2', code: 'AC-2', targets: [], given: 'g2', when: 'w2', then: 't2', verify: 'auto', suggested: true },
            ],
          },
        ],
      },
      ja,
    );
    const sheet = wb.getWorksheet('EXP_001')!;
    expect(sheet.getCell('H7').dataValidation).toMatchObject({ type: 'list', formulae: ['"OK,NG,保留,対象外"'] });
    expect(sheet.getCell('A8').value).toBe('AC-2\n未確定');
    expect(sheet.getCell('G8').value).toBe('自動');
    const summary = wb.getWorksheet(SUMMARY_SHEET)!;
    expect(summary.getCell('E6').value).toEqual({ formula: `COUNTIF('EXP_001'!$H$7:$H$8,"OK")` });
    expect(summary.getCell('G6').value).toEqual({ formula: `D6-COUNTA('EXP_001'!$H$7:$H$8)` });
  });

  it('file names keep the project name and drop characters a file system refuses', () => {
    expect(workbookFileName('経費: 精算/ABC', '画面設計書', new Date('2026-11-20T10:00:00'))).toBe('経費_ 精算_ABC_画面設計書_20261120.xlsx');
  });
});

describe('Excel deliverables: loading a project', () => {
  beforeEach(resetUnitTestDb);

  async function seed() {
    const project = await createTestProject({ name: '経費精算' });
    await prisma.project.update({ where: { id: project.id }, data: { languages: ['ja', 'vi'], primaryLanguage: 'ja' } });
    const screen = await createTestScreen(project.id, { screenId: 'EXP_001', name: '経費申請登録' });
    const shared = await createTestSharedSpec(project.id, { code: 'CS-07', name: 'Internal secret rule' });
    const section = await createTestSection(screen.id, { code: 'S1', name: { ja: '入力', vi: 'Nhập', en: 'Input' } });
    const design = await createTestDesign(screen.id);
    const anchored = await createTestNode(screen.id, { sectionId: section.id, designId: design.id, bbox: BBOX, anchorStatus: 'confirmed', badgeNumber: 1, itemName: { ja: '金額', vi: 'Số tiền' }, itemType: 'Textbox' });
    await createTestSpec(anchored.id, { required: true, max: '1000000', logic: { ja: `[@CS-07 Internal secret rule](spec:shared/${shared.id})に従う`, vi: 'Theo quy tắc', en: '' } });
    // Never anchored (a code-first screen has nothing to anchor to): still listed in the book.
    const loose = await createTestNode(screen.id, { badgeNumber: 2, itemName: { ja: '未配置', vi: 'Chưa đặt' } });
    await createTestSpec(loose.id, { logic: { ja: 'x', vi: 'x', en: '' } });
    const rule = await createTestNode(screen.id, { specScope: 'screen', status: 'draft', badgeNumber: 3, ruleNumber: 1, itemName: { ja: '重複警告', vi: 'Trùng' }, itemType: 'Other' });
    // Curated out of the spec: never listed.
    await createTestNode(screen.id, { include: false, badgeNumber: 4, itemName: { ja: '除外', vi: 'Loại' } });
    await createTestSpec(rule.id, { logic: { ja: '確認', vi: 'Hỏi', en: '' } });
    await prisma.acceptanceCriterion.create({
      data: {
        screenId: screen.id, number: 1, order: 0, status: 'suggested', verify: 'auto',
        given: `[@CS-07 Internal secret rule](spec:shared/${shared.id})`, when: '申請する', then: 'エラー',
        targets: { create: [{ nodeId: rule.id }, { nodeId: anchored.id }] },
      },
    });
    await prisma.screenFixture.create({ data: { screenId: screen.id, body: '申請者: 田中' } });
    return project;
  }

  it('spec book: every item of the spec (unanchored and draft too), rules with their code, logic per language with the shared spec hidden', async () => {
    const project = (await loadWorkbookProject((await seed()).id))!;
    const data = await loadSpecWorkbookData(project);
    const [screen] = data.screens;
    expect(screen!.items.map((i) => i.badge)).toEqual([1, 2]);
    expect(screen!.items.every((i) => i.externalKey === undefined)).toBe(true);
    expect(screen!.items[0]).toMatchObject({ sectionIndex: 0, required: true, max: '1000000', name: { ja: '金額', vi: 'Số tiền' } });
    expect(screen!.items[0]!.logic.ja).toBe(`${CUSTOMER_SHARED_REF_LABEL}に従う`);
    expect(JSON.stringify(data)).not.toContain('CS-07');
    expect(JSON.stringify(data)).not.toContain('Internal secret rule');
    expect(screen!.rules).toEqual([{ code: 'BR-1', name: { ja: '重複警告', vi: 'Trùng' }, logic: { ja: '確認', vi: 'Hỏi' } }]);
    // The test design's image is not on disk: left out, not fatal.
    expect(screen!.designs).toEqual([]);
  });

  it('test book: every criterion with its targets in code order, fixture, and the shared spec hidden', async () => {
    const project = (await loadWorkbookProject((await seed()).id))!;
    const data = await loadTestWorkbookData(project);
    const [screen] = data.screens;
    expect(screen!.fixture).toBe('申請者: 田中');
    expect(screen!.cases).toMatchObject([
      { code: 'AC-1', area: undefined, last: null, targets: ['#1 金額', 'BR-1 重複警告'], given: CUSTOMER_SHARED_REF_LABEL, when: '申請する', then: 'エラー', verify: 'auto', suggested: true },
    ]);
  });

  it('builds both books as real xlsx files', async () => {
    const project = await seed();
    const spec = await buildWorkbook(project.id, 'spec', new Date('2026-11-20T10:00:00'));
    const test = await buildWorkbook(project.id, 'test', new Date('2026-11-20T10:00:00'));
    expect(spec).toMatchObject({ fileName: '経費精算_画面設計書_20261120.xlsx', screens: 1, rows: 3 });
    expect(test).toMatchObject({ fileName: '経費精算_テスト仕様書_20261120.xlsx', screens: 1, rows: 1 });
    expect(XLSX.read(spec!.buffer, { type: 'buffer' }).SheetNames).toEqual([SCREEN_LIST_SHEET, 'EXP_001', HISTORY_SHEET]);
    expect(await buildWorkbook('missing', 'spec')).toBeNull();
  });
});
