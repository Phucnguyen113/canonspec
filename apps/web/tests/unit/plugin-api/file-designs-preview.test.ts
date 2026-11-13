import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/cache', () => ({ revalidatePath: () => {} }));

const { extractNodes } = await import('@screen-spec/shared');
const { prisma } = await import('@/lib/prisma');
const { createDesignFromFrame, prepareFrame } = await import('@/lib/design-ingest');
const fileDesigns = await import('@/app/api/plugin/files/[fileKey]/designs/route');
const preview = await import('@/app/api/plugin/designs/preview/route');
const { createTestNode, createTestProject, createTestScreen } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { FIGMA_FILE_KEY, LOGIN_ROOT_ID, loginFrame, toPluginTree, withHidden } = await import('../support/figma-fixtures');
const { createPluginActor, pluginRequest, routeContext } = await import('../support/plugin-api');

let uploads: string;
let key: string;

beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-plugin-'));
  process.env.UPLOADS_DIR = uploads;
});

afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});

beforeEach(async () => {
  await resetUnitTestDb();
  key = (await createPluginActor('editor')).key;
});

async function seedDesign(screenId: string, hashes: { structure: string; visual: string } | null = null) {
  return createDesignFromFrame({
    actor: { userId: 'test-user', via: 'ui' },
    target: { kind: 'existing', screenId }, fileKey: FIGMA_FILE_KEY, prepared: prepareFrame(loginFrame()),
    image: Buffer.from('png'), label: '', hashes,
  });
}

function postPreview(body: unknown) {
  return preview.POST(
    pluginRequest(key, '/designs/preview', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    routeContext({}),
  );
}

describe('GET /files/:fileKey/designs', () => {
  it('lists every design of the file in the project, including one frame imported into two screens', async () => {
    const project = await createTestProject();
    const a = await createTestScreen(project.id, { screenId: 'A_001' });
    const b = await createTestScreen(project.id, { screenId: 'B_001' });
    const other = await createTestScreen((await createTestProject()).id, { screenId: 'X_001' });
    const first = await seedDesign(a.id, { structure: 'v1:s', visual: 'v1:v' });
    const second = await seedDesign(b.id);
    await seedDesign(other.id);

    const res = await fileDesigns.GET(
      pluginRequest(key, `/files/${FIGMA_FILE_KEY}/designs?projectId=${project.id}`),
      routeContext({ fileKey: FIGMA_FILE_KEY }),
    );

    const body = await res.json();
    expect(body.designs.map((d: { designId: string }) => d.designId)).toEqual([first.designId, second.designId]);
    expect(body.designs[0]).toMatchObject({
      label: loginFrame().name, frameNodeId: LOGIN_ROOT_ID, structureHash: 'v1:s', visualHash: 'v1:v',
      screen: { id: a.id, code: 'A_001', status: 'draft' }, driftSummary: null,
    });
    expect(body.designs[1]).toMatchObject({ structureHash: null, visualHash: null });
  });

  it('requires projectId', async () => {
    const res = await fileDesigns.GET(pluginRequest(key, `/files/${FIGMA_FILE_KEY}/designs`), routeContext({ fileKey: FIGMA_FILE_KEY }));

    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('invalid_request');
  });
});

describe('POST /designs/preview', () => {
  it('returns the drift summary and the pool version, and persists the summary for the web app badge', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const { designId } = await seedDesign(screen.id);

    const res = await postPreview({ designId, tree: toPluginTree(loginFrame()) });

    expect(res.status).toBe(200);
    const body = await res.json();
    const snapshot = await prisma.figmaSnapshot.findUniqueOrThrow({ where: { designId } });
    expect(body).toEqual({ summary: snapshot.driftSummary, poolVersion: snapshot.poolVersion.toISOString() });
    expect(body.summary.willGoStale).toBe(0);
  });

  it('counts an anchor on a now-hidden layer as willGoStale', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const { designId } = await seedDesign(screen.id);
    const mail = extractNodes(loginFrame()).candidates.find((c) => c.figmaName === '2_Mail')!;
    await createTestNode(screen.id, { designId, figmaNodeId: mail.figmaNodeId, bbox: mail.bbox, anchorStatus: 'confirmed' });

    const res = await postPreview({ designId, tree: toPluginTree(withHidden(loginFrame(), mail.figmaNodeId)) });

    expect((await res.json()).summary.willGoStale).toBe(1);
  });

  it('refuses a tree whose root is not the design\'s frame', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const { designId } = await seedDesign(screen.id);

    const res = await postPreview({ designId, tree: { ...toPluginTree(loginFrame()), id: '9:9' } });

    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('invalid_request');
  });

  it('refuses a malformed tree and an unknown design', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const { designId } = await seedDesign(screen.id);

    expect((await postPreview({ designId, tree: { id: LOGIN_ROOT_ID } })).status).toBe(400);
    expect((await postPreview({ designId: 'nope', tree: toPluginTree(loginFrame()) })).status).toBe(404);
  });
});
