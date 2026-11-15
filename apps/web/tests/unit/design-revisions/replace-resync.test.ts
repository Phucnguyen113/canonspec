// Design history on overwrite (spec §1-§2): replace and resync write a lazy baseline (the
// pre-overwrite state of a design with no revision yet) then their own revision, nothing when the
// content did not change, nothing on a dry run; HTML files stay while any revision references them.
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HtmlRawElement, HtmlRect } from '@screen-spec/shared';

const actorRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };
const publishFailure = vi.hoisted(() => ({ on: false }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
// Lets a test fail a review transition inside its transaction, after the event is written.
vi.mock('@/lib/realtime/publish', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/realtime/publish')>();
  return {
    ...actual,
    publishScreenEvent: (...args: Parameters<typeof actual.publishScreenEvent>) => {
      if (publishFailure.on) throw new Error('publish failed');
      return actual.publishScreenEvent(...args);
    },
  };
});
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  requireSession: async () => actorRef.current!,
  getOptionalSession: async () => actorRef.current,
}));

const { prisma } = await import('@/lib/prisma');
const { createDesignFromFrame, createDesignsFromHtml, prepareFrame, replaceDesignsFromHtml, resyncDesignFromFrame, IngestError } = await import('@/lib/design-ingest');
const { HTML_DEVICE_SCALE } = await import('@/lib/design-ingest/html/limits');
const { DESIGN_REVISION_KEEP, poolOf } = await import('@/lib/design-history/record');
const { designImagePath, designRevisionImagePath } = await import('@/lib/uploads');
const { deleteDesign } = await import('@/lib/actions/designs');
const sync = await import('@/app/api/plugin/designs/[designId]/sync/route');
const { transitionScreenStatusCore } = await import('@/lib/spec-write/review-core');
const { designChangesSinceApproval } = await import('@/lib/design-history/since-approval');
const { loadSubmitReadiness } = await import('@/lib/spec-write/submit-readiness');
const { actorFor, createTestNode, createTestProject, createTestScreen, createTestUser, loc } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { FIGMA_FILE_KEY, expectedDims, fakePng, loginFrame, toPluginTree } = await import('../support/figma-fixtures');
const { createPluginActor, pluginRequest, routeContext } = await import('../support/plugin-api');

type RenderFn = NonNullable<NonNullable<Parameters<typeof createDesignsFromHtml>[1]>['render']>;

let uploads: string;
let userId: string;

beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-design-rev-overwrite-'));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});
beforeEach(async () => {
  publishFailure.on = false;
  await resetUnitTestDb();
  const user = await createTestUser({ role: 'admin' });
  userId = user.id;
  actorRef.current = actorFor(user);
});

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const actor = () => ({ userId, via: 'ui' as const });
const file = (sections: string[], salt = '') =>
  Buffer.from(`<!doctype html><body>${sections.map((s) => `<section data-design="${s}"><p>${s}</p></section>`).join('')}<!--${salt}--></body>`);
const revFiles = (screenId: string) => readdir(path.join(uploads, screenId, 'rev')).catch(() => [] as string[]);
const htmlFiles = async (screenId: string) => (await readdir(path.join(uploads, screenId, 'html')).catch(() => [] as string[])).sort();
const revisionsOf = (designId: string) => prisma.designRevision.findMany({ where: { designId }, orderBy: { number: 'asc' } });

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
    specId: null,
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
  let calls = 0;
  const render: RenderFn = async (_html, requests) => {
    calls++;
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
  return { render, calls: () => calls };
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
  return Object.assign(promise, { renders: fake.calls });
}

/** A design made before design history: its revisions (and their images) are gone. */
async function makeLegacy(screenId: string, designId: string) {
  const revisions = await prisma.designRevision.findMany({ where: { designId } });
  await prisma.designRevision.deleteMany({ where: { designId } });
  for (const r of revisions) await rm(designRevisionImagePath(screenId, r.id), { force: true });
}

describe('replace', () => {
  it('replace of a legacy design writes baseline 1 then replaced 2', async () => {
    const { screen } = await setup();
    const v1 = file(['Home', 'Cart']);
    const created = await createHtml(screen.id, v1, { Home: ['Go'], Cart: ['Pay'] });
    const [home, cart] = created.designs;
    await makeLegacy(screen.id, home.id);
    const oldPng = await readFile(designImagePath(screen.id, home.id));
    const oldPool = poolOf(await prisma.figmaCandidate.findMany({ where: { snapshot: { designId: home.id } } }));

    const v2 = file(['Home'], 'v2');
    await replace(screen.id, v2, { Home: ['Go', 'More'] }, { height: 400 });

    const [baseline, replaced, ...rest] = await revisionsOf(home.id);
    expect(rest).toEqual([]);
    expect(baseline).toMatchObject({
      number: 1,
      kind: 'created',
      via: 'backfill',
      actorId: null,
      label: 'Home',
      width: 780,
      height: 600,
      sourceHash: sha256(v1),
      imageHash: sha256(oldPng),
      note: null,
    });
    expect(baseline.pool).toEqual(oldPool);
    expect((await readFile(designRevisionImagePath(screen.id, baseline.id))).equals(oldPng)).toBe(true);

    const newPng = await readFile(designImagePath(screen.id, home.id));
    const newPool = poolOf(await prisma.figmaCandidate.findMany({ where: { snapshot: { designId: home.id } } }));
    expect(replaced).toMatchObject({
      number: 2,
      kind: 'replaced',
      via: 'ui',
      actorId: userId,
      label: 'Home',
      width: 780,
      height: 800,
      sourceHash: sha256(v2),
      sectionLabel: 'Home',
      renderWidth: 390,
      imageHash: sha256(newPng),
      note: null,
      pinned: false,
    });
    expect(replaced.pool).toEqual(newPool);
    expect((newPool as unknown[]).length).toBe(2);
    expect((await readFile(designRevisionImagePath(screen.id, replaced.id))).equals(newPng)).toBe(true);

    // The untouched design keeps its single 'created' revision; no tmp file is left.
    expect((await revisionsOf(cart.id)).map((r) => r.kind)).toEqual(['created']);
    const revisionIds = (await prisma.designRevision.findMany({ where: { screenId: screen.id } })).map((r) => `${r.id}.png`);
    expect((await revFiles(screen.id)).sort()).toEqual(revisionIds.sort());

    // A replace that changes nothing writes nothing (R2); a design with history gets the next number.
    await replace(screen.id, v2, { Home: ['Go', 'More'] }, { height: 400 });
    expect((await revisionsOf(home.id)).map((r) => r.number)).toEqual([1, 2]);
    await replace(screen.id, file(['Home'], 'v3'), { Home: ['Go'] }, { height: 400 });
    expect((await revisionsOf(home.id)).map((r) => [r.number, r.kind])).toEqual([
      [1, 'created'],
      [2, 'replaced'],
      [3, 'replaced'],
    ]);
    expect((await revFiles(screen.id)).filter((f) => f.includes('tmp'))).toEqual([]);
  });

  it('replace of an unchanged legacy design writes neither baseline nor revision', async () => {
    const { screen } = await setup();
    const v1 = file(['Home']);
    const [home] = (await createHtml(screen.id, v1, { Home: ['Go'] })).designs;
    await makeLegacy(screen.id, home.id);

    // Same render; only the file differs (a comment), so the image, size and pool are unchanged.
    await replace(screen.id, file(['Home'], 'comment only'), { Home: ['Go'] });

    expect(await revisionsOf(home.id)).toEqual([]);
    expect(await revFiles(screen.id)).toEqual([]);
  });

  it('replace stores note', async () => {
    const { screen } = await setup();
    const [home] = (await createHtml(screen.id, file(['Home']), { Home: ['Go'] })).designs;

    await replace(screen.id, file(['Home'], 'v2'), { Home: ['Go', 'Back'] }, { note: '  Added a back button  ' });
    await replace(screen.id, file(['Home'], 'v3'), { Home: ['Go'] }, { note: '   ' });
    await replace(screen.id, file(['Home'], 'v4'), { Home: ['Go', 'More'] }, { note: 'x'.repeat(500) });

    expect((await revisionsOf(home.id)).map((r) => [r.number, r.kind, r.note])).toEqual([
      [1, 'created', null],
      [2, 'replaced', 'Added a back button'],
      [3, 'replaced', null],
      [4, 'replaced', 'x'.repeat(500)],
    ]);

    // Too long: refused before the render, nothing written.
    const tooLong = replace(screen.id, file(['Home'], 'v5'), { Home: ['Stop'] }, { note: 'x'.repeat(501) });
    const error = await tooLong.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(IngestError);
    expect(error).toMatchObject({ code: 'invalid' });
    expect(tooLong.renders()).toBe(0);
    expect(await prisma.designRevision.count({ where: { designId: home.id } })).toBe(4);
    expect((await prisma.design.findUniqueOrThrow({ where: { id: home.id } })).sourceHash).toBe(sha256(file(['Home'], 'v4')));
  });

  it('dry run writes no revision', async () => {
    const { screen } = await setup();
    const [home, cart] = (await createHtml(screen.id, file(['Home', 'Cart']), { Home: ['Go'], Cart: ['Pay'] })).designs;
    await makeLegacy(screen.id, home.id);
    const filesBefore = await revFiles(screen.id);

    const r = await replace(screen.id, file(['Home', 'Cart', 'New'], 'v2'), { Home: ['Go', 'More'], Cart: ['Pay', 'Back'], New: ['Hi'] }, { dryRun: true, note: 'trial' });

    expect(r.designs.map((d) => d.action)).toEqual(['replaced', 'replaced', 'created']);
    expect(await revisionsOf(home.id)).toEqual([]);
    expect((await revisionsOf(cart.id)).map((x) => x.number)).toEqual([1]);
    expect(await prisma.designRevision.count({ where: { screenId: screen.id } })).toBe(1);
    expect(await revFiles(screen.id)).toEqual(filesBefore);
  });
});

describe('resync', () => {
  const prepared = () => prepareFrame(loginFrame());

  async function figmaDesign(screenId: string, image: Buffer) {
    const { designId } = await createDesignFromFrame({
      actor: actor(),
      target: { kind: 'existing', screenId },
      fileKey: FIGMA_FILE_KEY,
      prepared: prepared(),
      image,
      label: '',
      hashes: null,
    });
    return designId;
  }

  it('unchanged resync writes no revision', async () => {
    const { screen } = await setup();
    const image = Buffer.from('figma-png');
    const designId = await figmaDesign(screen.id, image);

    await resyncDesignFromFrame({ actor: actor(), designId, prepared: prepared(), image, hashes: null });
    expect((await revisionsOf(designId)).map((r) => r.number)).toEqual([1]);

    // A legacy design gets no baseline either when nothing changed.
    await makeLegacy(screen.id, designId);
    await resyncDesignFromFrame({ actor: actor(), designId, prepared: prepared(), image, hashes: null });
    expect(await revisionsOf(designId)).toEqual([]);
    expect(await revFiles(screen.id)).toEqual([]);

    // A changed image on the REST path: baseline then 'resynced' via the actor's 'ui'.
    await resyncDesignFromFrame({ actor: actor(), designId, prepared: prepared(), image: Buffer.from('figma-png-2'), hashes: null });
    const [baseline, resynced] = await revisionsOf(designId);
    expect(baseline).toMatchObject({ number: 1, kind: 'created', via: 'backfill', imageHash: sha256(image) });
    expect(resynced).toMatchObject({
      number: 2,
      kind: 'resynced',
      via: 'ui',
      actorId: userId,
      sourceHash: null,
      sectionLabel: null,
      renderWidth: null,
      note: null,
      imageHash: sha256(Buffer.from('figma-png-2')),
    });
    expect(resynced.pool).toEqual(baseline.pool);
    expect(await readFile(designRevisionImagePath(screen.id, baseline.id), 'utf8')).toBe('figma-png');
    expect(await readFile(designRevisionImagePath(screen.id, resynced.id), 'utf8')).toBe('figma-png-2');
    expect((await revFiles(screen.id)).sort()).toEqual([`${baseline.id}.png`, `${resynced.id}.png`].sort());
  });

  it('resync writes resynced with via plugin from the plugin route', async () => {
    const { screen } = await setup();
    const plugin = await createPluginActor('editor');
    const dims = expectedDims(loginFrame());
    const designId = await figmaDesign(screen.id, fakePng(dims.width, dims.height));
    const { poolVersion } = await prisma.figmaSnapshot.findUniqueOrThrow({ where: { designId } });
    const image = fakePng(dims.width, dims.height);
    image[32] = 7; // same size, different bytes

    const form = new FormData();
    form.set('meta', JSON.stringify({ expectedPoolVersion: poolVersion.toISOString() }));
    form.set('tree', JSON.stringify(toPluginTree(loginFrame())));
    form.set('image', new Blob([new Uint8Array(image)], { type: 'image/png' }), 'frame.png');
    const res = await sync.POST(pluginRequest(plugin.key, `/designs/${designId}/sync`, { method: 'POST', body: form }), routeContext({ designId }));

    expect(res.status).toBe(200);
    const revisions = await revisionsOf(designId);
    expect(revisions.map((r) => [r.number, r.kind, r.via])).toEqual([
      [1, 'created', 'ui'],
      [2, 'resynced', 'plugin'],
    ]);
    expect(revisions[1]).toMatchObject({ actorId: plugin.user.id, imageHash: sha256(image) });
  });
});

describe('failed overwrite', () => {
  it('a failed replace or resync of a legacy design leaves no rev file', async () => {
    const { screen } = await setup();
    const v1 = file(['Home']);
    const [home] = (await createHtml(screen.id, v1, { Home: ['Go'] })).designs;
    await makeLegacy(screen.id, home.id);
    const figma = await createDesignFromFrame({
      actor: actor(),
      target: { kind: 'existing', screenId: screen.id },
      fileKey: FIGMA_FILE_KEY,
      prepared: prepareFrame(loginFrame()),
      image: Buffer.from('figma-png'),
      label: '',
      hashes: null,
    });
    await makeLegacy(screen.id, figma.designId);
    const { poolVersion } = await prisma.figmaSnapshot.findUniqueOrThrow({ where: { designId: figma.designId } });

    // Both would record a baseline and a revision; both fail in the transaction.
    const replaceError = await replaceDesignsFromHtml(
      { actor: actor(), screenId: screen.id, html: file(['Home'], 'v2'), fileName: null, width: 390, sectionIndexes: null, expectedSourceHash: 'f'.repeat(64) },
      { render: fakeRender({ Home: ['Go', 'More'] }).render },
    ).catch((e: unknown) => e);
    expect(replaceError).toBeInstanceOf(IngestError);
    expect(replaceError).toMatchObject({ code: 'source_changed' });
    const resyncError = await resyncDesignFromFrame({
      actor: actor(),
      designId: figma.designId,
      prepared: prepareFrame(loginFrame()),
      image: Buffer.from('figma-png-2'),
      hashes: null,
      expectedPoolVersion: new Date(poolVersion.getTime() - 1000),
    }).catch((e: unknown) => e);
    expect(resyncError).toMatchObject({ code: 'pool_changed' });

    expect(await prisma.designRevision.count({ where: { screenId: screen.id } })).toBe(0);
    expect(await revFiles(screen.id)).toEqual([]);
  });
});

describe('reopen of a screen approved before design history', () => {
  /** Two HTML designs with no revision, approved by an approval that pinned nothing. */
  async function legacyApprovedScreen() {
    const { screen } = await setup();
    const [home, cart] = (await createHtml(screen.id, file(['Home', 'Cart']), { Home: ['Go'], Cart: ['Pay'] })).designs;
    await makeLegacy(screen.id, home.id);
    await makeLegacy(screen.id, cart.id);
    const section = await prisma.section.create({ data: { screenId: screen.id, code: 'S1', name: loc('S') as unknown as object, order: 0 } });
    const node = await createTestNode(screen.id, { sectionId: section.id, anchorStatus: 'confirmed' });
    await prisma.spec.create({ data: { nodeId: node.id, required: false, logic: loc('rule') as unknown as object } });
    await prisma.screen.update({ where: { id: screen.id }, data: { status: 'approved' } });
    const approval = await prisma.reviewEvent.create({ data: { screenId: screen.id, actorId: userId, action: 'approve', createdAt: new Date(Date.now() + 1000) } });
    return { screen, home, cart, approval };
  }
  const transition = (screenId: string, action: 'reopen' | 'submit') => transitionScreenStatusCore(actorRef.current!, screenId, action, undefined);

  it('reopen pins the current designs to the approval, so the first replace after it is compared', async () => {
    const { screen, home, cart, approval } = await legacyApprovedScreen();
    const homePng = await readFile(designImagePath(screen.id, home.id));
    expect((await designChangesSinceApproval(screen.id))!.changes.map((c) => c.status)).toEqual(['unrecorded', 'unrecorded']);

    expect(await transition(screen.id, 'reopen')).toMatchObject({ success: true });

    for (const design of [home, cart]) {
      const [baseline, ...rest] = await revisionsOf(design.id);
      expect(rest).toEqual([]);
      expect(baseline).toMatchObject({ number: 1, kind: 'created', via: 'backfill', pinned: true, pinnedAt: approval.createdAt, pinnedEventId: approval.id });
    }
    const [homeBaseline] = await revisionsOf(home.id);
    expect(homeBaseline.imageHash).toBe(sha256(homePng));
    expect((await readFile(designRevisionImagePath(screen.id, homeBaseline.id))).equals(homePng)).toBe(true);
    expect(await designChangesSinceApproval(screen.id)).toEqual({ approvedAt: approval.createdAt, changes: [] });

    await replace(screen.id, file(['Home'], 'v2'), { Home: ['Go', 'More'] }, { height: 400 });
    expect(await transition(screen.id, 'submit')).toMatchObject({ success: true });

    const [, replaced] = await revisionsOf(home.id);
    expect(await designChangesSinceApproval(screen.id)).toEqual({
      approvedAt: approval.createdAt,
      changes: [
        {
          status: 'changed',
          designId: home.id,
          label: 'Home',
          pinned: { revisionId: homeBaseline.id, number: 1 },
          current: { revisionId: replaced.id, number: 2 },
          counts: { added: 0, removed: 0, textChanged: 0, typeChanged: 0, moved: 0 },
          uncomparable: { from: 1, to: 2 },
        },
      ],
    });
    expect(await loadSubmitReadiness(screen.id)).toMatchObject({ designsChangedSinceApproval: 1 });
    const revisionIds = (await prisma.designRevision.findMany({ where: { screenId: screen.id } })).map((r) => `${r.id}.png`);
    expect((await revFiles(screen.id)).sort()).toEqual(revisionIds.sort());
  });

  it('reopen leaves a design that already has revisions as it is', async () => {
    const { screen, home, cart, approval } = await legacyApprovedScreen();
    // A design with history that the approval did not pin (as if its pin was lost): left alone.
    await prisma.screen.update({ where: { id: screen.id }, data: { status: 'draft' } });
    const [recorded] = (await createHtml(screen.id, file(['Later']), { Later: ['New'] })).designs;
    await prisma.screen.update({ where: { id: screen.id }, data: { status: 'approved' } });
    const before = await revisionsOf(recorded.id);

    expect(await transition(screen.id, 'reopen')).toMatchObject({ success: true });

    expect(await revisionsOf(recorded.id)).toEqual(before);
    expect(before.every((r) => !r.pinned)).toBe(true);
    for (const design of [home, cart]) expect(await revisionsOf(design.id)).toMatchObject([{ pinnedEventId: approval.id }]);
  });

  it('a failed reopen leaves no revision rows and no files', async () => {
    const { screen } = await legacyApprovedScreen();

    // Fails before the transaction writes anything: the screen is no longer approved.
    await prisma.screen.update({ where: { id: screen.id }, data: { status: 'draft' } });
    expect(await transition(screen.id, 'reopen')).toMatchObject({ success: false });
    expect(await prisma.designRevision.count({ where: { screenId: screen.id } })).toBe(0);
    expect(await revFiles(screen.id)).toEqual([]);

    // Fails inside the transaction after the backfill and the event were written.
    await prisma.screen.update({ where: { id: screen.id }, data: { status: 'approved' } });
    publishFailure.on = true;
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await transition(screen.id, 'reopen')).toMatchObject({ success: false });
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
    expect(await prisma.designRevision.count({ where: { screenId: screen.id } })).toBe(0);
    expect(await prisma.reviewEvent.count({ where: { screenId: screen.id, action: 'reopen' } })).toBe(0);
    expect(await revFiles(screen.id)).toEqual([]);
  });
});

describe('HTML file cleanup', () => {
  it('old html kept while a revision references it', async () => {
    const { screen } = await setup();
    const v1 = file(['Home'], 'v1');
    const v2 = file(['Home'], 'v2');
    const v3 = file(['Home'], 'v3');
    const [home] = (await createHtml(screen.id, v1, { Home: ['Go'] })).designs;

    // Replace twice: the design moves on, its revisions still reference v1 and v2.
    await replace(screen.id, v2, { Home: ['Go', 'Back'] });
    await replace(screen.id, v3, { Home: ['Go'] });
    expect(await htmlFiles(screen.id)).toEqual([v1, v2, v3].map((v) => `${sha256(v)}.html`).sort());

    // Fill the history so the next replace prunes revision 1 (the only reference to v1).
    const newest = (await revisionsOf(home.id)).at(-1)!;
    const filler = Array.from({ length: DESIGN_REVISION_KEEP - 3 }, (_, at) => ({
      designId: home.id,
      screenId: screen.id,
      label: 'Home',
      number: newest.number + 1 + at,
      kind: 'replaced',
      via: 'ui',
      width: 100 + at,
      height: 100,
      sourceHash: sha256(v3),
      imageHash: 'f'.repeat(64),
      pool: [],
    }));
    await prisma.designRevision.createMany({ data: filler });
    for (const r of await prisma.designRevision.findMany({ where: { designId: home.id, imageHash: 'f'.repeat(64) } })) {
      await writeFile(designRevisionImagePath(screen.id, r.id), 'filler');
    }
    const first = (await revisionsOf(home.id))[0];
    expect(first.sourceHash).toBe(sha256(v1));

    const error = vi.spyOn(console, 'error');
    try {
      await replace(screen.id, v2, { Home: ['Go', 'Back'] }, { background: '#000' });
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
    expect((await revisionsOf(home.id)).map((r) => r.number)[0]).toBe(2);
    expect(await htmlFiles(screen.id)).toEqual([v2, v3].map((v) => `${sha256(v)}.html`).sort());
    expect(await revFiles(screen.id)).not.toContain(`${first.id}.png`);

    // Deleting the design deletes its unpinned revisions; a pinned one keeps its HTML and image.
    const kept = (await revisionsOf(home.id)).find((r) => r.sourceHash === sha256(v2))!;
    await prisma.designRevision.update({ where: { id: kept.id }, data: { pinned: true, pinnedAt: new Date() } });
    expect(await deleteDesign(home.id)).toMatchObject({ success: true });
    expect(await prisma.designRevision.findMany({ where: { screenId: screen.id }, select: { id: true, designId: true } })).toEqual([{ id: kept.id, designId: null }]);
    expect(await htmlFiles(screen.id)).toEqual([`${sha256(v2)}.html`]);
    expect(await revFiles(screen.id)).toEqual([`${kept.id}.png`]);
  });
});
