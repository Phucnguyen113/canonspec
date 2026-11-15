// Restoring one html design to an older revision (design-history spec §4).
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HtmlRawElement, HtmlRect } from '@screen-spec/shared';

const actorRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  requireSession: async () => actorRef.current!,
  getOptionalSession: async () => actorRef.current,
}));

const { prisma } = await import('@/lib/prisma');
const { createDesignsFromHtml, replaceDesignsFromHtml, IngestError } = await import('@/lib/design-ingest');
const { restoreDesignRevision } = await import('@/lib/design-history/restore');
const { HTML_DEVICE_SCALE } = await import('@/lib/design-ingest/html/limits');
const { designImagePath, designRevisionImagePath } = await import('@/lib/uploads');
const { actorFor, createTestNode, createTestProject, createTestScreen, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

type RenderFn = NonNullable<NonNullable<Parameters<typeof createDesignsFromHtml>[1]>['render']>;

let uploads: string;
let userId: string;

beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-design-rev-restore-'));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});
beforeEach(async () => {
  await resetUnitTestDb();
  specIds.clear();
  const user = await createTestUser({ role: 'admin' });
  userId = user.id;
  actorRef.current = actorFor(user);
});

const actor = () => ({ userId, via: 'ui' as const });
const file = (sections: string[], salt = '') =>
  Buffer.from(`<!doctype html><body>${sections.map((s) => `<section data-design="${s}"><p>${s}</p></section>`).join('')}<!--${salt}--></body>`);
const revisionsOf = (designId: string) => prisma.designRevision.findMany({ where: { designId }, orderBy: { number: 'asc' } });

/** Button text -> data-spec-id the fake renderer reports for it. */
const specIds = new Map<string, string>();

function element(at: number, text: string, rect: HtmlRect): HtmlRawElement {
  return {
    path: String(at),
    tag: 'button',
    role: null,
    inputType: null,
    hasHref: false,
    directText: text,
    fullText: text,
    placeholder: null,
    value: null,
    specId: specIds.get(text) ?? null,
    ariaLabel: null,
    specName: null,
    specType: null,
    rect: { x: 10, y: rect.y + 10 + at * 40, w: 120, h: 30 },
    visible: true,
    ignored: false,
    docOrder: at,
  };
}

/** Per section label: its button texts. `height` (CSS px) and `background` change the PNG. */
function fakeRender(bySection: Record<string, string[]>, opts: { height?: number; background?: string } = {}) {
  const requested: { index: number | null; label: string }[][] = [];
  const render: RenderFn = async (_html, requests) => {
    requested.push(requests.map((r) => ({ index: r.index, label: r.label })));
    const h = opts.height ?? 300;
    return Promise.all(
      requests.map(async (request, at) => {
        const rect: HtmlRect = { x: 0, y: at * h, w: request.width, h };
        const png = await sharp({ create: { width: rect.w * HTML_DEVICE_SCALE, height: h * HTML_DEVICE_SCALE, channels: 3, background: opts.background ?? '#fff' } })
          .png()
          .toBuffer();
        return { index: request.index, label: request.label, png, rect, elements: (bySection[request.label] ?? []).map((text, i) => element(i, text, rect)) };
      }),
    );
  };
  return { render, requested };
}

async function setup() {
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  return { project, screen };
}

async function createHtml(screenId: string, html: Buffer, bySection: Record<string, string[]>) {
  return createDesignsFromHtml({ actor: actor(), target: { kind: 'existing', screenId }, html, fileName: null, width: 390, sectionIndexes: null }, fakeRender(bySection));
}

function replace(screenId: string, html: Buffer, bySection: Record<string, string[]>, extra: { note?: string; dryRun?: boolean; height?: number; background?: string } = {}) {
  const fake = fakeRender(bySection, { height: extra.height, background: extra.background });
  const promise = replaceDesignsFromHtml(
    { actor: actor(), screenId, html, fileName: null, width: 390, sectionIndexes: null, note: extra.note, dryRun: extra.dryRun },
    { render: fake.render },
  );
  return promise;
}

/** A design made before design history: its revisions (and their images) are gone. */
async function makeLegacy(screenId: string, designId: string) {
  const revisions = await prisma.designRevision.findMany({ where: { designId } });
  await prisma.designRevision.deleteMany({ where: { designId } });
  for (const r of revisions) await rm(designRevisionImagePath(screenId, r.id), { force: true });
}

function restore(designId: string, number: number, bySection: Record<string, string[]>, extra: { dryRun?: boolean; expectedSourceHash?: string } = {}) {
  const fake = fakeRender(bySection);
  const promise = restoreDesignRevision({ actor: actor(), designId, number, dryRun: extra.dryRun, expectedSourceHash: extra.expectedSourceHash }, { render: fake.render });
  return Object.assign(promise, { requested: fake.requested });
}

/** Home and Cart from one file (v1); Home replaced with a taller v2 file that has no Cart. */
async function twoVersions() {
  const { screen } = await setup();
  const created = await createHtml(screen.id, file(['Home', 'Cart']), { Home: ['Go'], Cart: ['Pay'] });
  const [home, cart] = created.designs;
  await replace(screen.id, file(['Home'], 'v2'), { Home: ['Go', 'More'] }, { height: 400 });
  return { screen, home, cart };
}

describe('restore', () => {
  it('restore re-renders only the revision\'s section into this design', async () => {
    const { screen, home } = await twoVersions();
    const v1Hash = (await revisionsOf(home.id))[0].sourceHash;

    const pending = restore(home.id, 1, { Home: ['Go'], Cart: ['Pay'] });
    const r = await pending;

    expect(pending.requested).toEqual([[{ index: 0, label: 'Home' }]]);
    expect(r.revertedFrom).toBe(1);
    expect(r.designs).toMatchObject([{ id: home.id, label: 'Home', action: 'replaced', width: 780, height: 600, candidateCount: 1 }]);
    const row = await prisma.design.findUniqueOrThrow({ where: { id: home.id } });
    expect(row).toMatchObject({ width: 780, height: 600, sourceHash: v1Hash });
    const revisions = await revisionsOf(home.id);
    expect(revisions.map((x) => [x.number, x.kind, x.revertedFrom])).toEqual([
      [1, 'created', null],
      [2, 'replaced', null],
      [3, 'reverted', 1],
    ]);
    expect(revisions[2]).toMatchObject({ sectionLabel: 'Home', renderWidth: 390, sourceHash: v1Hash });
    expect(await prisma.design.count({ where: { screenId: screen.id } })).toBe(2);
  });

  it('restore leaves sibling designs untouched', async () => {
    const { screen, home, cart } = await twoVersions();
    const cartPng = await readFile(designImagePath(screen.id, cart.id));
    const cartRevisions = await revisionsOf(cart.id);

    await restore(home.id, 1, { Home: ['Go'], Cart: ['Pay'] });

    expect((await readFile(designImagePath(screen.id, cart.id))).equals(cartPng)).toBe(true);
    expect(await revisionsOf(cart.id)).toEqual(cartRevisions);
  });

  it('restore keeps confirmed anchors per rule B', async () => {
    const { screen } = await setup();
    const node = await createTestNode(screen.id);
    specIds.set('Pay', node.id);
    const [home] = (await createHtml(screen.id, file(['Home']), { Home: ['Pay'] })).designs;
    await prisma.node.update({ where: { id: node.id }, data: { anchorStatus: 'confirmed', anchorConfirmedVia: 'human' } });
    await replace(screen.id, file(['Home'], 'v2'), { Home: ['Pay', 'More'] }, { height: 400 });

    const r = await restore(home.id, 1, { Home: ['Pay'] });

    expect(r.reconcile[0].kept).toEqual([node.id]);
    expect(await prisma.node.findUniqueOrThrow({ where: { id: node.id } })).toMatchObject({
      anchorStatus: 'confirmed',
      anchorConfirmedVia: 'human',
      designId: home.id,
      figmaNodeId: `html:node:${node.id}`,
    });
  });

  it('restore of a backfill revision is refused', async () => {
    const { screen, home } = await twoVersions();
    await makeLegacy(screen.id, home.id);
    await prisma.designRevision.create({
      data: { designId: home.id, screenId: screen.id, label: 'Home', number: 1, kind: 'created', via: 'backfill', width: 780, height: 600, imageHash: 'x', pool: [] },
    });
    await prisma.designRevision.create({
      data: { designId: home.id, screenId: screen.id, label: 'Home', number: 2, kind: 'replaced', via: 'ui', width: 780, height: 800, imageHash: 'y', pool: [] },
    });

    await expect(restore(home.id, 1, { Home: ['Go'] })).rejects.toMatchObject({
      code: 'revision_not_restorable',
      message: 'This version was recorded before history kept its render settings; it can be compared but not restored.',
    });
  });

  it('restore of the current version, an unknown version, or a non-html design is refused', async () => {
    const { home } = await twoVersions();
    await expect(restore(home.id, 2, { Home: ['Go'] })).rejects.toMatchObject({ code: 'revision_is_current' });
    await expect(restore(home.id, 9, { Home: ['Go'] })).rejects.toMatchObject({ code: 'revision_not_found' });
    await prisma.design.update({ where: { id: home.id }, data: { source: 'image' } });
    await expect(restore(home.id, 1, { Home: ['Go'] })).rejects.toMatchObject({ code: 'not_html' });
  });

  it('restore of a version with the same content as the newest is refused', async () => {
    const { screen } = await setup();
    const [home] = (await createHtml(screen.id, file(['Home']), { Home: ['Go'] })).designs;
    await replace(screen.id, file(['Home'], 'v2'), { Home: ['Go', 'More'] }, { height: 400 });
    await replace(screen.id, file(['Home'], 'v3'), { Home: ['Go'] });
    expect((await revisionsOf(home.id)).map((r) => r.number)).toEqual([1, 2, 3]);

    await expect(restore(home.id, 1, { Home: ['Go'] })).rejects.toMatchObject({
      code: 'revision_is_current',
      message: 'This design already looks like version 1.',
    });
    expect(await revisionsOf(home.id)).toHaveLength(3);
  });

  it('restore without the stored file is refused', async () => {
    const { screen, home } = await twoVersions();
    const [first] = await revisionsOf(home.id);
    await rm(path.join(uploads, screen.id, 'html', `${first.sourceHash}.html`));
    await expect(restore(home.id, 1, { Home: ['Go'] })).rejects.toMatchObject({ code: 'source_missing' });
  });

  it('restore of a stored file that no longer passes the checks says so', async () => {
    const { screen, home } = await twoVersions();
    const [first] = await revisionsOf(home.id);
    await writeFile(path.join(uploads, screen.id, 'html', `${first.sourceHash}.html`), '<section data-design="Home"><iframe src="x"></iframe></section>');
    await expect(restore(home.id, 1, { Home: ['Go'] })).rejects.toMatchObject({
      code: 'revision_not_restorable',
      message: expect.stringContaining('no longer passes the design checks'),
    });
  });

  it('restore of a whole-page design re-renders the whole page', async () => {
    const { screen } = await setup();
    const page = (salt: string) => Buffer.from(`<!doctype html><title>Landing</title><body><p>hello</p><!--${salt}--></body>`);
    const [landing] = (await createHtml(screen.id, page('v1'), { Landing: ['Go'] })).designs;
    await replace(screen.id, page('v2'), { Landing: ['Go', 'More'] }, { height: 400 });

    const pending = restore(landing.id, 1, { Landing: ['Go'] });
    const r = await pending;

    expect(pending.requested[0]).toEqual([{ index: null, label: 'Landing' }]);
    expect(r).toMatchObject({ revertedFrom: 1, designs: [{ id: landing.id, action: 'replaced', height: 600 }] });
    expect((await revisionsOf(landing.id)).map((x) => [x.number, x.kind, x.revertedFrom])).toEqual([
      [1, 'created', null],
      [2, 'replaced', null],
      [3, 'reverted', 1],
    ]);
  });

  it('dry run writes nothing', async () => {
    const { screen, home } = await twoVersions();
    const png = await readFile(designImagePath(screen.id, home.id));
    const before = await prisma.design.findUniqueOrThrow({ where: { id: home.id } });

    const r = await restore(home.id, 1, { Home: ['Go'] }, { dryRun: true });

    expect(r.revertedFrom).toBe(1);
    expect(r.rendered).toHaveLength(1);
    expect(await prisma.design.findUniqueOrThrow({ where: { id: home.id } })).toEqual(before);
    expect((await readFile(designImagePath(screen.id, home.id))).equals(png)).toBe(true);
    expect(await revisionsOf(home.id)).toHaveLength(2);
  });

  it('stale expectedSourceHash refuses', async () => {
    const { home } = await twoVersions();
    await expect(restore(home.id, 1, { Home: ['Go'] }, { expectedSourceHash: 'f'.repeat(64) })).rejects.toMatchObject({ code: 'source_changed' });
    expect(await revisionsOf(home.id)).toHaveLength(2);
  });
});
