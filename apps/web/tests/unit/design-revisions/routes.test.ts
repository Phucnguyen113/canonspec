// Revision image routes (spec §4): the compare page and the review banner show a revision's PNG
// through these, behind the same access check as the design background. A revision never changes,
// so its image is cached for good; an id the caller may not see answers like one that does not
// exist, and a revision is only ever served under its own screen.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const session: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  getOptionalSession: async () => session.current,
}));

const { prisma } = await import('@/lib/prisma');
const byNumber = await import('@/app/api/screens/[screenId]/designs/[designId]/revisions/[number]/image/route');
const byId = await import('@/app/api/screens/[screenId]/revisions/by-id/[revisionId]/image/route');
const { designRevisionImagePath } = await import('@/lib/uploads');
const { actorFor, createTestDesign, createTestProject, createTestScreen, createTestUser, grantProject } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

let uploads: string;

beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-design-rev-routes-'));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});

let viewer: Awaited<ReturnType<typeof createTestUser>>;

beforeEach(async () => {
  await resetUnitTestDb();
  // The least global role: project access comes only from the grant in screenFor.
  viewer = await createTestUser({ role: 'member', grantExisting: false });
  session.current = actorFor(viewer);
});

async function screenFor(user: { id: string } | null) {
  const project = await createTestProject({ grantExisting: false });
  // An empty grant is the viewer role (viewer is never stored).
  if (user) await grantProject(user.id, project.id, []);
  return createTestScreen(project.id);
}

async function revisionWithImage(design: { id: string | null; screenId: string; label: string }, number: number, bytes = `png-rev-${number}`, pinned = false) {
  const revision = await prisma.designRevision.create({
    data: {
      designId: design.id,
      screenId: design.screenId,
      label: design.label,
      number,
      kind: number === 1 ? 'created' : 'replaced',
      via: 'ui',
      width: 400,
      height: 800,
      imageHash: String(number).repeat(64).slice(0, 64),
      pool: [],
      pinned,
      pinnedAt: pinned ? new Date() : null,
    },
  });
  const file = designRevisionImagePath(design.screenId, revision.id);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, Buffer.from(bytes));
  return revision;
}

const getByNumber = (params: { screenId: string; designId: string; number: string }) =>
  byNumber.GET(new Request('http://localhost/x'), { params: Promise.resolve(params) });
const getById = (params: { screenId: string; revisionId: string }) => byId.GET(new Request('http://localhost/x'), { params: Promise.resolve(params) });

describe('GET revision image by number', () => {
  it('serves a viewer the revision PNG, cached for good', async () => {
    const screen = await screenFor(viewer);
    const design = await createTestDesign(screen.id);
    await revisionWithImage(design, 1);
    await revisionWithImage(design, 2);

    const res = await getByNumber({ screenId: screen.id, designId: design.id, number: '1' });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('png-rev-1');
  });

  it('answers 404 for a design of another screen, even in the same project', async () => {
    const screen = await screenFor(viewer);
    const other = await createTestScreen(screen.projectId, { screenId: 'SCR-OTHER' });
    const design = await createTestDesign(other.id);
    await revisionWithImage(design, 1);

    expect((await getByNumber({ screenId: screen.id, designId: design.id, number: '1' })).status).toBe(404);
  });

  it('answers 404 without access, for an unknown or malformed number, and for a missing file', async () => {
    const hidden = await screenFor(null);
    const hiddenDesign = await createTestDesign(hidden.id);
    await revisionWithImage(hiddenDesign, 1);
    const screen = await screenFor(viewer);
    const design = await createTestDesign(screen.id);
    await prisma.designRevision.create({
      data: { designId: design.id, screenId: screen.id, label: 'D', number: 1, kind: 'created', via: 'ui', width: 1, height: 1, imageHash: 'f'.repeat(64), pool: [] },
    });

    expect((await getByNumber({ screenId: hidden.id, designId: hiddenDesign.id, number: '1' })).status).toBe(404);
    expect((await getByNumber({ screenId: screen.id, designId: design.id, number: '7' })).status).toBe(404);
    expect((await getByNumber({ screenId: screen.id, designId: design.id, number: 'abc' })).status).toBe(404);
    expect((await getByNumber({ screenId: screen.id, designId: design.id, number: '1' })).status).toBe(404);
  });

  it('refuses an anonymous request', async () => {
    const screen = await screenFor(viewer);
    const design = await createTestDesign(screen.id);
    await revisionWithImage(design, 1);
    session.current = null;

    expect((await getByNumber({ screenId: screen.id, designId: design.id, number: '1' })).status).toBe(401);
  });
});

describe('GET revision image by id', () => {
  it('serves the pinned revision of a deleted design', async () => {
    const screen = await screenFor(viewer);
    const design = await createTestDesign(screen.id, { label: 'Login' });
    const pinned = await revisionWithImage(design, 1, 'approved-login', true);
    await prisma.design.delete({ where: { id: design.id } });
    expect((await prisma.designRevision.findUniqueOrThrow({ where: { id: pinned.id } })).designId).toBeNull();

    const res = await getById({ screenId: screen.id, revisionId: pinned.id });

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('approved-login');
  });

  it('never serves a revision under another screen or without access', async () => {
    const screen = await screenFor(viewer);
    const otherScreen = await createTestScreen(screen.projectId, { screenId: 'SCR-OTHER' });
    const design = await createTestDesign(otherScreen.id);
    const revision = await revisionWithImage(design, 1);
    const hidden = await screenFor(null);
    const hiddenDesign = await createTestDesign(hidden.id);
    const hiddenRevision = await revisionWithImage(hiddenDesign, 1);

    expect((await getById({ screenId: screen.id, revisionId: revision.id })).status).toBe(404);
    expect((await getById({ screenId: hidden.id, revisionId: hiddenRevision.id })).status).toBe(404);
    // A screen the caller can see does not open a revision of a screen they cannot.
    expect((await getById({ screenId: screen.id, revisionId: hiddenRevision.id })).status).toBe(404);
    expect((await getById({ screenId: screen.id, revisionId: 'nope' })).status).toBe(404);
  });

  it('refuses an anonymous request', async () => {
    const screen = await screenFor(viewer);
    const design = await createTestDesign(screen.id);
    const revision = await revisionWithImage(design, 1);
    session.current = null;

    expect((await getById({ screenId: screen.id, revisionId: revision.id })).status).toBe(401);
  });
});
