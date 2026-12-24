// The Prisma/disk half of the Excel deliverables: reads a project into the plain shapes
// compose-spec-workbook.ts / compose-test-workbook.ts / compose-qa-workbook.ts lay out.
//
// The spec book is the working document a BrSE and the client review together, so its table
// lists every item in the spec (include=true), drafts and unanchored items too -- a code-first
// screen has no design to anchor to and would otherwise come out empty. Only the design images
// follow the HTML export's rule: numbers are drawn for the items anchored and confirmed there.
// Text goes through the customer ref labels, so a shared spec's code or name never reaches a file.
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { acCodeLabel, buildDesignOverlaySvg, changeRequestCode, itemCodeLabel, type DesignOverlayItem, type LocMap } from '@canonspec/shared';
import { prisma } from '@/lib/prisma';
import { buildBundle } from '@/lib/build-bundle';
import { designImagePath } from '@/lib/uploads-path';
import { customerRefs } from '@/lib/export/build-html';
import { customerRefLabel } from '@/lib/export/customer-ref-label';
import { specMarkdownToText } from '@/lib/export/render-flow-html';
import type { SpecWorkbookData, WorkbookDesign, WorkbookHistoryRow, WorkbookScreen } from './compose-spec-workbook';
import { TEST_RESULTS, type TestResult, type TestWorkbookData } from './compose-test-workbook';
import type { QaWorkbookData } from './compose-qa-workbook';
import { listQuestionsCore } from '@/lib/questions/core';
import { lastSpecChange, needsRetest, specChangedAfter } from '@/lib/ac/ac-read-core';

/** Long edge of a design image in the sheet, in pixels: wide enough to read, small enough to print. */
const IMAGE_MAX_WIDTH = 960;
const HISTORY_LIMIT = 1000;

export interface WorkbookProject {
  id: string;
  name: string;
  languages: string[];
  primaryLanguage: string;
}

export async function loadWorkbookProject(projectId: string): Promise<WorkbookProject | null> {
  return prisma.project.findUnique({ where: { id: projectId }, select: { id: true, name: true, languages: true, primaryLanguage: true } });
}

async function annotatedDesign(screenDbId: string, design: { id: string; label: string }, items: DesignOverlayItem[]): Promise<WorkbookDesign | null> {
  let raw: Buffer;
  try {
    raw = await readFile(designImagePath(screenDbId, design.id));
  } catch {
    return null; // a design whose image is missing on disk is left out, not fatal
  }
  const { data: resized, info } = await sharp(raw)
    .resize({ width: IMAGE_MAX_WIDTH, withoutEnlargement: true })
    .png()
    .toBuffer({ resolveWithObject: true });
  const png =
    items.length > 0
      ? await sharp(resized)
          .composite([{ input: Buffer.from(buildDesignOverlaySvg({ width: info.width, height: info.height, items })) }])
          .png()
          .toBuffer()
      : resized;
  return { label: design.label, png, width: info.width, height: info.height };
}

export async function loadSpecWorkbookData(project: WorkbookProject, now = new Date()): Promise<SpecWorkbookData> {
  const refs = await customerRefs(project.id, () => undefined);
  const screens = await prisma.screen.findMany({
    where: { projectId: project.id },
    orderBy: { screenId: 'asc' },
    select: {
      id: true,
      screenId: true,
      name: true,
      status: true,
      screenVersions: { orderBy: { number: 'desc' }, take: 1, select: { number: true, updatedAt: true } },
    },
  });
  const textIn = (lang: string) => {
    const labelFor = customerRefLabel(refs.graph, lang);
    return (markdown: string | undefined) => (markdown ? specMarkdownToText(markdown, labelFor) : '');
  };
  const converters = Object.fromEntries(project.languages.map((lang) => [lang, textIn(lang)]));
  const perLanguage = (loc: LocMap | undefined): Record<string, string> =>
    Object.fromEntries(project.languages.map((lang) => [lang, converters[lang]!((loc as Record<string, string> | undefined)?.[lang])]));
  const plainNames = (loc: unknown): Record<string, string> => {
    const map = (loc ?? {}) as Record<string, string>;
    return Object.fromEntries(project.languages.map((lang) => [lang, map[lang] ?? '']));
  };

  const out: WorkbookScreen[] = [];
  for (const screen of screens) {
    // The bundle only for the images: its nodes are the items anchored to a design and confirmed,
    // the ones a number can be drawn for. The table lists every item in the spec (below).
    const bundle = await buildBundle(screen.id, { lang: project.primaryLanguage, refs });
    const designs: WorkbookDesign[] = [];
    for (const design of bundle.designs) {
      const overlay = bundle.nodes.filter((n) => n.designId === design.id).map((n) => ({ badge: n.badge, ...(n.externalKey ? { label: n.externalKey } : {}), bbox: n.bbox }));
      const annotated = await annotatedDesign(screen.id, design, overlay);
      if (annotated) designs.push(annotated);
    }
    const [sections, nodes] = await Promise.all([
      prisma.section.findMany({ where: { screenId: screen.id }, orderBy: { order: 'asc' }, select: { id: true, code: true, name: true } }),
      prisma.node.findMany({
        where: { screenId: screen.id, include: true },
        orderBy: [{ badgeNumber: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          specScope: true,
          badgeNumber: true,
          ruleNumber: true,
          externalKey: true,
          sectionId: true,
          itemName: true,
          itemType: true,
          spec: { select: { required: true, min: true, max: true, default: true, formatPlaceholder: true, logic: true } },
        },
      }),
    ]);
    const sectionIndex = new Map(sections.map((s, i) => [s.id, i]));
    const latest = screen.screenVersions[0];
    out.push({
      code: screen.screenId,
      name: screen.name,
      status: screen.status,
      version: latest?.number ?? null,
      updatedAt: latest?.updatedAt ?? null,
      designs,
      sections: sections.map((s) => ({ code: s.code, name: plainNames(s.name) })),
      items: nodes
        .filter((node) => node.specScope !== 'screen')
        .map((node) => ({
          badge: node.badgeNumber,
          ...(node.externalKey ? { externalKey: node.externalKey } : {}),
          sectionIndex: node.sectionId != null ? (sectionIndex.get(node.sectionId) ?? null) : null,
          name: plainNames(node.itemName),
          type: node.itemType,
          required: node.spec?.required ?? false,
          min: node.spec?.min ?? undefined,
          max: node.spec?.max ?? undefined,
          default: node.spec?.default ?? undefined,
          format: node.spec?.formatPlaceholder ?? undefined,
          logic: perLanguage(node.spec?.logic as LocMap | undefined),
        })),
      rules: nodes
        .filter((node) => node.specScope === 'screen')
        .sort((a, b) => (a.ruleNumber ?? Number.MAX_SAFE_INTEGER) - (b.ruleNumber ?? Number.MAX_SAFE_INTEGER))
        .map((node) => ({
          code: itemCodeLabel({ specScope: 'screen', badge: node.badgeNumber, ruleNumber: node.ruleNumber, externalKey: node.externalKey }),
          name: plainNames(node.itemName),
          logic: perLanguage(node.spec?.logic as LocMap | undefined),
        })),
    });
  }

  const versions = await prisma.screenVersion.findMany({
    where: { screen: { projectId: project.id } },
    orderBy: [{ createdAt: 'desc' }, { number: 'desc' }],
    take: HISTORY_LIMIT,
    select: {
      number: true,
      createdAt: true,
      actorName: true,
      source: true,
      reason: true,
      screen: { select: { screenId: true, name: true } },
      changeRequest: { select: { number: true, title: true } },
    },
  });
  const history: WorkbookHistoryRow[] = versions.map((v) => ({
    date: v.createdAt,
    screenCode: v.screen.screenId,
    screenName: v.screen.name,
    version: v.number,
    author: v.actorName ?? '',
    reason: v.reason?.trim() || (v.changeRequest ? v.changeRequest.title : ''),
    changeRequest: v.changeRequest ? changeRequestCode(v.changeRequest.number) : undefined,
  }));

  return {
    projectName: project.name,
    languages: project.languages,
    primaryLanguage: project.primaryLanguage,
    exportedAt: now,
    screens: out,
    history,
  };
}

export async function loadTestWorkbookData(project: WorkbookProject, now = new Date()): Promise<TestWorkbookData> {
  const refs = await customerRefs(project.id, () => undefined);
  const lang = project.primaryLanguage;
  const labelFor = customerRefLabel(refs.graph, lang);
  const text = (markdown: string) => specMarkdownToText(markdown, labelFor);
  const screens = await prisma.screen.findMany({
    where: { projectId: project.id },
    orderBy: { screenId: 'asc' },
    select: {
      screenId: true,
      name: true,
      id: true,
      fixture: { select: { body: true } },
      acceptanceCriteria: {
        orderBy: [{ order: 'asc' }, { number: 'asc' }],
        select: {
          id: true,
          number: true,
          externalKey: true,
          updatedAt: true,
          given: true,
          when: true,
          then: true,
          verify: true,
          status: true,
          lastResult: true,
          lastTestedAt: true,
          lastTester: true,
          lastBugId: true,
          lastNote: true,
          section: { select: { name: true } },
          targets: { select: { node: { select: { id: true, specScope: true, badgeNumber: true, ruleNumber: true, externalKey: true, itemName: true } } } },
        },
      },
    },
  });
  const inLang = (loc: unknown): string => {
    const map = (loc ?? {}) as Record<string, string>;
    return map[lang] || Object.values(map).find((v) => v) || '';
  };
  const changes = new Map(await Promise.all(screens.map(async (s) => [s.id, await lastSpecChange(s.id)] as const)));
  return {
    projectName: project.name,
    exportedAt: now,
    screens: screens.map((s) => ({
      code: s.screenId,
      name: s.name,
      fixture: s.fixture?.body ?? null,
      cases: s.acceptanceCriteria.map((ac) => ({
        id: ac.id,
        code: acCodeLabel(ac),
        area: ac.section ? inLang(ac.section.name) : undefined,
        targets: ac.targets
          .map(({ node }) => `${itemCodeLabel({ specScope: node.specScope, badge: node.badgeNumber, ruleNumber: node.ruleNumber, externalKey: node.externalKey })} ${inLang(node.itemName)}`.trim())
          .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
        given: text(ac.given),
        when: text(ac.when),
        then: text(ac.then),
        verify: ac.verify === 'auto' ? 'auto' : 'manual',
        suggested: ac.status === 'suggested',
        specChanged: specChangedAfter(ac.updatedAt, ac.targets.map((t) => t.node.id), changes.get(s.id)!) !== null,
        last: (TEST_RESULTS as readonly string[]).includes(ac.lastResult ?? '')
          ? { result: ac.lastResult as TestResult, testedAt: ac.lastTestedAt, tester: ac.lastTester, bugId: ac.lastBugId, note: ac.lastNote }
          : null,
        retest: needsRetest(ac.lastTestedAt, ac.updatedAt, ac.targets.map((t) => t.node.id), changes.get(s.id)!),
      })),
    })),
  };
}

/** Every question of the project, oldest first. Internal wording (shared-spec codes) never appears
 * here: questions are free text the team wrote for the client. */
export async function loadQaWorkbookData(project: WorkbookProject, now = new Date(), openOnly = false): Promise<QaWorkbookData> {
  const lang = project.primaryLanguage;
  const pick = (loc: LocMap) => (loc as Record<string, string>)[lang] || Object.values(loc as Record<string, string>).find((v) => v) || '';
  const questions = await listQuestionsCore(project.id, openOnly ? { status: 'open' } : {});
  return {
    projectName: project.name,
    languages: project.languages,
    primaryLanguage: project.primaryLanguage,
    exportedAt: now,
    rows: questions.map((q) => ({
      // The code the Q&A page shows (the key of an imported question, else Q-n); the answer import
      // reads it back with resolveQuestionCode.
      code: q.code,
      screenCode: q.screen?.code ?? null,
      screenName: q.screen?.name ?? null,
      item: q.item ? `${q.item.code} ${pick(q.item.name)}`.trim() : null,
      priority: q.priority,
      status: q.status,
      askedAt: q.createdAt,
      question: Object.fromEntries(project.languages.map((l) => [l, (q.body as Record<string, string>)[l] ?? ''])),
      answer: pick(q.answer),
      answeredBy: q.answeredBy,
      answeredAt: q.answeredAt,
      resolution: q.resolution,
    })),
  };
}
