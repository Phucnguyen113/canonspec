// Source links (design 2026-12-22-spec-rewrite §5.3-5.4): storage, coverage, stale / uncovered,
// and the per-row sync decision.
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { applyPieces, upsertSync } = await import('@/lib/source/pieces');
const { coveredByOthers, linksOf, setLinks } = await import('@/lib/source/links');
const { decideRow, allCovered, linksForVerdict } = await import('@/lib/spec-import/decide');
const { createTestProject, createTestScreen, createTestNode } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

type Piece = Parameters<typeof applyPieces>[1]['pieces'][number];
const piece = (key: string, text = `text of ${key}`): Piece => ({ key, kind: key.split(':')[0], path: 'specs/sc1/sc1_SPEC.md', lineStart: 1, lineEnd: 1, text });

let projectId: string;
let screenDbId: string;
beforeEach(async () => {
  await resetUnitTestDb();
  projectId = (await createTestProject()).id;
  screenDbId = (await createTestScreen(projectId, { screenId: 'sc1' })).id;
});

/** Applies the pieces as one sync of scope sc1; returns piece ids by key and the sync id. */
async function sync(pieces: Piece[]) {
  return prisma.$transaction(async (tx) => {
    const s = await upsertSync(tx, projectId, { runId: randomUUID(), dirty: false });
    const r = await applyPieces(tx, { projectId, scope: 'sc1', screenDbId, syncId: s.id, pieces, remove: { kind: 'scope' } });
    return { syncId: s.id, ids: new Map([...r.byKey].map(([k, v]) => [k, v.id])), hashes: new Map([...r.byKey].map(([k, v]) => [k, v.hash])) };
  });
}

describe('setLinks', () => {
  it('replaces the piece links of the element; an unchanged link keeps its row', async () => {
    const { syncId, ids, hashes } = await sync([piece('item:A1'), piece('data:A1'), piece('item:A2')]);
    const node = await createTestNode(screenDbId);
    const el = { kind: 'node' as const, id: node.id };
    await prisma.$transaction((tx) =>
      setLinks(tx, projectId, el, [
        { pieceId: ids.get('item:A1')!, mode: 'verbatim', hashAtWrite: hashes.get('item:A1')! },
        { pieceId: ids.get('data:A1')!, mode: 'verbatim', hashAtWrite: hashes.get('data:A1')! },
      ], syncId),
    );
    const first = await prisma.$transaction((tx) => linksOf(tx, el));
    const keep = first.find((l) => l.pieceId === ids.get('item:A1'))!;
    await prisma.$transaction((tx) =>
      setLinks(tx, projectId, el, [
        { pieceId: ids.get('item:A1')!, mode: 'verbatim', hashAtWrite: hashes.get('item:A1')! },
        { pieceId: ids.get('item:A2')!, mode: 'rewritten', hashAtWrite: null },
      ], syncId),
    );
    const after = await prisma.$transaction((tx) => linksOf(tx, el));
    expect(after.map((l) => l.pieceId).sort()).toEqual([ids.get('item:A1'), ids.get('item:A2')].sort());
    expect(after.find((l) => l.pieceId === ids.get('item:A1'))!.id).toBe(keep.id);
    expect(after.find((l) => l.pieceId === ids.get('item:A2'))).toMatchObject({ mode: 'rewritten', hashAtWrite: null });
  });

  it('setLinks keeps dropped and added links', async () => {
    const { syncId, ids, hashes } = await sync([piece('item:A1'), piece('related')]);
    const node = await createTestNode(screenDbId);
    const el = { kind: 'node' as const, id: node.id };
    await prisma.sourceLink.createMany({
      data: [
        { projectId, pieceId: ids.get('related')!, mode: 'dropped', hashAtWrite: hashes.get('related')!, note: 'not shown', syncId, nodeId: node.id },
        { projectId, pieceId: null, mode: 'added', hashAtWrite: null, note: 'an extra rule', syncId, nodeId: node.id },
      ],
    });
    const before = await prisma.sourceLink.findMany({ where: { nodeId: node.id }, orderBy: { id: 'asc' } });
    await prisma.$transaction((tx) =>
      setLinks(tx, projectId, el, [{ pieceId: ids.get('item:A1')!, mode: 'verbatim', hashAtWrite: hashes.get('item:A1')! }], syncId),
    );
    const after = await prisma.sourceLink.findMany({ where: { nodeId: node.id }, orderBy: { id: 'asc' } });
    expect(after).toHaveLength(3);
    for (const l of before) expect(after).toContainEqual(l);
    expect(after.find((l) => l.pieceId === ids.get('item:A1'))).toMatchObject({ mode: 'verbatim' });
  });
});

describe('coveredByOthers', () => {
  it('counts rewritten and dropped links of other elements, not self and not verbatim', async () => {
    const { syncId, ids } = await sync([piece('item:A1'), piece('item:A2'), piece('item:A3'), piece('related')]);
    const a = await createTestNode(screenDbId);
    const b = await createTestNode(screenDbId);
    await prisma.sourceLink.createMany({
      data: [
        { projectId, pieceId: ids.get('item:A1')!, mode: 'rewritten', hashAtWrite: null, syncId, nodeId: a.id },
        { projectId, pieceId: ids.get('item:A2')!, mode: 'verbatim', hashAtWrite: null, syncId, nodeId: a.id },
        { projectId, pieceId: ids.get('item:A3')!, mode: 'rewritten', hashAtWrite: null, syncId, nodeId: b.id },
        { projectId, pieceId: ids.get('related')!, mode: 'dropped', hashAtWrite: null, syncId },
      ],
    });
    const all = [...ids.values()];
    const forA = await prisma.$transaction((tx) => coveredByOthers(tx, projectId, all, { kind: 'node', id: a.id }));
    expect(forA).toEqual(new Set([ids.get('item:A3'), ids.get('related')]));
    const forNobody = await prisma.$transaction((tx) => coveredByOthers(tx, projectId, all, null));
    expect(forNobody).toEqual(new Set([ids.get('item:A1'), ids.get('item:A3'), ids.get('related')]));
  });
});

describe('decideRow', () => {
  const base = { exists: true, rowHash: 'r', wantHash: 'w', importHash: 'r', hasRewrittenLinks: false, allPiecesCoveredByOthers: false };
  it.each([
    ['new row', { exists: false, rowHash: null }, 'write'],
    ['new row, every piece covered', { exists: false, rowHash: null, allPiecesCoveredByOthers: true }, 'covered'],
    ['rewritten links win over everything', { hasRewrittenLinks: true, rowHash: 'x', allPiecesCoveredByOthers: true }, 'rewritten'],
    ['edited in Canonspec', { rowHash: 'x' }, 'edited'],
    ['edited and covered stays edited', { rowHash: 'x', allPiecesCoveredByOthers: true }, 'edited'],
    ['a null importHash with a different row is edited', { rowHash: 'x', importHash: null }, 'edited'],
    ['covered', { allPiecesCoveredByOthers: true }, 'covered'],
    ['unchanged', { rowHash: 'w' }, 'unchanged'],
    ['unchanged even with another importHash', { rowHash: 'w', importHash: 'old' }, 'unchanged'],
    ['file changed, row not edited', {}, 'write'],
  ] as const)('%s', (_name, over, want) => {
    expect(decideRow({ ...base, ...over })).toBe(want);
  });

  it('allCovered is false for an element that names no pieces', () => {
    expect(allCovered([], new Set(['p']))).toBe(false);
    expect(allCovered(['p'], new Set(['p']))).toBe(true);
    expect(allCovered(['p', 'q'], new Set(['p']))).toBe(false);
  });
});

describe('linksForVerdict', () => {
  const pieces = [{ id: 'q', hash: 'hq' }, { id: 's', hash: 'hs2' }];
  const verbatimBefore = [
    { id: 'l1', pieceId: 'q', mode: 'verbatim' as const, hashAtWrite: 'hq0' },
    { id: 'l2', pieceId: 's', mode: 'verbatim' as const, hashAtWrite: 'hs1' },
  ];
  const state = new Set(['s']);

  it('write and unchanged: every piece verbatim at its current hash', () => {
    expect(linksForVerdict('unchanged', pieces, [], false, state)).toEqual([
      { pieceId: 'q', mode: 'verbatim', hashAtWrite: 'hq' },
      { pieceId: 's', mode: 'verbatim', hashAtWrite: 'hs2' },
    ]);
  });

  it('edited: an always-verbatim piece stays verbatim at its current hash, the others become rewritten', () => {
    expect(linksForVerdict('edited', pieces, verbatimBefore, false, state)).toEqual([
      { pieceId: 'q', mode: 'rewritten', hashAtWrite: 'hq0' },
      { pieceId: 's', mode: 'verbatim', hashAtWrite: 'hs2' },
    ]);
    expect(linksForVerdict('edited', pieces, verbatimBefore, false)).toEqual([
      { pieceId: 'q', mode: 'rewritten', hashAtWrite: 'hq0' },
      { pieceId: 's', mode: 'rewritten', hashAtWrite: 'hs1' },
    ]);
  });

  it('edited: a verbatim link to a piece removed from the file stays, rewritten at its old hash', () => {
    const before = [...verbatimBefore, { id: 'l3', pieceId: 'gone', mode: 'verbatim' as const, hashAtWrite: 'hg' }, { id: 'l4', pieceId: 'other', mode: 'verbatim' as const, hashAtWrite: 'ho' }];
    // `gone` was removed from the file; `other` is still there but no longer named: its link goes.
    expect(linksForVerdict('edited', pieces, before, false, new Set(), new Set(['gone']))).toEqual([
      { pieceId: 'q', mode: 'rewritten', hashAtWrite: 'hq0' },
      { pieceId: 's', mode: 'rewritten', hashAtWrite: 'hs1' },
      { pieceId: 'gone', mode: 'rewritten', hashAtWrite: 'hg' },
    ]);
    expect(linksForVerdict('edited', pieces, before, false)).toHaveLength(2);
  });

  it('rewritten: links left as they are, except an always-verbatim piece refreshed', () => {
    const before = [
      { id: 'l1', pieceId: 'q', mode: 'rewritten' as const, hashAtWrite: 'hq0' },
      { id: 'l2', pieceId: 's', mode: 'verbatim' as const, hashAtWrite: 'hs1' },
    ];
    expect(linksForVerdict('rewritten', pieces, before, false)).toBeNull();
    expect(linksForVerdict('rewritten', pieces, before, false, state)).toEqual([
      { pieceId: 'q', mode: 'rewritten', hashAtWrite: 'hq0' },
      { pieceId: 's', mode: 'verbatim', hashAtWrite: 'hs2' },
    ]);
    // Owned by an `added` link only: the always-verbatim piece is linked, nothing else.
    expect(linksForVerdict('rewritten', pieces, [{ id: 'a', pieceId: null, mode: 'added', hashAtWrite: null }], false, state)).toEqual([
      { pieceId: 's', mode: 'verbatim', hashAtWrite: 'hs2' },
    ]);
  });
});
