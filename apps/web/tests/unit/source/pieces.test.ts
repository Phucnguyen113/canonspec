// Source syncs and pieces (design 2026-12-22-spec-rewrite §5.1-5.3) and the version-2 bundle shape.
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { sourcePieceHash } = await import('@/lib/source/hash');
const { applyPieces, upsertSync } = await import('@/lib/source/pieces');
const { screenBundleSchema, projectBundleSchema, OLD_BUNDLE_MESSAGE } = await import('@/lib/spec-import/bundle-schema');
const { createTestProject } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { makeBundle, makeProjectBundle } = await import('../spec-import/helpers');

type Piece = Parameters<typeof applyPieces>[1]['pieces'][number];

let projectId: string;
beforeEach(async () => {
  await resetUnitTestDb();
  projectId = (await createTestProject()).id;
});

const piece = (key: string, text = `text of ${key}`, over: Partial<Piece> = {}): Piece => ({
  key, kind: 'item', path: 'specs/sc1/sc1_SPEC.md', lineStart: 10, lineEnd: 11, text, ...over,
});
const sync = (over: Record<string, unknown> = {}) => ({ runId: randomUUID(), dirty: false, ...over });

async function apply(pieces: Piece[], remove: Parameters<typeof applyPieces>[1]['remove'] = { kind: 'scope' }, scope = 'sc1') {
  return prisma.$transaction(async (tx) => {
    const s = await upsertSync(tx, projectId, sync());
    const r = await applyPieces(tx, { projectId, scope, screenDbId: null, syncId: s.id, pieces, remove });
    return { ...r, syncId: s.id };
  });
}
const row = (key: string) => prisma.sourcePiece.findFirstOrThrow({ where: { projectId, key }, include: { revisions: true } });

describe('sourcePieceHash', () => {
  it('ignores line endings, trailing blanks and outer blank lines', () => {
    expect(sourcePieceHash('\r\n  \r\na  \t\r\nb\r\n\r\n')).toBe(sourcePieceHash('a\nb'));
    expect(sourcePieceHash('a\rb')).toBe(sourcePieceHash('a\nb'));
  });
  it('keeps every other difference', () => {
    for (const other of [' a\nb', 'a\n\nb', 'a\nB', 'a\u3000\nb']) expect(sourcePieceHash(other)).not.toBe(sourcePieceHash('a\nb'));
  });
});

describe('applyPieces', () => {
  it('first apply adds every piece with one revision each', async () => {
    const r = await apply([piece('item:A1'), piece('item:A2')]);
    expect(r).toMatchObject({ added: ['item:A1', 'item:A2'], changed: [], removed: [], restored: [], unchanged: 0 });
    const a1 = await row('item:A1');
    expect(a1).toMatchObject({ firstSyncId: r.syncId, lastChangedSyncId: r.syncId, removedInSyncId: null, hash: sourcePieceHash('text of item:A1') });
    expect(a1.revisions).toHaveLength(1);
    expect(a1.revisions[0]).toMatchObject({ syncId: r.syncId, text: 'text of item:A1', lineStart: 10, removed: false });
    expect(r.byKey.get('item:A1')).toEqual({ id: a1.id, hash: a1.hash });
  });

  it('the same pieces again are unchanged, without a new revision', async () => {
    await apply([piece('item:A1'), piece('item:A2')]);
    const r = await apply([piece('item:A1'), piece('item:A2')]);
    expect(r).toMatchObject({ added: [], changed: [], removed: [], restored: [], unchanged: 2 });
    expect(await prisma.sourcePieceRevision.count()).toBe(2);
    expect(r.byKey.size).toBe(2);
  });

  it('a text change updates the piece and adds a revision', async () => {
    const first = await apply([piece('item:A1')]);
    const r = await apply([piece('item:A1', 'new text')]);
    expect(r).toMatchObject({ changed: ['item:A1'], unchanged: 0 });
    const a1 = await row('item:A1');
    expect(a1).toMatchObject({ text: 'new text', hash: sourcePieceHash('new text'), firstSyncId: first.syncId, lastChangedSyncId: r.syncId });
    expect(a1.revisions).toHaveLength(2);
  });

  it('whitespace-only change keeps the hash', async () => {
    await apply([piece('item:A1', 'a\nb')]);
    const r = await apply([piece('item:A1', 'a  \r\nb\t\r\n')]);
    expect(r).toMatchObject({ changed: [], unchanged: 1 });
    expect((await row('item:A1')).revisions).toHaveLength(1);
  });

  it('a line shift updates the lines only', async () => {
    const first = await apply([piece('item:A1')]);
    const r = await apply([piece('item:A1', undefined, { lineStart: 20, lineEnd: 21 })]);
    expect(r).toMatchObject({ changed: [], unchanged: 1 });
    const a1 = await row('item:A1');
    expect(a1).toMatchObject({ lineStart: 20, lineEnd: 21, lastChangedSyncId: first.syncId });
    expect(a1.revisions).toHaveLength(1);
  });

  it('a piece left out of its scope is removed once, and restored when sent again', async () => {
    await apply([piece('item:A1'), piece('item:A2')]);
    await apply([piece('other')], { kind: 'scope' }, 'sc2');
    const gone = await apply([piece('item:A1')]);
    expect(gone.removed).toEqual(['item:A2']);
    let a2 = await row('item:A2');
    expect(a2.removedInSyncId).toBe(gone.syncId);
    expect(a2.revisions.find((v) => v.removed)).toMatchObject({ syncId: gone.syncId, text: null, hash: null, lineStart: null, lineEnd: null });
    expect((await row('other')).removedInSyncId).toBeNull();

    expect((await apply([piece('item:A1')])).removed).toEqual([]);

    const back = await apply([piece('item:A1'), piece('item:A2')]);
    expect(back).toMatchObject({ restored: ['item:A2'], added: [], changed: [], unchanged: 1 });
    a2 = await row('item:A2');
    expect(a2.removedInSyncId).toBeNull();
    expect(a2.revisions).toHaveLength(3);
  });

  it('files mode removes only pieces of the listed files', async () => {
    const a = piece('_common/a#top', 'a', { path: '_common/a.md' });
    const b = piece('_common/b#top', 'b', { path: '_common/b.md' });
    await apply([a, b], { kind: 'files', files: ['_common/a.md', '_common/b.md'] }, '');
    const r = await apply([], { kind: 'files', files: ['_common/a.md'] }, '');
    expect(r.removed).toEqual(['_common/a#top']);
    expect((await row('_common/b#top')).removedInSyncId).toBeNull();
  });
});

describe('upsertSync', () => {
  it('keeps one row per run', async () => {
    const s = sync({ commit: 'abcdef1' });
    const a = await prisma.$transaction((tx) => upsertSync(tx, projectId, s));
    const b = await prisma.$transaction((tx) => upsertSync(tx, projectId, s));
    expect(b.id).toBe(a.id);
    expect(await prisma.sourceSync.count()).toBe(1);
  });

  it('previousCommit is that of the newest other finished sync with a commit', async () => {
    const make = (commit: string | null, finished: boolean, minute: number, pid = projectId) =>
      prisma.sourceSync.create({ data: { projectId: pid, runId: randomUUID(), commit, createdAt: new Date(2026, 0, 1, 0, minute), finishedAt: finished ? new Date(2026, 0, 2) : null } });
    await make('1111111', true, 1);
    await make('2222222', true, 2);
    await make(null, true, 3);
    await make('3333333', false, 4);
    await make('4444444', true, 5, (await createTestProject({ name: 'Other' })).id);
    const s = sync({ commit: '5555555' });
    const r = await prisma.$transaction((tx) => upsertSync(tx, projectId, s));
    expect(r.previousCommit).toBe('2222222');
    await prisma.sourceSync.update({ where: { id: r.id }, data: { finishedAt: new Date() } });
    expect((await prisma.$transaction((tx) => upsertSync(tx, projectId, s))).previousCommit).toBe('2222222');
  });
});

describe('bundle version 2', () => {
  const messages = (r: { error?: { issues: { message: string }[] } }) => r.error?.issues.map((i) => i.message) ?? [];

  it('refuses a version-1 screen or project bundle with the update message', async () => {
    expect(OLD_BUNDLE_MESSAGE).toBe('This bundle comes from an older canonspec CLI. Update it and import again.');
    expect(messages(screenBundleSchema.safeParse({ ...(await makeBundle()), formatVersion: 1 }))).toContain(OLD_BUNDLE_MESSAGE);
    expect(messages(projectBundleSchema.safeParse({ sharedSpecs: [] }))).toContain(OLD_BUNDLE_MESSAGE);
  });

  it('refuses an element naming an unknown piece key, and a repeated piece key', async () => {
    const b = await makeBundle();
    const bad = { ...b, items: [{ ...b.items[0], pieces: ['item:NOPE'] }, b.items[1]] };
    expect(messages(screenBundleSchema.safeParse(bad))).toContain('item A1 names an unknown piece: item:NOPE');
    expect(messages(screenBundleSchema.safeParse({ ...b, pieces: [...b.pieces, b.pieces[0]] }))).toContain(`piece key appears twice: ${b.pieces[0].key}`);
    const p = makeProjectBundle({ sharedSpecs: [{ key: 'docs/a', name: 'A', logic: 'x' }], overview: { body: 'o', actors: [{ name: 'Admin' }] } });
    const badActor = { ...p, overview: { ...p.overview!, actors: [{ name: 'Admin', pieces: ['nope'] }] } };
    expect(messages(projectBundleSchema.safeParse(badActor))).toContain('actor Admin names an unknown piece: nope');
  });

  it('accepts an empty shared spec and overview without pieces', () => {
    const p = makeProjectBundle({ sharedSpecs: [] });
    const empty = { ...p, sharedSpecs: [{ key: 'docs/a', name: 'A', logic: '', pieces: [] }], overview: { body: '', actors: [], pieces: [] } };
    expect(projectBundleSchema.safeParse(empty).success).toBe(true);
  });

  it('checks the sync', async () => {
    const b = await makeBundle();
    const ok = (s: unknown) => screenBundleSchema.safeParse({ ...b, sync: s }).success;
    expect(ok({ runId: randomUUID(), dirty: true, commit: 'abcdef1', ref: 'main', repoUrl: 'https://github.com/o/r', folderPath: 'docs' })).toBe(true);
    expect(ok({ runId: 'x', dirty: false })).toBe(false);
    expect(ok({ runId: randomUUID(), dirty: false, commit: 'abc' })).toBe(false);
    expect(ok(undefined)).toBe(false);
  });
});
