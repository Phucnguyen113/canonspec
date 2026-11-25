// Checklist operations against the database: import records the aggregated AC results through the
// same path as the test-spec import (an older day never overwrites, the criterion is not marked
// edited), a dry run records nothing, export builds rows from the acceptance criteria; and the
// project brief.
import { beforeEach, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { prisma } from '@/lib/prisma';
import { checklistExportCore, checklistImportCore, checklistInspectCore } from '@/lib/checklist/server';
import { resolveProfile } from '@/lib/checklist/profile';
import { projectBriefCore } from '@/lib/project-brief';
import { createTestProject, createTestScreen, createTestSection, loc } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';
import { ADMIN_PROFILE, buildSyntheticChecklist } from './fixtures/synthetic-workbook';

async function seed() {
  const project = await createTestProject({ name: 'Shop' });
  const screens: Record<string, string> = {};
  for (const [code, count, version] of [['ORD_002', 5, 4], ['PRF_003', 5, 1], ['LG_001', 4, 0]] as const) {
    const s = await createTestScreen(project.id, { screenId: code });
    screens[code] = s.id;
    for (let n = 1; n <= count; n++) {
      await prisma.acceptanceCriterion.create({ data: { screenId: s.id, number: n, order: n, given: `g${n} [@Total](spec:node/x)`, when: `w${n}`, then: `t${n}` } });
    }
    if (version) await prisma.screenVersion.create({ data: { screenId: s.id, number: version, data: {}, fingerprint: 'f', source: 'web' } });
  }
  return { project, screens };
}

const file = async () => ({ buffer: await buildSyntheticChecklist(), fileName: 'release.xlsx' });
const profile = () => resolveProfile(ADMIN_PROFILE);

describe('checklist import (database)', () => {
  beforeEach(resetUnitTestDb);

  it('dry run reports and records nothing', async () => {
    const { project } = await seed();
    const r = await checklistImportCore(project.id, await file(), profile(), true);
    expect(r.recorded).toBeUndefined();
    expect(r.screens.find((s) => s.screenCode === 'ORD_002')!.specVersion).toBe(4);
    expect(await prisma.acceptanceCriterion.count({ where: { lastResult: { not: null } } })).toBe(0);
  });

  it('records each non-null AC result, keeps updatedAt, and is idempotent', async () => {
    const { project, screens } = await seed();
    const before = await prisma.acceptanceCriterion.findMany({ where: { screenId: screens.ORD_002 }, select: { number: true, updatedAt: true }, orderBy: { number: 'asc' } });
    const r = await checklistImportCore(project.id, await file(), profile(), false);
    expect(r.recorded!.updated.sort()).toEqual(['ORD_002 AC-1', 'ORD_002 AC-2', 'ORD_002 AC-3', 'ORD_002 AC-4', 'PRF_003 AC-1', 'PRF_003 AC-2', 'PRF_003 AC-4']);
    const ord = await prisma.acceptanceCriterion.findMany({ where: { screenId: screens.ORD_002 }, orderBy: { number: 'asc' } });
    expect(ord.map((a) => [a.number, a.lastResult, a.lastTester])).toEqual([
      [1, 'ok', 'Lan + AI'],
      [2, 'hold', 'AI'],
      [3, 'ng', 'Lan'],
      [4, 'ok', 'Lan'],
      [5, null, null],
    ]);
    expect(ord[2]!.lastNote).toBe('2 rows: 0 pass, 1 fail (VP-LOGIC-078)');
    expect(ord[0]!.lastTestedAt!.getDate()).toBe(12);
    expect(ord.map((a) => a.updatedAt.toISOString())).toEqual(before.map((a) => a.updatedAt.toISOString()));

    const again = await checklistImportCore(project.id, await file(), profile(), false);
    expect(again.recorded).toEqual({ updated: [], unchanged: 7, older: [] });
  });

  it('an older copy does not overwrite a newer result', async () => {
    const { project, screens } = await seed();
    await prisma.acceptanceCriterion.updateMany({ where: { screenId: screens.ORD_002, number: 1 }, data: { lastResult: 'ng', lastTestedAt: new Date(2026, 11, 1, 12) } });
    const r = await checklistImportCore(project.id, await file(), profile(), false);
    expect(r.recorded!.older).toEqual(['ORD_002 AC-1']);
    expect((await prisma.acceptanceCriterion.findFirst({ where: { screenId: screens.ORD_002, number: 1 } }))!.lastResult).toBe('ng');
  });

  it('another project\'s screens are not touched', async () => {
    await seed();
    const other = await createTestProject({ name: 'Other' });
    const r = await checklistImportCore(other.id, await file(), profile(), false);
    expect(r.screens).toEqual([]);
    expect(r.unmatchedSheets).toEqual(['ORD_002', 'PRF_003']);
    expect(await prisma.acceptanceCriterion.count({ where: { lastResult: { not: null } } })).toBe(0);
  });

  it('inspect with a profile resolves sheets to the project\'s screens', async () => {
    const { project } = await seed();
    const r = await checklistInspectCore(project.id, await file(), { profile: profile() });
    expect(r.profile!.sheets.map((s) => [s.name, s.screenCode])).toEqual([['ORD_002', 'ORD_002'], ['PRF_003', 'PRF_003']]);
  });
});

describe('checklist export from acceptance criteria (database)', () => {
  beforeEach(resetUnitTestDb);

  it('one row per AC: id <screen>-AC-<n>, area = section, Given / When / Then, stamp with the screen version', async () => {
    const { project, screens } = await seed();
    const section = await createTestSection(screens.ORD_002!, { name: loc('Search') });
    await prisma.acceptanceCriterion.updateMany({ where: { screenId: screens.ORD_002, number: 2 }, data: { sectionId: section.id, status: 'suggested' } });
    const built = await checklistExportCore(project.id, { profile: profile(), fromAc: { screens: ['ORD_002', 'NOPE'] } });
    expect(built.sheets).toEqual(['ORD_002']);
    expect(built.rows).toBe(5);
    expect(built.warnings).toEqual(['unknown screen codes: NOPE', '1 of these criteria are still suggested (not confirmed by a person)']);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(built.buffer as unknown as ArrayBuffer);
    const ws = wb.getWorksheet('ORD_002')!;
    const header = ws.getRow(1).values as unknown[];
    const col = (h: string) => header.indexOf(h);
    // The criterion in a section comes first (sections before criteria with none).
    const row2 = ws.getRow(2);
    expect(row2.getCell(col('ID')).value).toBe('ORD_002-AC-2');
    expect(row2.getCell(col('Big item')).value).toBe('Search');
    expect(row2.getCell(col('Pre-condition')).value).toBe('g2 Total');
    expect(row2.getCell(col('Check content')).value).toBe('w2');
    expect(row2.getCell(col('Expected')).value).toBe('t2');
    expect(row2.getCell(col('Notes')).value).toBe('Spec v4 · AC-2');
    expect(ws.getRow(3).getCell(col('ID')).value).toBe('ORD_002-AC-1');
  });

  it('rows from the agent; unknown screens warned', async () => {
    const { project } = await seed();
    const built = await checklistExportCore(project.id, { profile: profile(), rows: [{ screen: 'ZZZ_9', id: 'Z-1', steps: 's', expected: 'e' }] });
    expect(built.warnings).toContain('screen ZZZ_9 is not in this project: its rows carry no spec version');
  });

  it('needs exactly one of rows and fromAc', async () => {
    const { project } = await seed();
    await expect(checklistExportCore(project.id, { profile: profile() })).rejects.toThrow(/exactly one/);
  });
});

describe('project brief', () => {
  beforeEach(resetUnitTestDb);

  it('counts and names what is waiting; empty lines when nothing is', async () => {
    const empty = await createTestProject({ name: 'Empty' });
    expect((await projectBriefCore(empty.id)).lines).toEqual([]);

    const { project, screens } = await seed();
    await prisma.acceptanceCriterion.updateMany({ where: { screenId: screens.ORD_002, number: 3 }, data: { lastResult: 'ng' } });
    await prisma.acceptanceCriterion.updateMany({ where: { screenId: screens.PRF_003, number: 1 }, data: { lastResult: 'hold', status: 'suggested' } });
    await prisma.question.create({ data: { projectId: project.id, number: 1, body: { en: 'Max length?' } } });
    await prisma.question.create({ data: { projectId: project.id, number: 2, body: { en: 'Sort order?' }, status: 'answered' } });
    await prisma.screen.update({ where: { id: screens.LG_001 }, data: { status: 'review' } });
    const b = await projectBriefCore(project.id);
    expect(b).toMatchObject({ openQuestions: 1, answeredNotApplied: 1, ng: 1, hold: 1, untested: 12, staleAc: 0, suggestedAc: 1, screensInReview: 1, openChangeRequests: 0 });
    expect(b.lines).toEqual([
      'Questions waiting for the client: 1 (Q-1)',
      'Answered by the client, not applied to the spec yet: Q-2',
      'Failing tests (NG): ORD_002: AC-3',
      'Tests on hold: PRF_003: AC-1',
      'Criteria never tested: 12 of 14',
      'Criteria not confirmed by a person yet: PRF_003: AC-1',
      'Screens waiting for review: LG_001',
    ]);
  });
});
