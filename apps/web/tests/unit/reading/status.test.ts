// Reading status of a scope (design 2026-12-22-spec-rewrite §5.4, §5.6, §11): owned, stale with
// the old and new source text, not shown, not rewritten, dropped.
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { importScreenBundle } = await import('@/lib/spec-import/apply-screen');
const { importProjectBundle } = await import('@/lib/spec-import/apply-project');
const { readingStatus } = await import('@/lib/reading/status');
const { KEPT_BEFORE_TRACKING } = await import('@/lib/source/links');
const { makeBundle, makeProjectBundle } = await import('../spec-import/helpers');
const { actorFor, createTestNode, createTestProject, createTestScreen, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

type Bundle = import('../spec-import/helpers').Bundle;

let uploads: string;
beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-reading-status-'));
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

const C1 = 'aaaaaaa';
const C2 = 'bbbbbbb';

/** The kind the CLI gives each piece key (the helper derives it from the key prefix only). */
function kindOf(key: string): string {
  if (key.startsWith('meta')) return 'meta';
  if (/^(BR|UI)-\d+$/.test(key)) return 'rule';
  if (/^AC-/.test(key)) return 'ac';
  if (/^Q\d+#state$/.test(key)) return 'question-state';
  if (/^Q\d+$/.test(key)) return 'question';
  return key.split(':')[0];
}

/** The bundle as the CLI sends it at `commit`: real piece kinds, some piece texts replaced, extra unlinked pieces. */
function atCommit(b: Bundle, commit: string, texts: Record<string, string> = {}, extra: string[] = []): Bundle {
  const path = b.source.path;
  return {
    ...b,
    sync: { ...b.sync, commit },
    pieces: [
      ...b.pieces.map((p) => ({ ...p, kind: kindOf(p.key), text: texts[p.key] ?? p.text })),
      ...extra.map((key, i) => ({ key, kind: kindOf(key), path, lineStart: 100 + i, lineEnd: 100 + i, text: texts[key] ?? `source of ${key}` })),
    ],
  };
}

const base = () =>
  makeBundle({
    acs: [
      { key: 'AC-1', section: 'A', given: 'g1', when: 'w1', then: 't1', targets: ['A1'] },
      { key: 'AC-2', section: 'B', given: 'g2', when: 'w2', then: 't2', targets: ['B1'] },
    ],
    questions: [
      { key: 'sc1/Q1', body: 'Which one?', priority: 'high', status: 'open', itemKey: 'A1' },
      { key: 'sc1/Q3', body: 'Max length?', priority: 'normal', status: 'open' },
    ],
  });

const run = (bundle: Bundle) => importScreenBundle(actorFor(user), projectId, bundle, { force: false });
const status = () => prisma.$transaction((tx) => readingStatus(tx, { projectId, scope: 'sc1' }));
const pieceOf = (key: string) => prisma.sourcePiece.findFirstOrThrow({ where: { projectId, scope: 'sc1', key } });

/** Turns the import's verbatim link of the element on `pieceKey` into a rewritten one at the piece's current hash. */
async function rewrite(where: { nodeId: string } | { questionId: string }, pieceKey: string) {
  const piece = await pieceOf(pieceKey);
  const { count } = await prisma.sourceLink.updateMany({ where: { ...where, pieceId: piece.id }, data: { mode: 'rewritten', hashAtWrite: piece.hash } });
  expect(count).toBe(1);
}
/** What write_reading_screen leaves on the screen besides its links: a version with source `rewrite` (Ruling 20). */
async function rewriteVersion(screenDbId: string) {
  const number = ((await prisma.screenVersion.aggregate({ where: { screenId: screenDbId }, _max: { number: true } }))._max.number ?? 0) + 1;
  await prisma.screenVersion.create({ data: { screenId: screenDbId, number, data: {}, fingerprint: `rewrite-${number}`, source: 'rewrite' } });
}
const nodeId = async (screenDbId: string, key: string) => (await prisma.node.findFirstOrThrow({ where: { screenId: screenDbId, externalKey: key } })).id;

describe('readingStatus', () => {
  it('a screen with no owned element: not owned, nothing not rewritten; an unlinked piece is not shown', async () => {
    await run(atCommit(await base(), C1, {}, ['text:note']));
    const s = await status();
    expect(s).toEqual({ owned: false, stale: [], notShown: ['text:note'], notRewritten: [], dropped: [] });
  });

  it('one owned item: every verbatim piece of the reading kinds is not rewritten, the frontmatter too, never Qn#state or meta:version', async () => {
    const r = await run(atCommit(await base(), C1, {}, ['text:note']));
    await rewrite({ nodeId: await nodeId(r.screenDbId, 'B1') }, 'item:B1');
    await rewriteVersion(r.screenDbId);
    const s = await status();
    expect(s.owned).toBe(true);
    expect(s.stale).toEqual([]);
    expect(s.notShown).toEqual(['text:note']);
    expect([...s.notRewritten].sort()).toEqual(['AC-1', 'AC-2', 'BR-1', 'Q1', 'Q3', 'UI-6', 'area:A', 'area:B', 'item:A1', 'meta', 'msg:1']);
  });

  it('a screen is owned once a rewrite version is on it, not by rewritten or added links alone (a person edit an import kept)', async () => {
    const r = await run(atCommit(await base(), C1));
    await prisma.sourceLink.create({ data: { projectId, pieceId: null, mode: 'added', note: 'an extra rule', nodeId: await nodeId(r.screenDbId, 'BR-1') } });
    await rewrite({ nodeId: await nodeId(r.screenDbId, 'B1') }, 'item:B1');
    let s = await status();
    expect(s.owned).toBe(false);
    expect(s.notRewritten).toEqual([]);
    await rewriteVersion(r.screenDbId);
    s = await status();
    expect(s.owned).toBe(true);
    expect(s.notRewritten).toContain('item:A1');
  });

  it('a part-1 kept row alone does not own the screen: nothing is not rewritten', async () => {
    const r = await run(atCommit(await base(), C1));
    await prisma.sourceLink.create({ data: { projectId, pieceId: null, mode: 'added', note: KEPT_BEFORE_TRACKING, nodeId: await nodeId(r.screenDbId, 'BR-1') } });
    const s = await status();
    expect(s.owned).toBe(false);
    expect(s.notRewritten).toEqual([]);
  });

  it('a rewritten link at an old hash is stale with the old and new text and their commits; a removed piece has no new text', async () => {
    const r = await run(atCommit(await base(), C1, { 'item:B1': 'B1 old', 'item:A1': 'A1 old' }));
    await rewrite({ nodeId: await nodeId(r.screenDbId, 'B1') }, 'item:B1');
    await rewrite({ nodeId: await nodeId(r.screenDbId, 'A1') }, 'item:A1');
    await run(atCommit(await base(), C2, { 'item:B1': 'B1 new', 'item:A1': 'A1 old' }));
    let s = await status();
    expect(s.stale).toEqual([
      { kind: 'item', key: 'B1', screen: 'sc1', elementId: expect.any(String), pieces: [{ scope: 'sc1', key: 'item:B1', removed: false, oldText: 'B1 old', newText: 'B1 new', oldCommit: C1, newCommit: C2 }] },
    ]);

    // B1 leaves the file at a third commit.
    const third = await base();
    third.items = third.items.filter((i) => i.key !== 'B1');
    third.acs = third.acs.filter((a) => a.key !== 'AC-2');
    third.pieces = third.pieces.filter((p) => p.key !== 'item:B1' && p.key !== 'AC-2');
    const C3 = 'ccccccc';
    await run(atCommit(third, C3, { 'item:A1': 'A1 old' }));
    s = await status();
    expect(s.stale).toEqual([
      { kind: 'item', key: 'B1', screen: 'sc1', elementId: expect.any(String), pieces: [{ scope: 'sc1', key: 'item:B1', removed: true, oldText: 'B1 old', newText: null, oldCommit: C1, newCommit: C3 }] },
    ]);
    expect(s.notRewritten).not.toContain('item:B1');
  });

  it('a null hash at write is stale with no old text', async () => {
    const r = await run(atCommit(await base(), C1));
    const piece = await pieceOf('item:B1');
    await prisma.sourceLink.updateMany({ where: { nodeId: await nodeId(r.screenDbId, 'B1'), pieceId: piece.id }, data: { mode: 'rewritten', hashAtWrite: null } });
    const s = await status();
    expect(s.stale).toEqual([
      { kind: 'item', key: 'B1', screen: 'sc1', elementId: expect.any(String), pieces: [{ scope: 'sc1', key: 'item:B1', removed: false, oldText: null, newText: piece.text, oldCommit: null, newCommit: C1 }] },
    ]);
  });

  it('dropped links are listed with their reason; stale once the piece changes', async () => {
    await run(atCommit(await base(), C1, {}, ['text:note']));
    const note = await pieceOf('text:note');
    await prisma.sourceLink.create({ data: { projectId, pieceId: note.id, mode: 'dropped', hashAtWrite: note.hash, note: 'a legend, nothing to read' } });
    let s = await status();
    expect(s.dropped).toEqual([{ key: 'text:note', reason: 'a legend, nothing to read', stale: false }]);
    expect(s.notShown).toEqual([]);
    await run(atCommit(await base(), C2, { 'text:note': 'a new legend' }, ['text:note']));
    s = await status();
    expect(s.dropped).toEqual([{ key: 'text:note', reason: 'a legend, nothing to read', stale: true }]);
  });

  it('answer and reword after a rewrite', async () => {
    const r = await run(atCommit(await base(), C1, { 'AC-2': 'AC-2 | g2 | w2 | t2' }));
    // The rewrite: Q3 rewritten in place; AC-2 split into AC-2.1 and AC-2.2, both from the AC-2 piece.
    const q3 = await prisma.question.findFirstOrThrow({ where: { projectId, externalKey: 'sc1/Q3' } });
    await prisma.question.update({ where: { id: q3.id }, data: { body: { vi: 'Độ dài tối đa là bao nhiêu?' } } });
    await rewrite({ questionId: q3.id }, 'Q3');
    const ac2Piece = await pieceOf('AC-2');
    await prisma.acceptanceCriterion.deleteMany({ where: { screenId: r.screenDbId, externalKey: 'AC-2' } });
    for (const [key, number] of [['AC-2.1', 21], ['AC-2.2', 22]] as const) {
      const ac = await prisma.acceptanceCriterion.create({ data: { screenId: r.screenDbId, number, order: number, given: 'g', when: 'w', then: 't', externalKey: key } });
      await prisma.sourceLink.create({ data: { projectId, pieceId: ac2Piece.id, mode: 'rewritten', hashAtWrite: ac2Piece.hash, acId: ac.id } });
    }

    // The BrSE answers Q3 and rewords AC-2.
    const v2 = await base();
    v2.questions[1].status = 'answered';
    v2.questions[1].answer = '100 ký tự';
    v2.acs[1].then = 't2, reworded';
    await run(atCommit(v2, C2, { 'AC-2': 'AC-2 | g2 | w2 | t2, reworded', 'Q3#state': 'priority: normal\nanswer: 100 ký tự\nstatus: answered' }));

    const q3After = await prisma.question.findUniqueOrThrow({ where: { id: q3.id } });
    expect(q3After).toMatchObject({ status: 'answered', answer: { vi: '100 ký tự' }, body: { vi: 'Độ dài tối đa là bao nhiêu?' } });
    const s = await status();
    const ac2 = { scope: 'sc1', key: 'AC-2', removed: false, oldText: 'AC-2 | g2 | w2 | t2', newText: 'AC-2 | g2 | w2 | t2, reworded', oldCommit: C1, newCommit: C2 };
    expect(s.stale).toEqual([
      { kind: 'ac', key: 'AC-2.1', screen: 'sc1', elementId: expect.any(String), pieces: [ac2] },
      { kind: 'ac', key: 'AC-2.2', screen: 'sc1', elementId: expect.any(String), pieces: [ac2] },
    ]);
  });

  it('a screen part rewritten from a project piece is stale under its screen, and under the project with its screen named', async () => {
    const r = await run(atCommit(await base(), C1));
    const loan = (logic: string, commit: string) => {
      const b = makeProjectBundle({ sharedSpecs: [{ key: '_common/loan', name: 'Loan', logic }] });
      return { ...b, sync: { ...b.sync, commit } };
    };
    await importProjectBundle(actorFor(user), projectId, loan('Loan logic', C1), { force: false });
    const shared = await prisma.sourcePiece.findFirstOrThrow({ where: { projectId, scope: '', key: '_common/loan#top' } });
    // Two screens each have a COMMON part written from the `_common/loan` piece.
    const sc2 = await createTestScreen(projectId, { screenId: 'sc2' });
    for (const screenDbId of [r.screenDbId, sc2.id]) {
      const part = await prisma.node.update({ where: { id: (await createTestNode(screenDbId)).id }, data: { externalKey: 'COMMON', specScope: 'screen' } });
      await prisma.sourceLink.create({ data: { projectId, pieceId: shared.id, mode: 'rewritten', hashAtWrite: shared.hash, nodeId: part.id } });
    }
    expect((await status()).stale).toEqual([]);

    await importProjectBundle(actorFor(user), projectId, loan('Loan logic, changed', C2), { force: false });
    const piece = { scope: '', key: '_common/loan#top', removed: false, oldText: '# Loan\nLoan logic', newText: '# Loan\nLoan logic, changed', oldCommit: C1, newCommit: C2 };
    expect((await status()).stale).toEqual([{ kind: 'rule', key: 'COMMON', screen: 'sc1', elementId: expect.any(String), pieces: [piece] }]);
    const project = await prisma.$transaction((tx) => readingStatus(tx, { projectId, scope: '' }));
    expect(project.stale).toEqual([
      { kind: 'rule', key: 'COMMON', screen: 'sc1', elementId: expect.any(String), pieces: [piece] },
      { kind: 'rule', key: 'COMMON', screen: 'sc2', elementId: expect.any(String), pieces: [piece] },
    ]);
  });
});
