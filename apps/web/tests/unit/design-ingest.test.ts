// The behaviours lib/design-ingest adds on top of what the REST actions already did (those are
// pinned by tests/unit/actions/figma-rest-characterization.test.ts): a new-screen target, stored
// frame hashes, early refusals that leave no orphan PNG, and the optimistic poolVersion check.
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { createDesignFromFrame, IngestError, prepareFrame, resyncDesignFromFrame } = await import('@/lib/design-ingest');
const { ScreenLockedError } = await import('@/lib/screen-editable');
const { createTestProject, createTestScreen } = await import('./support/fixtures');
const { resetUnitTestDb } = await import('./support/reset-db');
const { FIGMA_FILE_KEY, loginFrame } = await import('./support/figma-fixtures');

const { candidateRows } = await import('@/lib/design-ingest/prepare');

const HASHES = { structure: 'v1:structure', visual: 'v1:visual' };
let uploads: string;

beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-ingest-'));
  process.env.UPLOADS_DIR = uploads;
});

afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});

beforeEach(async () => {
  await resetUnitTestDb();
});

/** Design images of the screen; revision images (rev/) are covered by tests/unit/design-revisions. */
async function filesIn(screenId: string): Promise<string[]> {
  return (await readdir(path.join(uploads, screenId)).catch(() => [])).filter((f) => f !== 'rev');
}

function createInput(target: Parameters<typeof createDesignFromFrame>[0]['target']) {
  return { actor: { userId: 'test-user', via: 'ui' as const }, target, fileKey: FIGMA_FILE_KEY, prepared: prepareFrame(loginFrame()), image: Buffer.from('png'), label: '', hashes: HASHES };
}

describe('candidateRows', () => {
  const node = { figmaNodeId: 'html:node:n1', figmaName: 'Save', bbox: { x: 0, y: 0, w: 1, h: 1 }, zOrder: 0, badge: 1, itemType: 'Button' as const };
  it('keeps contentSig', () => {
    expect(candidateRows([{ ...node, contentSig: 'v1:abc' }])[0].contentSig).toBe('v1:abc');
  });
  it('defaults contentSig to null', () => {
    expect(candidateRows([node])[0].contentSig).toBeNull();
  });
});

describe('createDesignFromFrame', () => {
  it('creates the screen and the design together for a new-screen target, storing the hashes', async () => {
    const project = await createTestProject();

    const result = await createDesignFromFrame(createInput({ kind: 'new', projectId: project.id, code: 'Ad_L_001', name: 'Login' }));

    const screen = await prisma.screen.findUniqueOrThrow({ where: { id: result.screenId } });
    expect(screen).toMatchObject({ projectId: project.id, screenId: 'Ad_L_001', name: 'Login' });
    const snapshot = await prisma.figmaSnapshot.findUniqueOrThrow({ where: { designId: result.designId } });
    expect(snapshot).toMatchObject({ structureHash: HASHES.structure, visualHash: HASHES.visual });
    expect(await filesIn(result.screenId)).toEqual([`${result.designId}.png`]);
  });

  it('refuses a screen code already used in the project without creating anything', async () => {
    const project = await createTestProject();
    await createTestScreen(project.id, { screenId: 'Ad_L_001' });

    await expect(createDesignFromFrame(createInput({ kind: 'new', projectId: project.id, code: 'Ad_L_001', name: 'Login' })))
      .rejects.toMatchObject({ code: 'screen_code_taken' });
    expect(await prisma.screen.count()).toBe(1);
    expect(await prisma.design.count()).toBe(0);
  });

  it('refuses a frame already imported into that screen before writing any file', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const first = await createDesignFromFrame(createInput({ kind: 'existing', screenId: screen.id }));

    const second = createDesignFromFrame(createInput({ kind: 'existing', screenId: screen.id }));

    await expect(second).rejects.toBeInstanceOf(IngestError);
    await expect(second).rejects.toMatchObject({ code: 'duplicate' });
    expect(await filesIn(screen.id)).toEqual([`${first.designId}.png`]);
  });

  it('refuses an approved screen before writing any file', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { status: 'approved' });

    await expect(createDesignFromFrame(createInput({ kind: 'existing', screenId: screen.id }))).rejects.toBeInstanceOf(ScreenLockedError);
    expect(await filesIn(screen.id)).toEqual([]);
  });
});

describe('resyncDesignFromFrame', () => {
  it('refuses a stale expectedPoolVersion, leaving the pool and no temp file', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const { designId } = await createDesignFromFrame(createInput({ kind: 'existing', screenId: screen.id }));
    const before = await prisma.figmaSnapshot.findUniqueOrThrow({ where: { designId } });

    await expect(resyncDesignFromFrame({
      actor: { userId: 'test-user', via: 'ui' as const }, designId, prepared: prepareFrame(loginFrame()), image: Buffer.from('png-2'), hashes: HASHES,
      expectedPoolVersion: new Date(before.poolVersion.getTime() - 1000),
    })).rejects.toMatchObject({ code: 'pool_changed' });

    const after = await prisma.figmaSnapshot.findUniqueOrThrow({ where: { designId } });
    expect(after.poolVersion.getTime()).toBe(before.poolVersion.getTime());
    expect(await filesIn(screen.id)).toEqual([`${designId}.png`]);
  });

  it('REST resync clears plugin hashes, so the plugin shows Unknown instead of a false In sync', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const { designId } = await createDesignFromFrame(createInput({ kind: 'existing', screenId: screen.id }));

    await resyncDesignFromFrame({ actor: { userId: 'test-user', via: 'ui' as const }, designId, prepared: prepareFrame(loginFrame()), image: Buffer.from('png-2'), hashes: null });

    const snapshot = await prisma.figmaSnapshot.findUniqueOrThrow({ where: { designId } });
    expect(snapshot).toMatchObject({ structureHash: null, visualHash: null });
  });

  it('accepts the current expectedPoolVersion and stores the new hashes', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const { designId } = await createDesignFromFrame({ ...createInput({ kind: 'existing', screenId: screen.id }), hashes: null });
    const before = await prisma.figmaSnapshot.findUniqueOrThrow({ where: { designId } });

    const result = await resyncDesignFromFrame({
      actor: { userId: 'test-user', via: 'ui' as const }, designId, prepared: prepareFrame(loginFrame()), image: Buffer.from('png-2'), hashes: HASHES, expectedPoolVersion: before.poolVersion,
    });

    expect(result.candidateCount).toBe(prepareFrame(loginFrame()).candidates.length);
    const snapshot = await prisma.figmaSnapshot.findUniqueOrThrow({ where: { designId } });
    expect(snapshot).toMatchObject({ structureHash: HASHES.structure, visualHash: HASHES.visual });
    expect(snapshot.poolVersion.getTime()).toBe(result.checkedAt.getTime());
  });
});
