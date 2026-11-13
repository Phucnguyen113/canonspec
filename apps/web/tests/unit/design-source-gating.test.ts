// Design.source gating (2026-11-13-html-design-import, Task 2): an html/image design may carry a
// FigmaSnapshot (it holds the candidate pool) but has no Figma frame behind it, so every
// Figma-only path must refuse it without ever talking to Figma or writing anything.
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const actorRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };
const figmaCalls = { resolve: 0, image: 0 };

vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  requireRole: async () => actorRef.current!,
  requireSession: async () => actorRef.current!,
  getOptionalSession: async () => actorRef.current,
}));
vi.mock('@/lib/figma/token', () => ({ decryptFigmaToken: () => 'figd_test' }));
vi.mock('@/lib/figma/client', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/figma/client')>();
  return {
    ...real,
    resolveScreenFrame: async () => {
      figmaCalls.resolve++;
      throw new Error('Figma must not be called');
    },
    getImage: async () => {
      figmaCalls.image++;
      throw new Error('Figma must not be called');
    },
  };
});

const { prisma } = await import('@/lib/prisma');
const { checkDesignDrift } = await import('@/lib/actions/design-drift');
const { resyncDesign } = await import('@/lib/actions/design-resync');
const { IngestError, previewResync } = await import('@/lib/design-ingest');
const sync = await import('@/app/api/plugin/designs/[designId]/sync/route');
const preview = await import('@/app/api/plugin/designs/preview/route');
const { actorFor, createTestFigmaSnapshot, createTestDesign, createTestProject, createTestScreen, createTestUser } = await import('./support/fixtures');
const { resetUnitTestDb } = await import('./support/reset-db');
const { loginFrame, toPluginTree } = await import('./support/figma-fixtures');
const { createPluginActor, pluginRequest, routeContext } = await import('./support/plugin-api');

let uploads: string;
let key: string;

beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-gating-'));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});

beforeEach(async () => {
  await resetUnitTestDb();
  figmaCalls.resolve = 0;
  figmaCalls.image = 0;
  key = (await createPluginActor('editor')).key;
});

async function seedHtmlDesign() {
  const user = await createTestUser({ role: 'admin', githubLogin: 'gate-admin' });
  actorRef.current = actorFor(user);
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  const design = await createTestDesign(screen.id, { source: 'html' });
  const snapshot = await createTestFigmaSnapshot(design.id, { withoutFigmaRef: true });
  await prisma.figmaCredential.create({ data: { userId: user.id, encryptedToken: 'x' } });
  return { design, snapshot };
}

describe('non-figma design', () => {
  it('defaults new designs to source figma', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    expect((await createTestDesign(screen.id)).source).toBe('figma');
  });

  it('checkDesignDrift refuses without calling Figma or writing', async () => {
    const { design, snapshot } = await seedHtmlDesign();

    const result = await checkDesignDrift(design.id);

    expect(result.status).toBe('error');
    expect(figmaCalls.resolve).toBe(0);
    expect((await prisma.figmaSnapshot.findUniqueOrThrow({ where: { id: snapshot.id } })).lastCheckedAt).toBeNull();
  });

  it('resyncDesign refuses without calling Figma or writing', async () => {
    const { design, snapshot } = await seedHtmlDesign();

    const result = await resyncDesign(design.id);

    expect(result.status).toBe('error');
    expect(figmaCalls.resolve).toBe(0);
    expect(figmaCalls.image).toBe(0);
    expect((await prisma.figmaSnapshot.findUniqueOrThrow({ where: { id: snapshot.id } })).poolVersion).toEqual(snapshot.poolVersion);
  });

  it('previewResync throws not_figma', async () => {
    const { design } = await seedHtmlDesign();

    await expect(previewResync(design.id, loginFrame())).rejects.toMatchObject({ code: 'not_figma' });
    await expect(previewResync(design.id, loginFrame())).rejects.toBeInstanceOf(IngestError);
  });

  it('plugin sync answers not_found and writes nothing', async () => {
    const { design, snapshot } = await seedHtmlDesign();
    const form = new FormData();
    form.set('meta', JSON.stringify({ expectedPoolVersion: snapshot.poolVersion.toISOString() }));
    form.set('tree', JSON.stringify(toPluginTree(loginFrame())));
    form.set('image', new Blob([new Uint8Array(Buffer.from('png'))], { type: 'image/png' }), 'frame.png');

    const res = await sync.POST(pluginRequest(key, `/designs/${design.id}/sync`, { method: 'POST', body: form }), routeContext({ designId: design.id }));

    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe('not_found');
    expect(await prisma.figmaCandidate.count()).toBe(0);
  });

  it('plugin preview answers not_found', async () => {
    const { design } = await seedHtmlDesign();

    const res = await preview.POST(
      pluginRequest(key, '/designs/preview', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ designId: design.id, tree: toPluginTree(loginFrame()) }),
      }),
      routeContext({}),
    );

    expect(res.status).toBe(404);
  });
});
