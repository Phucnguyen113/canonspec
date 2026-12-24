// The project source page's loader and the "reviewed" action (design 2026-12-22-spec-rewrite §5.9,
// §11; plan part 4 Task 8).
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const sessionRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  requireSession: async () => {
    if (!sessionRef.current) throw new Error('test session not set');
    return sessionRef.current;
  },
  getOptionalSession: async () => sessionRef.current,
}));

const { prisma } = await import('@/lib/prisma');
const { loadSourceOverview } = await import('@/lib/reading/source-overview');
const { markSourceAcksReviewedAction } = await import('@/lib/actions/source-acks');
const { readingStatus } = await import('@/lib/reading/status');
const { writeReadingScreenCore } = await import('@/lib/reading/write-screen');
const { ackSourceChange } = await import('@/lib/reading/ack');
const { importProjectBundle } = await import('@/lib/spec-import/apply-project');
const { makeProjectBundle } = await import('../spec-import/helpers');
const { actorFor, createTestProject, createTestUser, grantProject } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { atCommit, base, C1, C2, run } = await import('./screen-fixture');

let uploads: string;
beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-source-overview-'));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});

let user: Awaited<ReturnType<typeof createTestUser>>;
let projectId: string;
beforeEach(async () => {
  await resetUnitTestDb();
  user = await createTestUser();
  projectId = (await createTestProject()).id;
  sessionRef.current = actorFor(user);
});

const NOTE = 'chỉ sửa lỗi chính tả, nghĩa không đổi';
const B1 = { key: 'B1', name: { vi: 'Ô từ khoá' }, type: 'Textbox' as const, logic: 'Nhập từ khoá.', sources: ['item:B1', 'data:B1'] };

/** Screen sc1 written at C1, then imported at C2 where B1's source changed. */
async function written() {
  await run(user, projectId, atCommit(await base(), C1));
  const r = await writeReadingScreenCore(actorFor(user), { projectId, screen: 'sc1', items: [B1] });
  if (!r.success) throw new Error(r.error);
  await run(user, projectId, atCommit(await base(), C2, { texts: { 'item:B1': 'Từ khoá (đổi)' } }));
}
const setReport = (commit: string, report: unknown) => prisma.sourceSync.updateMany({ where: { projectId, commit }, data: { report: report as object } });
const agentAck = () => prisma.$transaction((tx) => ackSourceChange(tx, actorFor(user), { projectId, screen: 'sc1', elements: [{ kind: 'item', key: 'B1' }], note: NOTE, via: 'agent' }));

describe('loadSourceOverview', () => {
  it('no sync → null', async () => {
    expect(await loadSourceOverview(projectId)).toBeNull();
  });

  it('counts per screen', async () => {
    await written();
    await setReport(C2, {
      exitCode: 2,
      project: { status: 'failed', error: 'boom' },
      screens: [
        { screenId: 'sc1', status: 'written', unclaimed: 3 },
        { screenId: 'sc2', status: 'blocked', error: 'count mismatch', unclaimed: 0 },
      ],
    });
    const out = (await loadSourceOverview(projectId))!;
    const status = await prisma.$transaction((tx) => readingStatus(tx, { projectId, scope: 'sc1' }));
    expect(status.stale).toHaveLength(1);
    expect(status.notRewritten.length).toBeGreaterThan(0);
    expect(out.screens).toEqual([
      {
        screenDbId: expect.any(String),
        screenId: 'sc1',
        name: expect.any(String),
        owned: true,
        stale: status.stale.length,
        staleDropped: 0,
        notRewritten: status.notRewritten.length,
        notShown: status.notShown.length,
        acks: 0,
        acs: 2,
        acsTestableNow: 2,
      },
    ]);
    const project = await prisma.$transaction((tx) => readingStatus(tx, { projectId, scope: '' }));
    expect(out.project).toEqual({ stale: project.stale.filter((s) => s.screen === null).length, notRewritten: project.notRewritten.length, notShown: project.notShown.length, acks: 0 });
    expect(out.last).toEqual({
      project: { status: 'failed', error: 'boom' },
      screens: [
        { screenId: 'sc1', status: 'written', unclaimed: 3 },
        { screenId: 'sc2', status: 'blocked', error: 'count mismatch', unclaimed: 0 },
      ],
    });
    expect(out.syncs.map((s) => s.commit)).toEqual([C2, C1]);
    expect(out.syncs[0]).toMatchObject({ commit: C2, dirty: false, exitCode: 2, finishedAt: expect.any(String) });
    expect(out.syncs[1].exitCode).toBeNull();
  });

  it('a screen item fed by a changed `_common` piece counts in the screen row only', async () => {
    const shared = (logic: string) => makeProjectBundle({ sharedSpecs: [{ key: '_common/loan', name: 'Loan', logic }] });
    await importProjectBundle(actorFor(user), projectId, shared('Loan logic'), { force: false });
    await run(user, projectId, atCommit(await base(), C1));
    const r = await writeReadingScreenCore(actorFor(user), { projectId, screen: 'sc1', items: [{ ...B1, sources: ['item:B1', 'data:B1', '_common/loan#top'] }] });
    if (!r.success) throw new Error(r.error);
    await importProjectBundle(actorFor(user), projectId, shared('Loan logic, changed'), { force: false });

    const out = (await loadSourceOverview(projectId))!;
    expect(out.screens[0].stale).toBe(1);
    expect(out.project.stale).toBe(0);
  });

  it('a report of another shape is not an error', async () => {
    await written();
    expect((await loadSourceOverview(projectId))!.last).toBeNull();
    await setReport(C2, { screens: 'nope' });
    expect((await loadSourceOverview(projectId))!.last).toBeNull();
    await setReport(C2, { screens: [null, { status: 'written' }, { screenId: 'sc1' }] });
    expect((await loadSourceOverview(projectId))!.last).toEqual({ project: { status: 'unknown' }, screens: [{ screenId: 'sc1', status: 'unknown', unclaimed: 0 }] });
  });
});

describe('markSourceAcksReviewedAction', () => {
  it('refuses arguments that are not a project id and a list of ack ids', async () => {
    await written();
    await agentAck();
    const id = (await prisma.sourceAck.findFirstOrThrow({ where: { projectId } })).id;
    const call = (p: unknown, ids: unknown) => markSourceAcksReviewedAction(p as string, ids as string[]);
    for (const ids of [5, {}, null, undefined, 'abc', [], [1], [''], [id, null], Array.from({ length: 501 }, () => id)]) {
      expect(await call(projectId, ids)).toEqual({ error: 'Invalid request.' });
    }
    for (const p of [5, null, {}, '']) expect(await call(p, [id])).toEqual({ error: 'Invalid request.' });
    expect((await prisma.sourceAck.findFirstOrThrow({ where: { projectId } })).reviewedAt).toBeNull();
    expect(await call(projectId, Array.from({ length: 500 }, () => id))).toEqual({ reviewed: 1 });
  });

  it('acks: an editor reviews them, a viewer cannot', async () => {
    await written();
    await agentAck();
    const before = (await loadSourceOverview(projectId))!;
    expect(before.acks.map((a) => [a.elementKey, a.pieceKey, a.via, a.note])).toEqual([['sc1/B1', 'item:B1', 'agent', NOTE]]);
    expect(before.screens[0].acks).toBe(1);
    expect(before.project.acks).toBe(0);
    const ids = before.acks.map((a) => a.id);

    const viewer = await createTestUser({ role: 'viewer', grantExisting: false });
    await grantProject(viewer.id, projectId, []);
    sessionRef.current = actorFor(viewer);
    expect(await markSourceAcksReviewedAction(projectId, ids)).toEqual({ error: expect.any(String) });
    expect((await prisma.sourceAck.findFirstOrThrow({ where: { projectId } })).reviewedAt).toBeNull();

    sessionRef.current = actorFor(user);
    expect(await markSourceAcksReviewedAction(projectId, ['nope'])).toEqual({ error: 'Some of these items no longer exist. Reload the page.' });
    expect(await markSourceAcksReviewedAction(projectId, ids)).toEqual({ reviewed: 1 });
    expect((await loadSourceOverview(projectId))!.acks).toEqual([]);
    expect((await prisma.sourceAck.findFirstOrThrow({ where: { projectId } })).reviewedById).toBe(user.id);
  });
});
