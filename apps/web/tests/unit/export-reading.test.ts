// The reading export (plan part 4 Task 7): opt-in, it carries `SpecBundle.reading` (cards, sources,
// questions) and opens in Đọc; without the option the customer file is what it always was.
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const sessionRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  getOptionalSession: async () => sessionRef.current,
}));

// next-intl's server half only runs inside Next: the download route gets each key back as its text.
vi.mock('next-intl/server', () => ({ getTranslations: async () => Object.assign((key: string) => key, { raw: (key: string) => key }) }));

const { prisma } = await import('@/lib/prisma');
const { buildExportHtml, customerRefs } = await import('@/lib/export/build-html');
const { loadExportAcSection } = await import('@/lib/export/acceptance-criteria');
const { buildProjectZipStream, preflightProjectExport } = await import('@/lib/export/build-project-zip');
const { writeReadingScreenCore } = await import('@/lib/reading/write-screen');
const screenExport = await import('@/app/[locale]/projects/[projectId]/screens/[screenId]/export/download/route');
const projectExport = await import('@/app/[locale]/projects/[projectId]/export/download/route');
const { base, atCommit, run, C1 } = await import('./reading/screen-fixture');
const { actorFor, createTestNode, createTestProject, createTestScreen, createTestSharedSpec, createTestUser, loc } = await import('./support/fixtures');
const { resetUnitTestDb } = await import('./support/reset-db');
const { toScreenSlug } = await import('@/lib/export/screen-slug');
const { hasSourcePieces } = await import('@/lib/reading/status');

let uploads: string;
beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-export-reading-'));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});

let user: Awaited<ReturnType<typeof createTestUser>>;
let projectId: string;
beforeEach(async () => {
  await resetUnitTestDb();
  user = await createTestUser();
  projectId = (await createTestProject()).id;
});

const QUESTION = 'Invented question about the keyword box?';
const PIECE = 'source of data:B1';
const AC_LABELS = { heading: 'Acceptance criteria', given: 'Given', when: 'When', then: 'Then', targets: 'Checks' };
const AC_SECTION = 'class="sv-export-ac"';

/** sc1 imported and written through the reading core, with an AC that links a shared spec. */
async function readingScreen() {
  const b = await base({ questions: [{ key: 'sc1/Q1', body: QUESTION, priority: 'high', status: 'open', itemKey: 'B1' }] });
  const screenDbId = (await run(user, projectId, atCommit(b, C1))).screenDbId;
  const written = await writeReadingScreenCore(actorFor(user), {
    projectId,
    screen: 'sc1',
    items: [{ key: 'B1', name: { vi: 'Ô từ khoá' }, type: 'Textbox', logic: 'Nhập từ khoá.', sources: ['item:B1', 'data:B1'] }],
  });
  if (!written.success) throw new Error(written.error);
  const shared = await createTestSharedSpec(projectId, { code: 'CS-07', name: 'Internal secret rule' });
  await prisma.acceptanceCriterion.create({
    data: { screenId: screenDbId, number: 9, order: 9, externalKey: 'AC-9', given: `per [@CS-07 Internal secret rule](spec:shared/${shared.id})`, when: 'w', then: 't' },
  });
  return screenDbId;
}

/** The download's inputs: customer refs and the separate AC section. */
async function exportInputs(screenId: string) {
  const refs = await customerRefs(projectId, () => undefined);
  const acceptanceCriteria = (await loadExportAcSection(screenId, refs, 'vi', AC_LABELS))!;
  return { refs, extras: { acceptanceCriteria } };
}

describe('reading export', () => {
  it('reading export holds the block', async () => {
    const screenId = await readingScreen();
    const { refs, extras } = await exportInputs(screenId);
    const { html } = await buildExportHtml(screenId, 'vi', undefined, refs, extras, { reading: true });

    expect(html).toContain('"mode":"table"');
    for (const key of ['A1', 'B1']) expect(html).toContain(`"key":"${key}"`);
    expect(html).toContain(PIECE);
    expect(html).toContain(QUESTION);
    expect(html).toContain('AC-9');
    // The ACs are in the cards.
    expect(html).not.toContain(AC_SECTION);
    // Customer refs stay: no shared spec code or name in the file.
    expect(html).not.toContain('Internal secret rule');
    expect(html).not.toContain('CS-07');
  });

  it('customer export has no reading', async () => {
    const screenId = await readingScreen();
    const { refs, extras } = await exportInputs(screenId);
    const plain = await buildExportHtml(screenId, 'vi', undefined, refs, extras);
    const off = await buildExportHtml(screenId, 'vi', undefined, refs, extras, { reading: false });

    expect(off.html).toBe(plain.html);
    expect(plain.html).not.toContain('"reading"');
    expect(plain.html).not.toContain(QUESTION);
    expect(plain.html).not.toContain(PIECE);
    expect(plain.html).toContain('"mode":"explore"');
    expect(plain.html).toContain(AC_SECTION);
  });

  it('a screen with no source layer exported with reading: true has no reading and keeps its AC section', async () => {
    const screen = await createTestScreen(projectId);
    await createTestNode(screen.id, { badgeNumber: 1, itemName: loc('Email') });
    await prisma.acceptanceCriterion.create({ data: { screenId: screen.id, number: 1, order: 1, given: 'g1', when: 'w1', then: 't1' } });
    const { refs, extras } = await exportInputs(screen.id);
    const { html } = await buildExportHtml(screen.id, 'vi', undefined, refs, extras, { reading: true });

    expect(html).not.toContain('"reading"');
    expect(html).toContain('"mode":"explore"');
    expect(html).toContain(AC_SECTION);
  });

  it('?reading=1 on the screen download', async () => {
    const screenId = await readingScreen();
    sessionRef.current = actorFor(user);
    const download = async (query: string) => {
      const res = await screenExport.GET(new Request(`http://x/dl${query}`), { params: Promise.resolve({ locale: 'vi', projectId, screenId }) });
      expect(res.status).toBe(200);
      return res.text();
    };
    expect(await download('?reading=1')).toContain('"mode":"table"');
    expect(await download('')).not.toContain('"reading"');
  });

  it('the screen export page offers the dev/QA copy only for a screen with source pieces', async () => {
    await readingScreen();
    const other = await createTestScreen(projectId);
    expect(await hasSourcePieces(prisma, projectId, 'sc1')).toBe(true);
    // The project has a sync, but this screen has nothing in it: its export would be the customer file.
    expect(await hasSourcePieces(prisma, projectId, other.screenId)).toBe(false);
  });

  it('the dev/QA copy is named apart from the customer file (screen and project downloads)', async () => {
    const screenId = await readingScreen();
    sessionRef.current = actorFor(user);
    const disposition = (res: Response) => res.headers.get('Content-Disposition');
    const screenAt = (query: string) => screenExport.GET(new Request(`http://x/dl${query}`), { params: Promise.resolve({ locale: 'vi', projectId, screenId }) });
    expect(disposition(await screenAt('?reading=1'))).toBe('attachment; filename="sc1-devqa.html"');
    expect(disposition(await screenAt(''))).toBe('attachment; filename="sc1.html"');

    const projectAt = (query: string) => projectExport.GET(new Request(`http://x/dl${query}`), { params: Promise.resolve({ locale: 'vi', projectId }) });
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const slug = toScreenSlug(project.name);
    const devqa = await projectAt('?reading=1');
    await devqa.arrayBuffer();
    expect(devqa.status).toBe(200);
    expect(disposition(devqa)).toMatch(new RegExp(`^attachment; filename="${slug}-spec-devqa-\\d{4}-\\d{2}-\\d{2}\\.zip"$`, 'i'));
    const customer = await projectAt('');
    await customer.arrayBuffer();
    expect(disposition(customer)).toMatch(new RegExp(`^attachment; filename="${slug}-spec-\\d{4}-\\d{2}-\\d{2}\\.zip"$`, 'i'));
  });

  it('the project zip applies it to every screen', async () => {
    await readingScreen();
    const preflight = (await preflightProjectExport(projectId))!;
    const names = <K extends string>(...keys: K[]) => Object.fromEntries(keys.map((k) => [k, k])) as unknown as Record<K, string>;
    const labels = {
      index: names('heading', 'exportedAt', 'screenCount', 'colScreenId', 'colName', 'colStatus', 'colItems', 'skippedHeading', 'skippedBuildFailed', 'emptyState', 'offlineNote', 'overview', 'actors', 'flows', 'flowColCode', 'flowColName', 'flowColPurpose', 'flowColActors', 'flowColStatus'),
      flow: names('stepN', 'external', 'broken', 'backToIndex', 'purpose'),
      nav: names('indexLabel', 'position', 'inFlows', 'changeRequestBanner'),
      acceptanceCriteria: AC_LABELS,
    };
    const screenPage = async (options?: { reading?: boolean }) => {
      const buf = new Uint8Array(await new Response(buildProjectZipStream(preflight, 'vi', labels, '2026-12-23', options)).arrayBuffer());
      const pages = Object.entries(unzipSync(buf)).filter(([n]) => n.startsWith('screens/'));
      expect(pages).toHaveLength(1);
      return strFromU8(pages[0][1]);
    };
    const reading = await screenPage({ reading: true });
    expect(reading).toContain('"mode":"table"');
    expect(reading).not.toContain(AC_SECTION);
    const plain = await screenPage();
    expect(plain).not.toContain('"reading"');
    expect(plain).toContain(AC_SECTION);
  });
});
