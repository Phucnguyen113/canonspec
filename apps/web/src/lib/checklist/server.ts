// The database side of the checklist operations (contract C3): load the project's screens, their
// versions and acceptance criteria; record imported results through the same path as the
// test-spec import (recordAcResults); build rows from acceptance criteria for `fromAc`. Callers
// authorize first (viewer to read, editor to record).
import 'server-only';
import { acCode, locTextOrAny, stripRefMarkdown, type LocMap } from '@canonspec/shared';
import { prisma } from '@/lib/prisma';
import { recordAcResults, type ParsedResult } from '@/lib/ac/import-test-results';
import { applyProfile, inspectGrids, planImport, type ImportReport, type InspectReport, type ScreenInfo } from './analyze';
import { buildChecklist, type ExportRow } from './export';
import { readGrids } from './grid';
import { ChecklistError, type ResolvedProfile } from './profile';
import { applyChecklistUpdates, type ChecklistUpdate } from './update';

interface ProjectScreen extends ScreenInfo {
  id: string;
  acIds: Map<number, string>;
}

async function projectScreens(projectId: string): Promise<ProjectScreen[]> {
  const [screens, versions, acs] = await Promise.all([
    prisma.screen.findMany({ where: { projectId }, select: { id: true, screenId: true }, orderBy: { screenId: 'asc' } }),
    prisma.screenVersion.groupBy({ by: ['screenId'], where: { screen: { projectId } }, _max: { number: true } }),
    prisma.acceptanceCriterion.findMany({ where: { screen: { projectId } }, select: { id: true, number: true, screenId: true } }),
  ]);
  const version = new Map(versions.map((v) => [v.screenId, v._max.number ?? null]));
  return screens.map((s) => {
    const own = acs.filter((a) => a.screenId === s.id);
    return { id: s.id, code: s.screenId, version: version.get(s.id) ?? null, acNumbers: own.map((a) => a.number), acIds: new Map(own.map((a) => [a.number, a.id])) };
  });
}

export async function checklistInspectCore(projectId: string, file: { buffer: Buffer; fileName: string }, opts: { profile?: ResolvedProfile; sheet?: RegExp }): Promise<InspectReport> {
  const grids = await readGrids(file.buffer, file.fileName);
  const screens = opts.profile ? await projectScreens(projectId) : [];
  return inspectGrids(grids, { profile: opts.profile, sheet: opts.sheet, screenCodes: screens.map((s) => s.code) });
}

export interface ChecklistImportResult extends ImportReport {
  recorded?: { updated: string[]; unchanged: number; older: string[] };
}

export async function checklistImportCore(projectId: string, file: { buffer: Buffer; fileName: string }, profile: ResolvedProfile, dryRun: boolean): Promise<ChecklistImportResult> {
  const grids = await readGrids(file.buffer, file.fileName);
  const screens = await projectScreens(projectId);
  const { report, records } = planImport(applyProfile(grids, profile), screens, profile);
  if (dryRun) return report;
  const byCode = new Map(screens.map((s) => [s.code, s]));
  const results: ParsedResult[] = records.flatMap((r) => {
    const acId = byCode.get(r.screenCode)?.acIds.get(r.number);
    return acId ? [{ acId, result: r.result, testedAt: r.testedAt, tester: r.tester, bugId: r.bugId, note: r.note }] : [];
  });
  const recorded = await recordAcResults(projectId, results);
  return { ...report, recorded: { updated: recorded.updated, unchanged: recorded.unchanged, older: recorded.older } };
}

/** One row per acceptance criterion: id `<screen>-AC-<n>`, area = section name, precondition =
 * Given, steps = When, expected = Then. */
async function rowsFromAc(projectId: string, codes: string[] | undefined, warn: (w: string) => void): Promise<ExportRow[]> {
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { primaryLanguage: true } });
  const lang = project?.primaryLanguage ?? 'en';
  const screens = await prisma.screen.findMany({
    where: { projectId, ...(codes ? { screenId: { in: codes } } : {}) },
    select: {
      screenId: true,
      sections: { select: { id: true, name: true, order: true }, orderBy: [{ order: 'asc' }, { id: 'asc' }] },
      acceptanceCriteria: { select: { number: true, sectionId: true, order: true, given: true, when: true, then: true, status: true } },
    },
    orderBy: { screenId: 'asc' },
  });
  if (codes) {
    const found = new Set(screens.map((s) => s.screenId));
    const missing = codes.filter((c) => !found.has(c));
    if (missing.length) warn(`unknown screen codes: ${missing.join(', ')}`);
  }
  const rows: ExportRow[] = [];
  let suggested = 0;
  for (const s of screens) {
    const rank = new Map(s.sections.map((sec, i) => [sec.id, i]));
    const name = new Map(s.sections.map((sec) => [sec.id, locTextOrAny(sec.name as LocMap, lang)]));
    const key = (id: string | null) => (id !== null && rank.has(id) ? rank.get(id)! : Number.MAX_SAFE_INTEGER);
    const acs = [...s.acceptanceCriteria].sort((a, b) => key(a.sectionId) - key(b.sectionId) || a.order - b.order || a.number - b.number);
    for (const ac of acs) {
      if (ac.status === 'suggested') suggested += 1;
      rows.push({
        screen: s.screenId,
        id: `${s.screenId}-${acCode(ac.number)}`,
        ...(ac.sectionId && name.get(ac.sectionId) ? { area: name.get(ac.sectionId)! } : {}),
        precondition: stripRefMarkdown(ac.given),
        steps: stripRefMarkdown(ac.when),
        expected: stripRefMarkdown(ac.then),
        ac: [ac.number],
      });
    }
  }
  if (suggested) warn(`${suggested} of these criteria are still suggested (not confirmed by a person)`);
  if (!rows.length) throw new ChecklistError('These screens have no acceptance criteria to export.');
  return rows;
}

export interface ChecklistExportInput {
  profile: ResolvedProfile;
  rows?: ExportRow[];
  fromAc?: { screens?: string[] };
  template?: Buffer;
  templateSheet?: string;
  into?: boolean;
}

export async function checklistExportCore(projectId: string, input: ChecklistExportInput) {
  if (!!input.rows === !!input.fromAc) throw new ChecklistError('pass exactly one of rows or fromAc');
  const warnings: string[] = [];
  const warn = (w: string) => warnings.push(w);
  const rows = input.rows ?? (await rowsFromAc(projectId, input.fromAc?.screens, warn));
  const screens = await projectScreens(projectId);
  const built = await buildChecklist({
    profile: input.profile,
    rows,
    versions: new Map(screens.map((s) => [s.code, s.version])),
    knownScreens: new Set(screens.map((s) => s.code)),
    template: input.template,
    templateSheet: input.templateSheet,
    into: input.into,
  });
  return { ...built, warnings: [...warnings, ...built.warnings] };
}

export async function checklistUpdateCore(file: { buffer: Buffer; fileName: string }, profile: ResolvedProfile, updates: ChecklistUpdate[]) {
  return applyChecklistUpdates(file.buffer, file.fileName, profile, updates);
}
