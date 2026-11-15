// POST .../designs/[designId]/revisions/[number]/restore: auth, dry run, apply, refusals, rate
// limit. The renderer is stubbed; the restore core itself is covered in restore.test.ts.
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const session: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  getOptionalSession: async () => session.current,
}));
vi.mock('@/lib/design-ingest/html/render', async () => {
  const sharp = (await import('sharp')).default;
  return {
    renderHtmlSections: async (_html: string, requests: { index: number | null; label: string; width: number }[]) =>
      Promise.all(
        requests.map(async (r) => ({
          index: r.index,
          label: r.label,
          png: await sharp({ create: { width: r.width * 2, height: 600, channels: 3, background: '#fff' } }).png().toBuffer(),
          rect: { x: 0, y: 0, w: r.width, h: 300 },
          elements: [],
        })),
      ),
  };
});

const { prisma } = await import('@/lib/prisma');
const { revalidatePath } = await import('next/cache');
const { resetRateLimits } = await import('@/lib/rate-limit');
const { POST: createHtml } = await import('@/app/api/screens/[screenId]/designs/html/route');
const { POST: replaceHtml } = await import('@/app/api/screens/[screenId]/designs/html/replace/route');
const { POST: restore } = await import('@/app/api/screens/[screenId]/designs/[designId]/revisions/[number]/restore/route');
const { actorFor, createTestNode, createTestProject, createTestScreen, createTestUser, grantProject } = await import('../support/fixtures');
const { restorableRevisionNumbers } = await import('@/lib/design-history/restore');
const { resetUnitTestDb } = await import('../support/reset-db');

let uploads: string;
beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-restore-route-'));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  await resetUnitTestDb();
  resetRateLimits();
  vi.mocked(revalidatePath).mockClear();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  session.current = actorFor(await createTestUser({ role: 'editor' }));
});
afterEach(() => {
  warn.mockRestore();
  vi.unstubAllEnvs();
});

const V1 = '<!doctype html><html><head><meta charset="utf-8"><title>Shop</title></head><body><section data-design="Home"><button>Buy</button></section></body></html>';
const V2 = V1.replace('Buy', 'Buy now');
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

function formRequest(fields: Record<string, string | File>) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return new Request('http://localhost/x', { method: 'POST', body: form });
}
const htmlFile = (text: string) => new File([text], 'page.html', { type: 'text/html' });
const jsonRequest = (body: unknown) => new Request('http://localhost/x', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
const call = (screenId: string, designId: string, number: number | string, body: unknown = {}) =>
  restore(jsonRequest(body), { params: Promise.resolve({ screenId, designId, number: String(number) }) });

/** v1 = V1 at 1440, v2 = V2 at 800 (a different render, so v1 differs from the newest). */
async function seedTwoVersions() {
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  const params = { params: Promise.resolve({ screenId: screen.id }) };
  expect((await createHtml(formRequest({ file: htmlFile(V1), width: '1440', sections: '[0]' }), params)).status).toBe(200);
  expect((await replaceHtml(formRequest({ file: htmlFile(V2), width: '800' }), params)).status).toBe(200);
  const design = await prisma.design.findFirstOrThrow({ where: { screenId: screen.id } });
  return { project, screen, design };
}
const revisionsOf = (designId: string) => prisma.designRevision.findMany({ where: { designId }, orderBy: { number: 'asc' } });
const snapshot = async (screenId: string) =>
  JSON.stringify({ designs: await prisma.design.findMany({ where: { screenId } }), revisions: await prisma.designRevision.findMany({ where: { screenId } }) });

describe('restore route', () => {
  it('a dry run returns the summary with the sourceHash it saw and writes nothing', async () => {
    const { screen, design } = await seedTwoVersions();
    const before = await snapshot(screen.id);
    vi.mocked(revalidatePath).mockClear();
    const res = await call(screen.id, design.id, 1, { dryRun: true, locale: 'en' });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.revertedFrom).toBe(1);
    expect(body.sourceHash).toBe(sha(V2));
    expect(body.designs.map((d: { label: string; action: string }) => [d.label, d.action])).toEqual([['Home', 'replaced']]);
    expect(body.names).toEqual({});
    expect(body.rendered).toBeUndefined();
    expect(await snapshot(screen.id)).toBe(before);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('apply writes a reverted revision, restores the old file and revalidates', async () => {
    const { screen, design } = await seedTwoVersions();
    const dry = await (await call(screen.id, design.id, 1, { dryRun: true })).json();
    const res = await call(screen.id, design.id, 1, { expectedSourceHash: dry.sourceHash });
    expect(res.status).toBe(200);
    expect((await res.json()).revertedFrom).toBe(1);
    const revisions = await revisionsOf(design.id);
    expect(revisions.map((r) => [r.number, r.kind, r.revertedFrom])).toEqual([[1, 'created', null], [2, 'replaced', null], [3, 'reverted', 1]]);
    expect((await prisma.design.findUniqueOrThrow({ where: { id: design.id } })).sourceHash).toBe(sha(V1));
    expect(revalidatePath).toHaveBeenCalledWith('/', 'layout');
  });

  it('pendingReview counts anchors still suggested or stale, in the dry run and after apply', async () => {
    const { screen, design } = await seedTwoVersions();
    await createTestNode(screen.id, { designId: design.id, anchorStatus: 'suggested', figmaNodeId: 'html:node:x' });
    const dry = await (await call(screen.id, design.id, 1, { dryRun: true })).json();
    expect(dry.pendingReview).toBeGreaterThanOrEqual(1);
    const body = await (await call(screen.id, design.id, 1, { expectedSourceHash: dry.sourceHash })).json();
    const pending = await prisma.node.count({ where: { designId: design.id, anchorStatus: { in: ['suggested', 'stale'] } } });
    expect(pending).toBeGreaterThanOrEqual(1);
    expect(body.pendingReview).toBe(pending);
    expect(dry.pendingReview).toBe(body.pendingReview);
  });

  it('pendingReview is 0 when no anchor on the design waits', async () => {
    const { screen, design } = await seedTwoVersions();
    const dry = await (await call(screen.id, design.id, 1, { dryRun: true })).json();
    expect(dry.pendingReview).toBe(0);
    expect((await (await call(screen.id, design.id, 1, { expectedSourceHash: dry.sourceHash })).json()).pendingReview).toBe(0);
  });

  it('an expectedSourceHash that is out of date -> 409 source_changed', async () => {
    const { screen, design } = await seedTwoVersions();
    const res = await call(screen.id, design.id, 1, { expectedSourceHash: 'stale' });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('source_changed');
  });

  it('a backfill revision -> 409 revision_not_restorable with the restore copy, logged', async () => {
    const { screen, design } = await seedTwoVersions();
    await prisma.designRevision.update({ where: { designId_number: { designId: design.id, number: 1 } }, data: { via: 'backfill', sectionLabel: null, renderWidth: null, sourceHash: null } });
    const res = await call(screen.id, design.id, 1);
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body.code).toBe('revision_not_restorable');
    expect(body.message).toContain('can be compared but not restored');
    expect(warn).toHaveBeenCalledWith('[html-design] rejected', expect.any(String));
  });

  it('the newest version -> 409 revision_is_current; an unknown one -> 404', async () => {
    const { screen, design } = await seedTwoVersions();
    const current = await call(screen.id, design.id, 2);
    expect(current.status).toBe(409);
    expect((await current.json()).code).toBe('revision_is_current');
    const unknown = await call(screen.id, design.id, 9);
    expect(unknown.status).toBe(404);
    expect((await unknown.json()).code).toBe('revision_not_found');
  });

  it('no session -> 401, params never read', async () => {
    session.current = null;
    const params = { get params(): Promise<never> { throw new Error('params read'); } };
    expect((await restore(jsonRequest({}), params as never)).status).toBe(401);
  });

  it('a viewer or a reviewer is refused (404), and nothing is written', async () => {
    const { project, screen, design } = await seedTwoVersions();
    const before = await snapshot(screen.id);
    const viewer = await createTestUser({ role: 'member', grantExisting: false });
    await grantProject(viewer.id, project.id, []);
    session.current = actorFor(viewer);
    expect((await call(screen.id, design.id, 1)).status).toBe(404);
    const reviewer = await createTestUser({ role: 'reviewer', grantExisting: false });
    await grantProject(reviewer.id, project.id, ['reviewer']);
    session.current = actorFor(reviewer);
    expect((await call(screen.id, design.id, 1)).status).toBe(404);
    expect(await snapshot(screen.id)).toBe(before);
  });

  it("another screen's design -> 404", async () => {
    const { project, design } = await seedTwoVersions();
    const other = await createTestScreen(project.id);
    expect((await call(other.id, design.id, 1)).status).toBe(404);
  });

  it('an approved screen -> 409 screen_locked', async () => {
    const { screen, design } = await seedTwoVersions();
    await prisma.screen.update({ where: { id: screen.id }, data: { status: 'approved' } });
    const res = await call(screen.id, design.id, 1);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('screen_locked');
  });

  it('a body that is not JSON -> 400', async () => {
    const { screen, design } = await seedTwoVersions();
    const res = await restore(new Request('http://localhost/x', { method: 'POST', body: 'nope' }), { params: Promise.resolve({ screenId: screen.id, designId: design.id, number: '1' }) });
    expect(res.status).toBe(400);
  });

  it('the 11th render in 600s -> 429 with Retry-After, even with RATE_LIMIT_MODE=log', async () => {
    vi.stubEnv('RATE_LIMIT_MODE', 'log');
    const { screen, design } = await seedTwoVersions();
    // The create and the replace spent two renders.
    for (let i = 0; i < 8; i++) expect((await call(screen.id, design.id, 1, { dryRun: true })).status).toBe(200);
    const res = await call(screen.id, design.id, 1, { dryRun: true });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBeTruthy();
    expect(warn).toHaveBeenCalledWith('[html-design] rejected', expect.stringContaining('render rate limit'));
  });
});

describe('restorableRevisionNumbers', () => {
  it('lists the older versions that kept their render settings, for html designs only', async () => {
    const { design } = await seedTwoVersions();
    expect(await restorableRevisionNumbers([{ id: design.id, source: 'html' }])).toEqual({ [design.id]: [1] });
    expect(await restorableRevisionNumbers([{ id: design.id, source: 'figma' }])).toEqual({});
    await prisma.designRevision.update({ where: { designId_number: { designId: design.id, number: 1 } }, data: { sectionLabel: null, renderWidth: null, sourceHash: null } });
    expect(await restorableRevisionNumbers([{ id: design.id, source: 'html' }])).toEqual({ [design.id]: [] });
  });
});
