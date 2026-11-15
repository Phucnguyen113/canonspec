// Characterization tests for the three REST-backed Figma actions (2026-10-02-figma-plugin-sync,
// Task 1). They pin what the web app does TODAY, before lib/design-ingest takes over the persist
// halves -- so they were written green against the old code and must stay green after every
// later task. Figma itself is mocked at lib/figma/client: the real tree fixture goes in, a fixed
// byte string stands in for the PNG.
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FigmaNode } from '@screen-spec/shared';

const actorRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };
const figma: { frame: FigmaNode | null; image: Buffer; rateLimited: boolean } = {
  frame: null,
  image: Buffer.from('png-v1'),
  rateLimited: false,
};

vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  requireRole: async () => {
    if (!actorRef.current) throw new Error('test actor not set');
    return actorRef.current;
  },
  requireSession: async () => {
    if (!actorRef.current) throw new Error('test actor not set');
    return actorRef.current;
  },
  getOptionalSession: async () => actorRef.current,
}));
vi.mock('@/lib/figma/token', () => ({ decryptFigmaToken: () => 'figd_test' }));
vi.mock('@/lib/figma/client', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/figma/client')>();
  return {
    ...real,
    resolveScreenFrame: async () => {
      if (figma.rateLimited) throw new real.FigmaRateLimitError();
      const frame = figma.frame!;
      return { frame, corrected: false, requested: { id: frame.id, name: frame.name, type: frame.type } };
    },
    getImage: async () => figma.image,
  };
});

const { extractNodes } = await import('@screen-spec/shared');
const { prisma } = await import('@/lib/prisma');
const { importFigmaFrame } = await import('@/lib/actions/figma-import');
const { checkDesignDrift } = await import('@/lib/actions/design-drift');
const { resyncDesign } = await import('@/lib/actions/design-resync');
const { SCREEN_LOCKED_MESSAGE } = await import('@/lib/screen-editable');
const { actorFor, createTestNode, createTestProject, createTestScreen, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { FIGMA_FILE_KEY, LOGIN_ROOT_ID, expectedDims, loginFrame, withoutNode } = await import('../support/figma-fixtures');

let uploads: string;

beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-uploads-'));
  process.env.UPLOADS_DIR = uploads;
});

afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});

beforeEach(async () => {
  await resetUnitTestDb();
  const user = await createTestUser({ role: 'editor' });
  await prisma.figmaCredential.create({ data: { userId: user.id, encryptedToken: 'ciphertext' } });
  actorRef.current = actorFor(user);
  figma.frame = loginFrame();
  figma.image = Buffer.from('png-v1');
  figma.rateLimited = false;
});

function importForm(nodeId: string, label = ''): FormData {
  const form = new FormData();
  form.set('figmaUrl', `https://www.figma.com/design/${FIGMA_FILE_KEY}/Sample-App?node-id=${nodeId.replace(':', '-')}`);
  form.set('label', label);
  return form;
}

async function importLogin(screenId: string) {
  const state = await importFigmaFrame(screenId, { status: 'idle' }, importForm(LOGIN_ROOT_ID));
  expect(state.status).toBe('success');
  return prisma.design.findFirstOrThrow({
    where: { screenId },
    include: { figmaSnapshot: { include: { candidates: true } } },
  });
}

function candidateNamed(name: string) {
  const found = extractNodes(loginFrame()).candidates.find((c) => c.figmaName === name);
  if (!found) throw new Error(`fixture has no candidate ${name}`);
  return found;
}

describe('importFigmaFrame (REST)', () => {
  it('creates a design, its snapshot and the extracted candidate pool, and writes the PNG', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);

    const state = await importFigmaFrame(screen.id, { status: 'idle' }, importForm(LOGIN_ROOT_ID));

    const expected = extractNodes(loginFrame());
    expect(state).toEqual({
      status: 'success',
      candidateCount: expected.candidates.length,
      totalNodes: expected.totalNodes,
      correctedNotice: undefined,
    });
    const design = await prisma.design.findFirstOrThrow({ where: { screenId: screen.id }, include: { figmaSnapshot: true } });
    expect(design).toMatchObject({
      label: loginFrame().name,
      order: 0,
      figmaFileKey: FIGMA_FILE_KEY,
      figmaNodeId: LOGIN_ROOT_ID,
      backgroundImage: `/api/screens/${screen.id}/designs/${design.id}/background`,
      ...expectedDims(loginFrame()),
    });
    expect(design.figmaSnapshot).toMatchObject({ fileKey: FIGMA_FILE_KEY, frameNodeId: LOGIN_ROOT_ID });
    expect(await prisma.figmaCandidate.count({ where: { snapshotId: design.figmaSnapshot!.id } })).toBe(expected.candidates.length);
    expect(await readFile(path.join(uploads, screen.id, `${design.id}.png`), 'utf8')).toBe('png-v1');
  });

  it('uses the given label and appends after the screen\'s existing designs', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    await prisma.design.create({
      data: { screenId: screen.id, label: 'Existing', order: 0, backgroundImage: '/x', width: 10, height: 10 },
    });

    await importFigmaFrame(screen.id, { status: 'idle' }, importForm(LOGIN_ROOT_ID, 'Error state'));

    const design = await prisma.design.findFirstOrThrow({ where: { screenId: screen.id, figmaNodeId: LOGIN_ROOT_ID } });
    expect(design.label).toBe('Error state');
    expect(design.order).toBe(1);
  });

  it('refuses a second import of the same frame into the same screen', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    await importLogin(screen.id);

    const state = await importFigmaFrame(screen.id, { status: 'idle' }, importForm(LOGIN_ROOT_ID));

    expect(state.status).toBe('error');
    expect(state.status === 'error' && state.message).toContain('already been imported');
    expect(await prisma.design.count({ where: { screenId: screen.id } })).toBe(1);
  });

  it('reports Figma rate limiting with code rate_limited', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    figma.rateLimited = true;

    const state = await importFigmaFrame(screen.id, { status: 'idle' }, importForm(LOGIN_ROOT_ID));

    expect(state).toMatchObject({ status: 'error', code: 'rate_limited' });
  });

  it('refuses an approved screen with the review-lock message', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { status: 'approved' });

    const state = await importFigmaFrame(screen.id, { status: 'idle' }, importForm(LOGIN_ROOT_ID));

    expect(state).toEqual({ status: 'error', message: SCREEN_LOCKED_MESSAGE });
    expect(await prisma.design.count()).toBe(0);
  });

  it('asks for a Figma token when the user has none', async () => {
    await prisma.figmaCredential.deleteMany();
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);

    const state = await importFigmaFrame(screen.id, { status: 'idle' }, importForm(LOGIN_ROOT_ID));

    expect(state).toEqual({ status: 'error', message: 'Save a Figma access token first.' });
  });

  it('refuses a frame with nothing to anchor', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    figma.frame = { id: '1:1', name: 'Empty', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 }, children: [] };

    const state = await importFigmaFrame(screen.id, { status: 'idle' }, importForm('1:1'));

    expect(state).toEqual({ status: 'error', message: 'No spec-worthy nodes found in "Empty" (0 of 1 nodes matched).' });
  });
});

describe('checkDesignDrift (REST)', () => {
  it('persists a clean summary when the frame did not change', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const design = await importLogin(screen.id);
    const mail = candidateNamed('2_Mail');
    await createTestNode(screen.id, { designId: design.id, figmaNodeId: mail.figmaNodeId, bbox: mail.bbox, anchorStatus: 'confirmed' });

    const result = await checkDesignDrift(design.id);

    expect(result.status).toBe('ok');
    const summary = { frameResized: false, willGoStale: 0, textChanged: 0, moved: 0, manualNeedsReview: 0, unchanged: 1, newArea: 0 };
    expect(result.status === 'ok' && result.summary).toEqual(summary);
    const snapshot = await prisma.figmaSnapshot.findUniqueOrThrow({ where: { designId: design.id } });
    expect(snapshot.driftSummary).toEqual(summary);
    expect(snapshot.lastCheckedAt).not.toBeNull();
  });

  it('counts an anchor whose layer was deleted as willGoStale', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const design = await importLogin(screen.id);
    const mail = candidateNamed('2_Mail');
    await createTestNode(screen.id, { designId: design.id, figmaNodeId: mail.figmaNodeId, bbox: mail.bbox, anchorStatus: 'confirmed' });
    figma.frame = withoutNode(loginFrame(), mail.figmaNodeId);

    const result = await checkDesignDrift(design.id);

    expect(result.status === 'ok' && result.summary.willGoStale).toBe(1);
  });
});

describe('resyncDesign (REST)', () => {
  it('replaces the pool, keeps a surviving anchor, marks a deleted one stale and bumps poolVersion', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const design = await importLogin(screen.id);
    const mail = candidateNamed('2_Mail');
    const text = extractNodes(loginFrame()).candidates.find((c) => c.textContent && c.figmaNodeId !== mail.figmaNodeId)!;
    const kept = await createTestNode(screen.id, { designId: design.id, figmaNodeId: mail.figmaNodeId, bbox: mail.bbox, anchorStatus: 'confirmed', badgeNumber: 1 });
    const gone = await createTestNode(screen.id, { designId: design.id, figmaNodeId: text.figmaNodeId, bbox: text.bbox, anchorStatus: 'confirmed', badgeNumber: 2 });
    const before = design.figmaSnapshot!.poolVersion;
    figma.frame = withoutNode(loginFrame(), text.figmaNodeId);
    figma.image = Buffer.from('png-v2');

    const result = await resyncDesign(design.id);

    expect(result).toMatchObject({ status: 'ok', bboxUpdated: 1, rematchedToSuggested: 0, stale: 1 });
    expect((await prisma.node.findUniqueOrThrow({ where: { id: kept.id } })).anchorStatus).toBe('confirmed');
    expect((await prisma.node.findUniqueOrThrow({ where: { id: gone.id } })).anchorStatus).toBe('stale');
    const snapshot = await prisma.figmaSnapshot.findUniqueOrThrow({ where: { designId: design.id } });
    expect(snapshot.poolVersion.getTime()).toBeGreaterThan(before.getTime());
    expect(snapshot.driftSummary).toBeNull();
    expect(await prisma.figmaCandidate.count({ where: { snapshotId: snapshot.id } })).toBe(extractNodes(figma.frame!).candidates.length);
    expect(await readFile(path.join(uploads, screen.id, `${design.id}.png`), 'utf8')).toBe('png-v2');
  });

  it('refuses an approved screen and leaves the old image and no temp file behind', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const design = await importLogin(screen.id);
    await prisma.screen.update({ where: { id: screen.id }, data: { status: 'approved' } });
    figma.image = Buffer.from('png-v2');

    const result = await resyncDesign(design.id);

    expect(result).toEqual({ status: 'error', message: SCREEN_LOCKED_MESSAGE });
    // rev/ holds the import's revision image (tests/unit/design-revisions).
    expect((await readdir(path.join(uploads, screen.id))).filter((f) => f !== 'rev')).toEqual([`${design.id}.png`]);
    expect(await readFile(path.join(uploads, screen.id, `${design.id}.png`), 'utf8')).toBe('png-v1');
  });

  it('refuses a design that was not imported from Figma', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const design = await prisma.design.create({
      data: { screenId: screen.id, label: 'Manual', order: 0, backgroundImage: '/x', width: 10, height: 10 },
    });

    const result = await resyncDesign(design.id);

    expect(result).toEqual({ status: 'error', message: 'This design was not imported from Figma -- nothing to resync.' });
  });
});
