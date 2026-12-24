// The source half of `SpecBundle.reading` (plan part 4 Task 3): links, states, changes, acks,
// pieces and header counts.
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { buildReadingContent } = await import('@/lib/reading/bundle-block');
const { writeReadingScreenCore } = await import('@/lib/reading/write-screen');
const { ackSourceChange, markSourceAcksReviewed } = await import('@/lib/reading/ack');
const { readingStatus } = await import('@/lib/reading/status');
const { runReadingChecks } = await import('@/lib/reading/checks');
const { base, atCommit, run, C1, C2 } = await import('./screen-fixture');
const { actorFor, createTestProject, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

type Input = import('@/lib/reading/write-schema').ReadingScreenInput;
type Block = import('@canonspec/shared').SpecBundleReading;

let uploads: string;
beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-reading-sources-'));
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
});

const REPO = 'https://github.com/acme/spec';
const NOTE = 'chỉ sửa lỗi chính tả, nghĩa không đổi';
const added = 'viết thêm cho test';

/** sc1 as the CLI sends it at `commit`, with only the BR-1 rule. */
async function bundleAt(commit: string, opts: Parameters<typeof atCommit>[2] & { dirty?: boolean } = {}) {
  const b = await base();
  b.rules = opts.without?.includes('BR-1') ? [] : b.rules.slice(0, 1);
  const bundle = atCommit(b, commit, opts);
  bundle.sync = { ...bundle.sync, repoUrl: REPO, ...(opts.dirty ? { dirty: true } : {}) };
  return bundle;
}
const imported = async (commit = C1, opts: Parameters<typeof bundleAt>[1] = {}) => (await run(user, projectId, await bundleAt(commit, opts))).screenDbId;

async function write(input: Omit<Input, 'projectId' | 'screen'>) {
  const r = await writeReadingScreenCore(actorFor(user), { projectId, screen: 'sc1', ...input });
  if (!r.success) throw new Error(r.error);
  return r.data;
}

const A1 = { key: 'A1', name: { vi: 'Nút tìm' }, type: 'Button' as const, logic: 'Bấm để tìm.', sources: ['item:A1'] };
const B1 = { key: 'B1', name: { vi: 'Ô từ khoá' }, type: 'Textbox' as const, logic: 'Nhập từ khoá.', sources: ['item:B1', 'data:B1'] };
const BR1 = { key: 'BR-1', name: 'BR-1', logic: 'Quy tắc một.', sources: ['BR-1'] };

const content = async (screenDbId: string) => (await prisma.$transaction((tx) => buildReadingContent(tx, { screenDbId, onDesign: new Set() })))!;
const card = (r: Block, key: string) => r.cards.find((c) => c.key === key)!;
const ac = (r: Block, key: string) => [...r.cards.flatMap((c) => c.acs), ...r.screenGroup.acs].find((a) => a.key === key)!;
/** Every element of the block: cards, ACs, questions and the screen itself. */
const elements = (r: Block) => [
  ...r.cards,
  ...r.cards.flatMap((c) => [...c.acs, ...c.questions]),
  ...r.screenGroup.acs,
  ...r.screenGroup.questions,
  r.screenMeta,
];
const staleCount = (r: Block) => elements(r).filter((e) => e.state === 'stale' || e.state === 'removed').length;
const notRewrittenCount = (r: Block) =>
  elements(r).filter((e) => e.state === 'notRewritten').length + r.cards.filter((c) => c.state !== 'notRewritten' && c.unrewritten.length > 0).length;
const piece = (key: string) => prisma.sourcePiece.findFirstOrThrow({ where: { projectId, scope: 'sc1', key } });

describe('the reading block, source half', () => {
  it('states after a sync', async () => {
    const screenDbId = await imported();
    await write({ items: [A1, B1], parts: [BR1] });
    const oldText = (await piece('item:B1')).text;
    await imported(C2, { texts: { 'item:B1': 'changed' }, without: ['BR-1'] });
    const r = await content(screenDbId);
    const changedId = (await piece('item:B1')).id;

    expect(card(r, 'B1').state).toBe('stale');
    expect(card(r, 'B1').changes).toEqual([{ piece: changedId, removed: false, oldText, newText: 'changed', oldCommit: C1, newCommit: C2 }]);
    expect(card(r, 'B1').sources).toContainEqual({ piece: changedId, mode: 'rewritten', current: false });
    expect(card(r, 'BR-1').state).toBe('removed');
    expect(card(r, 'BR-1').changes).toMatchObject([{ removed: true, newText: null }]);
    expect(r.pieces[(await piece('BR-1')).id]).toMatchObject({ removed: true, url: expect.stringContaining(`/blob/${C1}/`) });
    expect(card(r, 'A1')).toMatchObject({ state: 'current', changes: [], added: null });
    expect(ac(r, 'AC-1').state).toBe('notRewritten');

    const status = await prisma.$transaction((tx) => readingStatus(tx, { projectId, scope: 'sc1' }));
    expect(status.stale).toHaveLength(2);
    expect(r.counts).toMatchObject({ stale: 2, notShown: status.notShown.length });
    expect(r.counts.stale).toBe(staleCount(r));
    expect(r.warnings.filter((w) => w.check === 'stale')).toEqual([]);
    expect(r.owned).toBe(true);
  });

  it('a screen nothing was rewritten on: not owned, everything current, sources and pieces filled', async () => {
    const screenDbId = await imported();
    const r = await content(screenDbId);
    expect(r.owned).toBe(false);
    expect(card(r, 'B1')).toMatchObject({ state: 'current', unrewritten: [] });
    expect(card(r, 'B1').sources).toContainEqual({ piece: (await piece('item:B1')).id, mode: 'verbatim', current: true });
    expect(r.screenMeta.sources.map((s) => r.pieces[s.piece].key)).toContain('meta');
    expect(r.counts.notRewritten).toBe(0);
  });

  it('unrewritten inside a card', async () => {
    const screenDbId = await imported();
    await write({ items: [{ ...B1, sources: ['item:B1'] }] });
    const r = await content(screenDbId);
    const [data, display] = [await piece('data:B1'), await piece('display:B1')];
    expect([...card(r, 'B1').unrewritten].sort()).toEqual([data.id, display.id].sort());
    expect(r.pieces[data.id].text).toBe('source of data:B1');
    expect(r.pieces[display.id].text).toBe('source of display:B1');
    // A card that is wholly verbatim says so with its state, not piece by piece.
    expect(card(r, 'A1')).toMatchObject({ state: 'notRewritten', unrewritten: [] });
  });

  it('counts what the block shows as not rewritten: elements, and cards with a piece still verbatim', async () => {
    const screenDbId = await imported();
    await write({ items: [{ ...B1, sources: ['item:B1'] }] });
    const r = await content(screenDbId);
    expect(card(r, 'B1')).toMatchObject({ state: 'current', unrewritten: [expect.any(String), expect.any(String)] });
    expect(elements(r).filter((e) => e.state === 'notRewritten').length).toBeGreaterThan(0);
    expect(r.counts.notRewritten).toBe(notRewrittenCount(r));
    expect(r.counts.notRewritten).toBe(elements(r).filter((e) => e.state === 'notRewritten').length + 1);
  });

  it('a stale element with no place in the block is a warning, not a count', async () => {
    const screenDbId = await imported();
    await write({ sections: [{ code: 'B', name: 'Vùng B', sources: ['area:B'] }], items: [B1] });
    await imported(C2, { texts: { 'area:B': 'changed' } });
    const status = await prisma.$transaction((tx) => readingStatus(tx, { projectId, scope: 'sc1' }));
    expect(status.stale.map((s) => [s.kind, s.key])).toEqual([['section', 'B']]);

    const r = await content(screenDbId);
    expect(r.counts.stale).toBe(0);
    expect(staleCount(r)).toBe(0);
    expect(r.warnings).toContainEqual({ check: 'stale', key: 'B', message: 'source changed (shown nowhere in the viewer)' });
  });

  it('a piece cited twice is stored once', async () => {
    const screenDbId = await imported();
    const split = (key: string) => ({ key, title: key, given: `g ${key}`, when: `w ${key}`, then: `t ${key}`, target: 'B1', sources: ['AC-2'] });
    await write({ items: [B1], acs: [split('AC-2.1'), split('AC-2.2')] });
    const r = await content(screenDbId);
    const ac2 = await piece('AC-2');
    expect(Object.entries(r.pieces).filter(([, p]) => p.key === 'AC-2').map(([id]) => id)).toEqual([ac2.id]);
    for (const key of ['AC-2.1', 'AC-2.2']) expect(ac(r, key).sources).toEqual([{ piece: ac2.id, mode: 'rewritten', current: true }]);
    expect(r.pieces[ac2.id]).toEqual({
      key: 'AC-2',
      scope: 'sc1',
      path: ac2.path,
      lineStart: ac2.lineStart,
      lineEnd: ac2.lineEnd,
      url: `${REPO}/blob/${C1}/${ac2.path}?plain=1#L${ac2.lineStart}`,
      text: ac2.text,
      removed: false,
    });
  });

  it('an element written with no source carries its reason', async () => {
    const screenDbId = await imported();
    await write({ items: [{ key: 'B2', name: { vi: 'Gợi ý' }, type: 'Text', section: 'B', logic: 'Hiện gợi ý.', noBox: 'không có', added }] });
    const b2 = card(await content(screenDbId), 'B2');
    expect(b2).toMatchObject({ state: 'current', added, sources: [] });
  });

  it('dirty sync', async () => {
    const screenDbId = await imported(C1, { dirty: true });
    const r = await content(screenDbId);
    expect(Object.values(r.pieces).length).toBeGreaterThan(0);
    for (const p of Object.values(r.pieces)) expect(p.url).toBeNull();
    // The files were not those of C1 (HEAD): the header says `chưa commit`, not the HEAD commit.
    expect(r.source!.commit).toBeNull();
  });

  it('a change read from uncommitted files has no commit; the old side, read from a commit, keeps it', async () => {
    const screenDbId = await imported();
    await write({ items: [A1, B1] });
    await imported(C2, { texts: { 'item:B1': 'changed' }, dirty: true });
    const r =await content(screenDbId);
    expect(card(r, 'B1').changes).toMatchObject([{ newText: 'changed', oldCommit: C1, newCommit: null }]);
    expect(r.source!.commit).toBeNull();
  });

  it('a change from text read uncommitted to a commit: the old side has no commit (also in get_source\'s status)', async () => {
    const screenDbId = await imported(C1, { dirty: true });
    await write({ items: [A1, B1] });
    await imported(C2, { texts: { 'item:B1': 'changed' } });
    const r = await content(screenDbId);
    expect(card(r, 'B1').changes).toMatchObject([{ newText: 'changed', oldCommit: null, newCommit: C2 }]);
    expect(r.source!.commit).toBe(C2);
    const status = await prisma.$transaction((tx) => readingStatus(tx, { projectId, scope: 'sc1' }));
    expect(status.stale.flatMap((s) => s.pieces).find((p) => p.key === 'item:B1')).toMatchObject({ oldCommit: null, newCommit: C2 });
  });

  it('old text unknown', async () => {
    const screenDbId = await imported();
    await write({ items: [B1] });
    await imported(C2, { texts: { 'item:B1': 'changed' } });
    await prisma.sourcePieceRevision.deleteMany({ where: { pieceId: (await piece('item:B1')).id } });
    const b1 = card(await content(screenDbId), 'B1');
    expect(b1.changes).toMatchObject([{ oldText: null, newText: 'changed', oldCommit: null }]);
  });

  it('acks', async () => {
    const screenDbId = await imported();
    await write({ items: [{ ...B1, key: 'B1' }] });
    await imported(C2, { texts: { 'item:B1': 'changed' } });
    const out = await prisma.$transaction((tx) =>
      ackSourceChange(tx, actorFor(user), { projectId, screen: 'sc1', elements: [{ kind: 'item', key: 'B1' }], note: NOTE, via: 'agent' }),
    );
    let r = await content(screenDbId);
    expect(card(r, 'B1').state).toBe('current');
    expect(card(r, 'B1').acks).toEqual([{ pieceKey: 'item:B1', note: NOTE, via: 'agent', at: expect.stringMatching(/^\d{4}-.*Z$/), reviewed: false }]);
    expect(card(r, 'A1').acks).toEqual([]);
    expect(r.counts.acksWaitingReview).toBe(1);

    await prisma.$transaction((tx) => markSourceAcksReviewed(tx, actorFor(user), { projectId, ackIds: out.ackIds }));
    r = await content(screenDbId);
    expect(card(r, 'B1').acks[0].reviewed).toBe(true);
    expect(r.counts.acksWaitingReview).toBe(0);
  });

  it('header', async () => {
    const screenDbId = await imported();
    await write({ items: [A1, B1] });
    await imported(C2);
    const r = await content(screenDbId);
    const sync = await prisma.sourceSync.findFirstOrThrow({ where: { projectId, commit: C2 } });
    expect(r.source).toEqual({ ref: sync.ref, commit: C2, syncedAt: sync.finishedAt!.toISOString(), repoUrl: REPO });
    const check = await prisma.$transaction((tx) => runReadingChecks(tx, { projectId, screenDbId }));
    expect(check.warnings.length).toBeGreaterThan(0);
    expect(r.warnings).toEqual(check.warnings.map(({ check: c, key, message }) => ({ check: c, key, message })));
  });
});
