// Spec Component 5.3: the REST actions and the plugin routes share one persist layer, so a design
// must survive a trip through both. Separate from create-sync.test.ts because it mocks the auth
// guard and Figma client for the REST half (requireApiKey stays real for the plugin routes).
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FigmaNode } from '@screen-spec/shared';

const actorRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };
const figma: { frame: FigmaNode | null; image: Buffer } = { frame: null, image: Buffer.from('png-v1') };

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
const create = await import('@/app/api/plugin/designs/route');
const sync = await import('@/app/api/plugin/designs/[designId]/sync/route');
const { actorFor, createTestNode, createTestProject, createTestScreen } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { FIGMA_FILE_KEY, LOGIN_ROOT_ID, expectedDims, fakePng, loginFrame, toPluginTree } = await import('../support/figma-fixtures');
const { createPluginActor, pluginRequest, routeContext } = await import('../support/plugin-api');

let uploads: string;
let key: string;
const dims = expectedDims(loginFrame());

beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-mixed-'));
  process.env.UPLOADS_DIR = uploads;
});

afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});

beforeEach(async () => {
  await resetUnitTestDb();
  const plugin = await createPluginActor('editor');
  key = plugin.key;
  await prisma.figmaCredential.create({ data: { userId: plugin.user.id, encryptedToken: 'ciphertext' } });
  actorRef.current = actorFor(plugin.user);
  figma.frame = loginFrame();
  figma.image = Buffer.from('png-v1');
});

function upload(meta: unknown): RequestInit {
  const form = new FormData();
  form.set('meta', JSON.stringify(meta));
  form.set('tree', JSON.stringify(toPluginTree(loginFrame())));
  form.set('image', new Blob([new Uint8Array(fakePng(dims.width, dims.height))], { type: 'image/png' }), 'frame.png');
  return { method: 'POST', body: form };
}

describe('REST and plugin paths on one design', () => {
  it('REST import then plugin sync: 200, hashes become non-null, a surviving anchor stays confirmed', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const form = new FormData();
    form.set('figmaUrl', `https://www.figma.com/design/${FIGMA_FILE_KEY}/Sample-App?node-id=${LOGIN_ROOT_ID.replace(':', '-')}`);
    form.set('label', '');
    expect((await importFigmaFrame(screen.id, { status: 'idle' }, form)).status).toBe('success');
    const design = await prisma.design.findFirstOrThrow({ where: { screenId: screen.id }, include: { figmaSnapshot: true } });
    expect(design.figmaSnapshot).toMatchObject({ structureHash: null, visualHash: null });
    const mail = extractNodes(loginFrame()).candidates.find((c) => c.figmaName === '2_Mail')!;
    const anchored = await createTestNode(screen.id, { designId: design.id, figmaNodeId: mail.figmaNodeId, bbox: mail.bbox, anchorStatus: 'confirmed' });

    const res = await sync.POST(
      pluginRequest(key, `/designs/${design.id}/sync`, upload({ expectedPoolVersion: design.figmaSnapshot!.poolVersion.toISOString() })),
      routeContext({ designId: design.id }),
    );

    expect(res.status).toBe(200);
    const snapshot = await prisma.figmaSnapshot.findUniqueOrThrow({ where: { designId: design.id } });
    expect(snapshot.structureHash).toMatch(/^v1:/);
    expect(snapshot.visualHash).toMatch(/^v1:/);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: anchored.id } })).anchorStatus).toBe('confirmed');
  });

  it('plugin create then REST drift check and resync: both ok, resync clears the hashes', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const res = await create.POST(
      pluginRequest(key, '/designs', upload({ projectId: project.id, fileKey: FIGMA_FILE_KEY, frameNodeId: LOGIN_ROOT_ID, label: '', target: { screenId: screen.id } })),
      routeContext({}),
    );
    expect(res.status).toBe(200);
    const { designId } = await res.json();
    expect((await prisma.figmaSnapshot.findUniqueOrThrow({ where: { designId } })).structureHash).toMatch(/^v1:/);

    const drift = await checkDesignDrift(designId);
    const resync = await resyncDesign(designId);

    expect(drift.status).toBe('ok');
    expect(resync.status).toBe('ok');
    expect(await prisma.figmaSnapshot.findUniqueOrThrow({ where: { designId } })).toMatchObject({ structureHash: null, visualHash: null });
  });
});
