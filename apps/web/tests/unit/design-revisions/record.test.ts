// Design history recording (spec §1-§2): the 'created' revision every create path writes, the
// no-change rule, pruning, rollback, the lazy baseline, and the backup carrying rev/ images.
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { HtmlRawElement, HtmlRect } from '@screen-spec/shared';

const { prisma } = await import('@/lib/prisma');
const { createDesignFromFrame, createDesignFromImage, createDesignsFromHtml, prepareFrame, writeFilesThenTransact } = await import('@/lib/design-ingest');
const { HTML_DEVICE_SCALE } = await import('@/lib/design-ingest/html/limits');
const {
  DESIGN_REVISION_KEEP,
  ensureBaselineRevisionInTx,
  poolOf,
  recordRevisionInTx,
  settleRevisionImages,
  stageBaselineImage,
  stageRevisionImage,
} = await import('@/lib/design-history/record');
const { designImagePath, designRevisionImagePath } = await import('@/lib/uploads');
const { copyAndHash, listImageFiles } = await import('@/lib/instance-backup/images');
const { createTestDesign, createTestFigmaSnapshot, createTestProject, createTestScreen, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { FIGMA_FILE_KEY, loginFrame } = await import('../support/figma-fixtures');

type RenderFn = NonNullable<NonNullable<Parameters<typeof createDesignsFromHtml>[1]>['render']>;
type RevisionInput = Parameters<typeof recordRevisionInTx>[1];

let uploads: string;

beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-design-rev-'));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});
beforeEach(async () => {
  await resetUnitTestDb();
});

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const png = (width: number, height: number, background = '#fff') => sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
const revFiles = (screenId: string) => readdir(path.join(uploads, screenId, 'rev')).catch(() => [] as string[]);

function element(pathText: string, tag: string, rect: HtmlRect, directText: string): HtmlRawElement {
  return {
    path: pathText,
    tag,
    role: null,
    inputType: null,
    hasHref: false,
    directText,
    fullText: directText,
    placeholder: null,
    value: null,
    specId: null,
    ariaLabel: null,
    specName: null,
    specType: null,
    rect,
    visible: true,
    ignored: false,
    docOrder: Number(pathText.split('.').pop()),
  };
}

/** One PNG of rect × HTML_DEVICE_SCALE and two elements per requested section. */
const fakeRender: RenderFn = async (_html, requests) =>
  Promise.all(
    requests.map(async (request, at) => {
      const rect: HtmlRect = { x: 0, y: at * 300, w: request.width, h: 300 };
      return {
        index: request.index,
        label: request.label,
        png: await png(rect.w * HTML_DEVICE_SCALE, rect.h * HTML_DEVICE_SCALE),
        rect,
        elements: [element('0', 'button', { x: 10, y: rect.y + 10, w: 120, h: 40 }, 'Go'), element('1', 'p', { x: 10, y: rect.y + 80, w: 200, h: 20 }, 'Text')],
      };
    }),
  );

async function setup() {
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  return { project, screen };
}

/** Stage -> transaction -> settle, as a caller does. */
async function record(input: Omit<RevisionInput, 'image'> & { png: Buffer }) {
  const { png: bytes, ...rest } = input;
  const image = stageRevisionImage(rest.screenId, bytes);
  const recorded = await writeFilesThenTransact([image], (tx) => recordRevisionInTx(tx, { ...rest, image }));
  await settleRevisionImages([image], [recorded]);
  return recorded;
}

function revisionOf(screenId: string, designId: string, overrides: Partial<Omit<RevisionInput, 'image'>> = {}): Omit<RevisionInput, 'image'> {
  return {
    designId,
    screenId,
    label: 'Design',
    kind: 'replaced',
    via: 'agent',
    actorId: null,
    width: 400,
    height: 800,
    sourceHash: null,
    sectionLabel: null,
    renderWidth: null,
    pool: [],
    ...overrides,
  };
}

const button = (overrides: Partial<{ figmaNodeId: string; textContent: string | null }> = {}) => ({
  figmaNodeId: 'html:node:save',
  figmaName: 'Save',
  itemType: 'Button',
  textContent: 'Save',
  contentSig: null,
  bbox: { x: 0.1, y: 0.2, w: 0.3, h: 0.05 },
  ...overrides,
});

describe('recording a revision', () => {
  it('create writes revision 1 kind created with pool and image file', async () => {
    const { screen } = await setup();
    const user = await createTestUser();
    const longLabel = 'L'.repeat(250);
    const html = Buffer.from(
      `<!doctype html><body><section data-design="${longLabel}" data-width="1024"><button>Go</button></section><section data-design="Cart"><p>x</p></section></body>`,
    );

    const result = await createDesignsFromHtml(
      { actor: { userId: user.id, via: 'agent' }, target: { kind: 'existing', screenId: screen.id }, html, fileName: null, width: 390, sectionIndexes: null },
      { render: fakeRender },
    );

    const revisions = await prisma.designRevision.findMany({ where: { screenId: screen.id } });
    expect(revisions).toHaveLength(2);
    for (const [at, d] of result.designs.entries()) {
      const rev = revisions.find((r) => r.designId === d.id)!;
      expect(rev).toMatchObject({
        number: 1,
        kind: 'created',
        via: 'agent',
        actorId: user.id,
        label: d.label,
        width: d.width,
        height: d.height,
        sourceHash: sha256(html),
        pinned: false,
      });
      expect(rev.sectionLabel).toBe(at === 0 ? longLabel : 'Cart');
      expect(rev.renderWidth).toBe(at === 0 ? 1024 : 390);
      const candidates = await prisma.figmaCandidate.findMany({ where: { snapshot: { designId: d.id } } });
      expect(rev.pool).toEqual(poolOf(candidates));
      expect((rev.pool as unknown[]).length).toBe(2);
      const stored = await readFile(designRevisionImagePath(screen.id, rev.id));
      expect(stored.equals(await readFile(designImagePath(screen.id, d.id)))).toBe(true);
      expect(rev.imageHash).toBe(sha256(stored));
    }
    // The design label is capped; the section label is the exact one the renderer checked.
    expect(result.designs[0].label).toHaveLength(200);
    expect((await revFiles(screen.id)).sort()).toEqual(revisions.map((r) => `${r.id}.png`).sort());
  });

  it('image upload and figma import write revision 1', async () => {
    const { screen } = await setup();
    const image = await png(30, 20);

    const uploaded = await createDesignFromImage({ actor: { userId: 'u-image', via: 'ui' }, target: { kind: 'existing', screenId: screen.id }, image, label: 'Pic' });
    const imported = await createDesignFromFrame({
      actor: { userId: 'u-plugin', via: 'ui' },
      via: 'plugin',
      target: { kind: 'existing', screenId: screen.id },
      fileKey: FIGMA_FILE_KEY,
      prepared: prepareFrame(loginFrame()),
      image: Buffer.from('figma-png'),
      label: '',
      hashes: null,
    });

    const imageRev = await prisma.designRevision.findFirstOrThrow({ where: { designId: uploaded.designId } });
    expect(imageRev).toMatchObject({ number: 1, kind: 'created', via: 'ui', actorId: 'u-image', label: 'Pic', width: 30, height: 20, sourceHash: null, sectionLabel: null, renderWidth: null, pool: [] });
    const figmaRev = await prisma.designRevision.findFirstOrThrow({ where: { designId: imported.designId } });
    expect(figmaRev).toMatchObject({ number: 1, kind: 'created', via: 'plugin', actorId: 'u-plugin', sectionLabel: null, renderWidth: null, imageHash: sha256(Buffer.from('figma-png')) });
    expect((figmaRev.pool as unknown[]).length).toBe(imported.candidateCount);
    expect(await readFile(designRevisionImagePath(screen.id, figmaRev.id), 'utf8')).toBe('figma-png');
    expect((await revFiles(screen.id)).sort()).toEqual([`${imageRev.id}.png`, `${figmaRev.id}.png`].sort());
  });

  it('identical content writes no revision', async () => {
    const { screen } = await setup();
    const design = await createTestDesign(screen.id);
    const bytes = await png(10, 10);
    const base = revisionOf(screen.id, design.id, { pool: [button(), button({ figmaNodeId: 'html:node:cancel' })] });

    const first = await record({ ...base, png: bytes });
    // Same content in another order (pools are compared sorted by figmaNodeId).
    const same = await record({ ...base, pool: [...base.pool].reverse(), png: bytes });
    expect(first).toMatchObject({ number: 1 });
    expect(same).toBeNull();
    expect(await revFiles(screen.id)).toEqual([`${first!.revisionId}.png`]);

    // Any one of size, image bytes or pool differing is a change.
    expect(await record({ ...base, width: 401, png: bytes })).toMatchObject({ number: 2 });
    expect(await record({ ...base, width: 401, png: await png(10, 10, '#000') })).toMatchObject({ number: 3 });
    expect(await record({ ...base, width: 401, pool: [button({ textContent: 'Store' })], png: await png(10, 10, '#000') })).toMatchObject({ number: 4 });
    expect(await prisma.designRevision.count({ where: { designId: design.id } })).toBe(4);
    expect(await revFiles(screen.id)).toHaveLength(4);
  });

  it(`prunes to ${DESIGN_REVISION_KEEP} keeping pinned and newest, deletes files`, async () => {
    const { screen } = await setup();
    const design = await createTestDesign(screen.id);
    const bytes = await png(10, 10);
    const ids: string[] = [];
    for (let n = 1; n <= 25; n++) {
      const rec = await record({ ...revisionOf(screen.id, design.id), width: 100 + n, png: bytes });
      expect(rec!.number).toBe(n);
      ids.push(rec!.revisionId);
      if (n === 5) await prisma.designRevision.update({ where: { id: rec!.revisionId }, data: { pinned: true, pinnedAt: new Date() } });
    }

    const left = await prisma.designRevision.findMany({ where: { designId: design.id }, orderBy: { number: 'asc' } });
    // 24 unpinned: the 20 newest stay; the pinned one stays.
    expect(left.map((r) => r.number)).toEqual([5, ...Array.from({ length: 20 }, (_, i) => i + 6)]);
    expect(left.filter((r) => !r.pinned)).toHaveLength(DESIGN_REVISION_KEEP);
    expect((await revFiles(screen.id)).sort()).toEqual(left.map((r) => `${r.id}.png`).sort());
    for (const id of ids.slice(0, 4)) expect((await revFiles(screen.id)).includes(`${id}.png`)).toBe(false);
  });

  it('transaction failure leaves no revision row and no rev file', async () => {
    const { screen } = await setup();
    const design = await createTestDesign(screen.id);
    const image = stageRevisionImage(screen.id, await png(10, 10));

    await expect(
      writeFilesThenTransact([image], async (tx) => {
        await recordRevisionInTx(tx, { ...revisionOf(screen.id, design.id), image });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    expect(await prisma.designRevision.count()).toBe(0);
    expect(await revFiles(screen.id)).toEqual([]);
  });
});

describe('ensureBaselineRevisionInTx', () => {
  async function legacyDesign() {
    const { screen } = await setup();
    const design = await createTestDesign(screen.id, { source: 'html', width: 780, height: 600 });
    await prisma.design.update({ where: { id: design.id }, data: { sourceHash: 'a'.repeat(64) } });
    const snapshot = await createTestFigmaSnapshot(design.id, { withoutFigmaRef: true });
    await prisma.figmaCandidate.createMany({
      data: [button(), button({ figmaNodeId: 'html:0.1', textContent: null })].map((c, at) => ({ ...c, snapshotId: snapshot.id, zOrder: at, badge: at + 1 })),
    });
    const bytes = await png(780, 600, '#123');
    await mkdir(path.dirname(designImagePath(screen.id, design.id)), { recursive: true });
    await writeFile(designImagePath(screen.id, design.id), bytes);
    return { screen, design, bytes };
  }

  async function backfill(screenId: string, designId: string) {
    const image = await stageBaselineImage(screenId, designId);
    const recorded = await writeFilesThenTransact(image ? [image] : [], (tx) => ensureBaselineRevisionInTx(tx, designId, image));
    if (image) await settleRevisionImages([image], [recorded]);
    return recorded;
  }

  it('baseline backfill copies current image and pool, pinned when latest event is approve', async () => {
    const { screen, design, bytes } = await legacyDesign();
    const user = await createTestUser();
    await prisma.reviewEvent.create({ data: { screenId: screen.id, actorId: user.id, action: 'submit', createdAt: new Date('2026-01-01T00:00:00Z') } });
    const approve = await prisma.reviewEvent.create({ data: { screenId: screen.id, actorId: user.id, action: 'approve', createdAt: new Date('2026-01-02T00:00:00Z') } });

    const recorded = await backfill(screen.id, design.id);

    expect(recorded).toMatchObject({ number: 1, prunedImagePaths: [] });
    const rev = await prisma.designRevision.findUniqueOrThrow({ where: { id: recorded!.revisionId } });
    expect(rev).toMatchObject({
      designId: design.id,
      screenId: screen.id,
      label: 'Design',
      number: 1,
      kind: 'created',
      via: 'backfill',
      actorId: null,
      width: 780,
      height: 600,
      sourceHash: 'a'.repeat(64),
      sectionLabel: null,
      renderWidth: null,
      imageHash: sha256(bytes),
      pinned: true,
      pinnedAt: approve.createdAt,
      pinnedEventId: approve.id,
    });
    expect(rev.pool).toEqual(poolOf([button(), button({ figmaNodeId: 'html:0.1', textContent: null })]));
    expect((await readFile(designRevisionImagePath(screen.id, rev.id))).equals(bytes)).toBe(true);

    // A design that already has a revision gets no second baseline (and its staged copy is dropped).
    expect(await stageBaselineImage(screen.id, design.id)).toBeNull();
    const image = stageRevisionImage(screen.id, bytes);
    expect(await writeFilesThenTransact([image], (tx) => ensureBaselineRevisionInTx(tx, design.id, image))).toBeNull();
    await settleRevisionImages([image], [null]);
    expect(await revFiles(screen.id)).toEqual([`${rev.id}.png`]);
  });

  it('baseline is not pinned when the latest event is not approve', async () => {
    const { screen, design } = await legacyDesign();
    const user = await createTestUser();
    await prisma.reviewEvent.create({ data: { screenId: screen.id, actorId: user.id, action: 'approve', createdAt: new Date('2026-01-01T00:00:00Z') } });
    await prisma.reviewEvent.create({ data: { screenId: screen.id, actorId: user.id, action: 'reopen', createdAt: new Date('2026-01-02T00:00:00Z') } });

    const recorded = await backfill(screen.id, design.id);

    expect(await prisma.designRevision.findUniqueOrThrow({ where: { id: recorded!.revisionId } })).toMatchObject({ pinned: false, pinnedAt: null, pinnedEventId: null });
  });
});

describe('instance backup', () => {
  it('instance backup lists rev/ images', async () => {
    const { screen } = await setup();
    const { designId } = await createDesignFromImage({ actor: { userId: 'u', via: 'ui' }, target: { kind: 'existing', screenId: screen.id }, image: await png(10, 10), label: 'x' });
    const rev = await prisma.designRevision.findFirstOrThrow({ where: { designId } });
    const dest = await mkdtemp(path.join(os.tmpdir(), 'xfs-design-rev-backup-'));
    try {
      const files = await listImageFiles(uploads);
      const manifest = await copyAndHash(uploads, dest, files);
      expect(manifest.map((m) => m.path)).toEqual(expect.arrayContaining([`${screen.id}/${designId}.png`, `${screen.id}/rev/${rev.id}.png`]));
    } finally {
      await rm(dest, { recursive: true, force: true });
    }
  });
});
