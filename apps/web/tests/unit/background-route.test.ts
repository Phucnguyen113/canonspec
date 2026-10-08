// The background URL never changes when a design is updated (REST "Update from Figma" or the
// Figma plugin's sync rewrite the same file), so a response the browser may reuse without asking
// shows the old image for as long as it is cached -- measured: an hour, after a plugin sync.
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const session: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };

vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  getOptionalSession: async () => session.current,
}));

const { prisma } = await import('@/lib/prisma');
const { GET } = await import('@/app/api/screens/[screenId]/designs/[designId]/background/route');
const { actorFor, createTestProject, createTestScreen, createTestUser } = await import('./support/fixtures');
const { resetUnitTestDb } = await import('./support/reset-db');

let uploads: string;

beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-background-'));
  process.env.UPLOADS_DIR = uploads;
});

afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});

beforeEach(async () => {
  await resetUnitTestDb();
  session.current = actorFor(await createTestUser());
});

async function seedDesign() {
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  const design = await prisma.design.create({
    data: { screenId: screen.id, label: 'D', order: 0, backgroundImage: '/x', width: 10, height: 10 },
  });
  const file = path.join(uploads, screen.id, `${design.id}.png`);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, Buffer.from('png-v1'));
  return { screenId: screen.id, designId: design.id, file };
}

function get(ids: { screenId: string; designId: string }, headers: HeadersInit = {}) {
  return GET(new Request('http://localhost/x', { headers }), { params: Promise.resolve(ids) });
}

describe('GET design background', () => {
  it('makes the browser revalidate instead of reusing a cached copy', async () => {
    const ids = await seedDesign();

    const res = await get(ids);

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-cache');
    expect(res.headers.get('etag')).toBeTruthy();
  });

  it('answers 304 while the file is unchanged, and the new image once it is rewritten', async () => {
    const ids = await seedDesign();
    const etag = (await get(ids)).headers.get('etag')!;

    const unchanged = await get(ids, { 'if-none-match': etag });
    await writeFile(ids.file, Buffer.from('png-v2-after-sync'));
    const later = new Date(Date.now() + 5_000);
    await utimes(ids.file, later, later);
    const rewritten = await get(ids, { 'if-none-match': etag });

    expect(unchanged.status).toBe(304);
    expect(rewritten.status).toBe(200);
    expect(Buffer.from(await rewritten.arrayBuffer()).toString()).toBe('png-v2-after-sync');
    expect(rewritten.headers.get('etag')).not.toBe(etag);
  });

  it('still refuses an anonymous request before touching the file', async () => {
    const ids = await seedDesign();
    session.current = null;

    expect((await get(ids)).status).toBe(401);
  });
});
