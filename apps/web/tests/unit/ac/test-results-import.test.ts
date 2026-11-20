// QA results round trip (テスト仕様書): export, QA fills results (adding a column, odd wording),
// import stores the latest result per criterion; the next export starts from them.
import { beforeEach, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { prisma } from '@/lib/prisma';
import { buildWorkbook } from '@/lib/export/excel/build-workbook';
import { importTestResultsCore, parseTestWorkbook, TestImportError } from '@/lib/ac/import-test-results';
import { acSummaryForScreen, listAcCore } from '@/lib/ac/ac-read-core';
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

async function qaFills(buffer: Buffer, results: Record<string, [string, string?, string?]>): Promise<Buffer> {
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
    ws.getRow(r).getCell(c('tc:testedOn')).value = new Date(2026, 10, 27);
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
