import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/cache', () => ({ revalidatePath: () => {} }));

const { computeFrameHashes, PLUGIN_MAX_IMAGE_BYTES } = await import('@screen-spec/shared');
const { prisma } = await import('@/lib/prisma');
const create = await import('@/app/api/plugin/designs/route');
const sync = await import('@/app/api/plugin/designs/[designId]/sync/route');
const { createTestProject, createTestScreen } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { FIGMA_FILE_KEY, LOGIN_ROOT_ID, expectedDims, fakePng, loginFrame, toPluginTree } = await import('../support/figma-fixtures');
const { createPluginActor, pluginRequest, routeContext } = await import('../support/plugin-api');

let uploads: string;
let key: string;
const dims = expectedDims(loginFrame());
const tree = () => toPluginTree(loginFrame());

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

function upload(meta: unknown, treeBody: unknown, image: Buffer): RequestInit {
  const form = new FormData();
  form.set('meta', JSON.stringify(meta));
  form.set('tree', JSON.stringify(treeBody));
  form.set('image', new Blob([new Uint8Array(image)], { type: 'image/png' }), 'frame.png');
  return { method: 'POST', body: form };
}

function createMeta(projectId: string, target: unknown) {
  return { projectId, fileKey: FIGMA_FILE_KEY, frameNodeId: LOGIN_ROOT_ID, label: '', target };
}

async function postCreate(meta: unknown, image = fakePng(dims.width, dims.height)) {
  return create.POST(pluginRequest(key, '/designs', upload(meta, tree(), image)), routeContext({}));
}

async function postSync(designId: string, expectedPoolVersion: string, image = fakePng(dims.width, dims.height)) {
  return sync.POST(pluginRequest(key, `/designs/${designId}/sync`, upload({ expectedPoolVersion }, tree(), image)), routeContext({ designId }));
}

const sha = async (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

describe('POST /designs', () => {
  it('creates a design in an existing screen with server-computed hashes and the PNG on disk', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const image = fakePng(dims.width, dims.height);

    const res = await postCreate(createMeta(project.id, { screenId: screen.id }), image);

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.screenId).toBe(screen.id);
    const snapshot = await prisma.figmaSnapshot.findUniqueOrThrow({ where: { designId: body.designId } });
    const hashes = await computeFrameHashes(tree(), sha);
    expect(snapshot).toMatchObject({ structureHash: hashes.structure, visualHash: hashes.visual, frameNodeId: LOGIN_ROOT_ID });
    expect(await readFile(path.join(uploads, screen.id, `${body.designId}.png`))).toEqual(image);
    const revision = await prisma.designRevision.findFirstOrThrow({ where: { designId: body.designId } });
    expect(revision).toMatchObject({ number: 1, kind: 'created', via: 'plugin' });
    expect(await readFile(path.join(uploads, screen.id, 'rev', `${revision.id}.png`))).toEqual(image);
  });

  it('stores the same hashes the plugin computed client-side when nodes carry a populated visual object', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const rich = tree();
    const visual = {
      fills: [{ type: 'SOLID', color: { r: 0.1, g: 0.2, b: 0.3 }, opacity: 0.5 }],
      strokes: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }],
      effects: [{ type: 'DROP_SHADOW', radius: 4, offset: { x: 0, y: 2 } }],
      opacity: 0.8,
      fontName: { family: 'Inter', style: 'Bold' },
      fontSize: 16,
    };
    const decorate = (node: { visual?: unknown; children?: unknown[] }) => {
      node.visual = visual;
      node.children?.forEach((child) => decorate(child as { visual?: unknown; children?: unknown[] }));
    };
    decorate(rich);

    const res = await create.POST(
      pluginRequest(key, '/designs', upload(createMeta(project.id, { screenId: screen.id }), rich, fakePng(dims.width, dims.height))),
      routeContext({}),
    );

    expect(res.status).toBe(200);
    const snapshot = await prisma.figmaSnapshot.findUniqueOrThrow({ where: { designId: (await res.json()).designId } });
    const expected = await computeFrameHashes(rich, sha);
    expect(snapshot).toMatchObject({ structureHash: expected.structure, visualHash: expected.visual });
  });

  it('creates the screen too for a newScreen target', async () => {
    const project = await createTestProject();

    const res = await postCreate(createMeta(project.id, { newScreen: { code: 'Ad_L_001', name: 'Login' } }));

    const body = await res.json();
    expect(await prisma.screen.findUniqueOrThrow({ where: { id: body.screenId } })).toMatchObject({ screenId: 'Ad_L_001', name: 'Login' });
  });

  it('accepts a PNG 1px off the rounded frame size and refuses one 2px off', async () => {
    const project = await createTestProject();
    const ok = await createTestScreen(project.id, { screenId: 'OK' });
    const bad = await createTestScreen(project.id, { screenId: 'BAD' });

    const accepted = await postCreate(createMeta(project.id, { screenId: ok.id }), fakePng(dims.width + 1, dims.height));
    const refused = await postCreate(createMeta(project.id, { screenId: bad.id }), fakePng(dims.width + 2, dims.height));

    expect(accepted.status).toBe(200);
    expect(refused.status).toBe(422);
    expect((await refused.json()).error.code).toBe('image_size_mismatch');
    expect(await prisma.design.count({ where: { screenId: bad.id } })).toBe(0);
  });

  it('refuses a newScreen target with a 2px-off PNG and creates no Screen', async () => {
    const project = await createTestProject();
    const before = await prisma.screen.count();

    const res = await postCreate(createMeta(project.id, { newScreen: { code: 'NEW_1', name: 'New' } }), fakePng(dims.width + 2, dims.height));

    expect([res.status, (await res.json()).error.code]).toEqual([422, 'image_size_mismatch']);
    expect(await prisma.screen.count()).toBe(before);
  });

  it('refuses a request whose declared content-length exceeds 30 MB with 413 before reading the body', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const init = upload(createMeta(project.id, { screenId: screen.id }), tree(), fakePng(dims.width, dims.height));
    const req = pluginRequest(key, '/designs', init);
    req.headers.set('content-length', String(31 * 1024 * 1024));

    const res = await create.POST(req, routeContext({}));

    expect([res.status, (await res.json()).error.code]).toEqual([413, 'image_too_large']);
  });

  it('answers a duplicate with 409 duplicate, a taken code with 409 screen_code_taken, an approved screen with 423', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { screenId: 'Ad_L_001' });
    const approved = await createTestScreen(project.id, { screenId: 'Ad_L_002', status: 'approved' });
    await postCreate(createMeta(project.id, { screenId: screen.id }));

    const duplicate = await postCreate(createMeta(project.id, { screenId: screen.id }));
    const taken = await postCreate(createMeta(project.id, { newScreen: { code: 'Ad_L_001', name: 'Again' } }));
    const locked = await postCreate(createMeta(project.id, { screenId: approved.id }));

    expect([duplicate.status, (await duplicate.json()).error.code]).toEqual([409, 'duplicate']);
    expect([taken.status, (await taken.json()).error.code]).toEqual([409, 'screen_code_taken']);
    expect([locked.status, (await locked.json()).error.code]).toEqual([423, 'screen_locked']);
    expect((await readdir(path.join(uploads, screen.id))).filter((f) => f !== 'rev')).toHaveLength(1);
    expect(await readdir(path.join(uploads, screen.id, 'rev'))).toHaveLength(1);
  });

  it('refuses a screen from another project with 404 and an oversize image with 413', async () => {
    const project = await createTestProject();
    const foreign = await createTestScreen((await createTestProject()).id);
    const screen = await createTestScreen(project.id);

    const notFound = await postCreate(createMeta(project.id, { screenId: foreign.id }));
    const tooLarge = await postCreate(createMeta(project.id, { screenId: screen.id }), Buffer.alloc(PLUGIN_MAX_IMAGE_BYTES + 1));

    expect(notFound.status).toBe(404);
    expect([tooLarge.status, (await tooLarge.json()).error.code]).toEqual([413, 'image_too_large']);
  });
});

describe('POST /designs/:designId/sync', () => {
  async function seed(screenId: string, projectId: string) {
    const res = await postCreate(createMeta(projectId, { screenId }));
    return (await res.json()).designId as string;
  }

  it('updates the design and returns the new pool version', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const designId = await seed(screen.id, project.id);
    const before = await prisma.figmaSnapshot.findUniqueOrThrow({ where: { designId } });

    const res = await postSync(designId, before.poolVersion.toISOString());

    expect(res.status).toBe(200);
    const body = await res.json();
    const after = await prisma.figmaSnapshot.findUniqueOrThrow({ where: { designId } });
    expect(body.poolVersion).toBe(after.poolVersion.toISOString());
    expect(after.poolVersion.getTime()).toBeGreaterThan(before.poolVersion.getTime());
  });

  it('stale expectedPoolVersion is refused with 409 pool_changed', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const designId = await seed(screen.id, project.id);
    const before = await prisma.figmaSnapshot.findUniqueOrThrow({ where: { designId } });

    const res = await postSync(designId, new Date(before.poolVersion.getTime() - 60_000).toISOString());

    expect([res.status, (await res.json()).error.code]).toEqual([409, 'pool_changed']);
  });

  it('sync touches only the target design when one frame is a design in two screens', async () => {
    const project = await createTestProject();
    const a = await createTestScreen(project.id, { screenId: 'A' });
    const b = await createTestScreen(project.id, { screenId: 'B' });
    const designA = await seed(a.id, project.id);
    const designB = await seed(b.id, project.id);
    const bBefore = await prisma.figmaSnapshot.findUniqueOrThrow({ where: { designId: designB } });
    const aBefore = await prisma.figmaSnapshot.findUniqueOrThrow({ where: { designId: designA } });

    await postSync(designA, aBefore.poolVersion.toISOString());

    const bAfter = await prisma.figmaSnapshot.findUniqueOrThrow({ where: { designId: designB } });
    expect(bAfter.poolVersion.getTime()).toBe(bBefore.poolVersion.getTime());
  });
});
