// QA results round trip (テスト仕様書): export, QA fills results (adding a column, odd wording),
// import stores the latest result per criterion; the next export starts from them.
import { beforeEach, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { prisma } from '@/lib/prisma';
import { buildWorkbook } from '@/lib/export/excel/build-workbook';
import { importTestResultsCore, parseTestWorkbook, TestImportError } from '@/lib/ac/import-test-results';
import { acSummaryForScreen, listAcCore, needsRetest } from '@/lib/ac/ac-read-core';
import { workbookLabels } from '@/lib/export/excel/labels';
import { createTestProject, createTestScreen } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

async function seed() {
  const project = await createTestProject({ name: 'P' });
  await prisma.project.update({ where: { id: project.id }, data: { languages: ['ja', 'vi'], primaryLanguage: 'ja' } });
  const screen = await createTestScreen(project.id, { screenId: 'EXP_001', name: '申請' });
  for (const number of [1, 2, 3]) {
    await prisma.acceptanceCriterion.create({ data: { screenId: screen.id, number, order: number, given: `g${number}`, when: 'w', then: 't' } });
  }
  return { project, screen };
}

async function qaFills(buffer: Buffer, results: Record<string, [string, string?, string?]>, testedOn = new Date(2026, 10, 27)): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  const ws = wb.getWorksheet('EXP_001')!;
  ws.spliceColumns(2, 0, []);
  const keys = ws.getRow(5).values as unknown[];
  const c = (k: string) => keys.indexOf(k);
  for (let r = 7; r <= ws.rowCount; r++) {
    const code = String(ws.getRow(r).getCell(c('tc:no')).value ?? '').split('\n')[0]!;
    const v = results[code];
    if (!v) continue;
    ws.getRow(r).getCell(c('tc:result')).value = v[0];
    if (v[1]) ws.getRow(r).getCell(c('tc:bug')).value = v[1];
    if (v[2]) ws.getRow(r).getCell(c('tc:tester')).value = v[2];
    ws.getRow(r).getCell(c('tc:testedOn')).value = testedOn;
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe('QA results import', () => {
  beforeEach(resetUnitTestDb);

  it('stores the latest result per criterion, reports unreadable results, and is idempotent', async () => {
    const { project, screen } = await seed();
    const book = (await buildWorkbook(project.id, 'test'))!.buffer;
    const filled = await qaFills(book, { 'AC-1': ['OK', undefined, '山田'], 'AC-2': ['ng', 'BUG-12', '山田'], 'AC-3': ['maybe'] });

    const first = await importTestResultsCore(project.id, filled);
    expect(first).toMatchObject({ updated: ['EXP_001 AC-1', 'EXP_001 AC-2'], unchanged: 0, unknown: 0, totals: { ok: 1, ng: 1, hold: 0, na: 0 } });
    expect(first.invalid).toEqual(['EXP_001 AC-3: "maybe"']);
    expect((await importTestResultsCore(project.id, filled)).unchanged).toBe(2);

    const list = await listAcCore(screen.id);
    expect(list.items.map((i) => [i.code, i.lastResult?.result ?? null, i.lastResult?.bugId ?? null, i.lastResult?.tester ?? null])).toEqual([
      ['AC-1', 'ok', null, '山田'],
      ['AC-2', 'ng', 'BUG-12', '山田'],
      ['AC-3', null, null, null],
    ]);
    expect((await acSummaryForScreen(screen.id)).failing.map((f) => f.code)).toEqual(['AC-2']);

    // Another project's import cannot touch these rows.
    const other = await createTestProject();
    expect((await importTestResultsCore(other.id, filled)).unknown).toBe(2);
  });

  it('the next export starts from the recorded results', async () => {
    const { project } = await seed();
    const filled = await qaFills((await buildWorkbook(project.id, 'test'))!.buffer, { 'AC-2': ['保留'] });
    await importTestResultsCore(project.id, filled);
    const again = (await buildWorkbook(project.id, 'test'))!.buffer;
    expect(parseTestWorkbook(again).results.map((r) => r.result)).toEqual(['hold']);
  });

  it('an older copy of the workbook does not overwrite a newer result', async () => {
    const { project, screen } = await seed();
    const book = (await buildWorkbook(project.id, 'test'))!.buffer;
    await importTestResultsCore(project.id, await qaFills(book, { 'AC-1': ['OK'], 'AC-2': ['OK'] }, new Date(2026, 10, 27)));
    // QA's colleague sends the copy they filled in two days earlier, after the newer one was imported.
    const stale = await qaFills(book, { 'AC-1': ['NG', 'BUG-1'], 'AC-3': ['NG', 'BUG-2'] }, new Date(2026, 10, 25));
    const r = await importTestResultsCore(project.id, stale);
    expect(r).toMatchObject({ updated: ['EXP_001 AC-3'], older: ['EXP_001 AC-1'], totals: { ok: 1, ng: 1, hold: 0, na: 0 } });
    const list = await listAcCore(screen.id);
    expect(list.items.map((i) => [i.code, i.lastResult?.result ?? null])).toEqual([
      ['AC-1', 'ok'],
      ['AC-2', 'ok'],
      ['AC-3', 'ng'],
    ]);
    // The same day again is a correction, not an older run.
    expect((await importTestResultsCore(project.id, await qaFills(book, { 'AC-1': ['NG', 'BUG-3'] }, new Date(2026, 10, 27)))).updated).toEqual(['EXP_001 AC-1']);
  });

  it('a case whose criterion changed after its last run comes back empty, the old result in the note', async () => {
    const { project, screen } = await seed();
    // Tested today (the criteria were written today too); AC-1 is edited two days later.
    // (ExcelJS writes a Date as UTC; noon keeps the calendar day in any time zone, as QA's typed dates do.)
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
    await importTestResultsCore(project.id, await qaFills((await buildWorkbook(project.id, 'test'))!.buffer, { 'AC-1': ['NG', 'BUG-7', '山田'], 'AC-2': ['OK'] }, today));
    const ac1 = await prisma.acceptanceCriterion.findFirstOrThrow({ where: { screenId: screen.id, number: 1 } });
    await prisma.acceptanceCriterion.update({ where: { id: ac1.id }, data: { then: 't2', updatedAt: new Date(today.getTime() + 2 * 86_400_000) } });

    const again = (await buildWorkbook(project.id, 'test'))!.buffer;
    // Only AC-2 still carries a result; AC-1 is to run again.
    expect(parseTestWorkbook(again).results.map((r) => r.result)).toEqual(['ok']);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(again as unknown as ArrayBuffer);
    const ws = wb.getWorksheet('EXP_001')!;
    const keys = ws.getRow(5).values as unknown[];
    const row = ws.getRow(7);
    const labels = workbookLabels('ja');
    expect(String(row.getCell(keys.indexOf('tc:no')).value)).toBe(`AC-1\n${labels.retest}`);
    expect(row.getCell(keys.indexOf('tc:result')).value ?? null).toBeNull();
    const p = (n: number) => String(n).padStart(2, '0');
    const day = `${today.getFullYear()}/${p(today.getMonth() + 1)}/${p(today.getDate())}`;
    expect(String(row.getCell(keys.indexOf('tc:note')).value)).toBe(`${labels.previous}: NG / ${day} / 山田 / BUG-7`);
  });

  it('refuses a workbook without the test sheet keys', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('x').getCell('A1').value = 'y';
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());
    expect(() => parseTestWorkbook(buffer)).toThrow(TestImportError);
  });
});

describe('criteria written before a spec change', () => {
  beforeEach(resetUnitTestDb);

  it('flags a criterion whose target changed after it; importing results does not hide it; editing it clears it', async () => {
    const { project, screen } = await seed();
    const user = await prisma.user.create({ data: { name: 'u' } });
    const node = await prisma.node.create({ data: { screenId: screen.id, itemName: { ja: '金額' }, itemType: 'Textbox', badgeNumber: 3, zOrder: 1 } });
    const ac = await prisma.acceptanceCriterion.findFirstOrThrow({ where: { screenId: screen.id, number: 1 } });
    await prisma.acceptanceCriterionTarget.create({ data: { acId: ac.id, nodeId: node.id } });
    const written = await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: ac.id } });
    await prisma.specRevision.create({ data: { nodeId: node.id, actorId: user.id, data: {}, createdAt: new Date(written.updatedAt.getTime() + 60_000) } });

    expect((await listAcCore(screen.id)).items.find((i) => i.code === 'AC-1')!.specChangedAt).not.toBeNull();
    expect((await acSummaryForScreen(screen.id)).stale.map((s) => s.code)).toEqual(['AC-1']);

    const filled = await qaFills((await buildWorkbook(project.id, 'test'))!.buffer, { 'AC-1': ['OK'] });
    expect(parseTestWorkbook(filled).results).toHaveLength(1);
    await importTestResultsCore(project.id, filled);
    const after = await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: ac.id } });
    expect(after.updatedAt.getTime()).toBe(written.updatedAt.getTime());
    expect((await acSummaryForScreen(screen.id)).stale.map((s) => s.code)).toEqual(['AC-1']);

    await prisma.acceptanceCriterion.update({ where: { id: ac.id }, data: { then: 't (updated)', updatedAt: new Date(written.updatedAt.getTime() + 120_000) } });
    expect((await acSummaryForScreen(screen.id)).stale).toEqual([]);
  });
});

describe('needsRetest', () => {
  const tested = new Date(2026, 10, 20, 12);
  const changes = new Map([['n1', new Date(2026, 10, 21, 0, 0)]]);
  it('counts changes from the day after the run, of the criterion or of a target', () => {
    expect(needsRetest(null, new Date(2030, 0, 1), [], new Map())).toBe(false);
    expect(needsRetest(tested, new Date(2026, 10, 20, 23, 59), [], new Map())).toBe(false);
    expect(needsRetest(tested, new Date(2026, 10, 21, 8), [], new Map())).toBe(true);
    expect(needsRetest(tested, new Date(2026, 10, 1), ['n1'], changes)).toBe(true);
    expect(needsRetest(tested, new Date(2026, 10, 1), ['n2'], changes)).toBe(false);
  });
});
