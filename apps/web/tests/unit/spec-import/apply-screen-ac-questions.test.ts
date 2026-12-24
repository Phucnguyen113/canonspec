// ACs and questions in an imported screen bundle (design 5, 7.6), under the source-link rule
// (design 2026-12-22-spec-rewrite §5.3): ACs like items; questions split by field (body and item
// follow the rule, status / answer / priority always follow the file).
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { importScreenBundle } = await import('@/lib/spec-import/apply-screen');
const { makeBundle } = await import('./helpers');
const { importRowHash } = await import('@/lib/spec-import/hash');
const { screenBundleSchema } = await import('@/lib/spec-import/bundle-schema');
const { actorFor, createTestProject, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

type Bundle = import('./helpers').Bundle;

let uploads: string;
beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-import-acq-'));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});

let user: Awaited<ReturnType<typeof createTestUser>>;
let projectId: string;
const run = (bundle: Bundle, opts: { force?: boolean; dryRun?: boolean } = {}) => importScreenBundle(actorFor(user), projectId, bundle, { force: false, ...opts });
beforeEach(async () => {
  await resetUnitTestDb();
  user = await createTestUser();
  projectId = (await createTestProject()).id;
});

const withAcs = async (over: import('./helpers').BundleOver = {}) =>
  makeBundle({
    acs: [
      { key: 'AC-1', section: 'A', given: 'Given [@A1](key:A1)', when: 'click', then: 'see [@BR-1 rule](key:BR-1)', targets: ['A1', 'BR-1'] },
      { key: 'AC-5', section: 'B', given: 'g2', when: 'w2', then: 't2', targets: ['B1'] },
    ],
    questions: [
      { key: 'sc1/Q1', body: 'Which one?', priority: 'high', status: 'open', itemKey: 'A1' },
      { key: 'sc1/Q2', body: 'Max length?', answer: 'About 100', priority: 'normal', status: 'answered' },
      { key: 'sc1/Q3', body: 'Done', answer: 'ok', priority: 'low', status: 'closed' },
    ],
    ...over,
  });

const acOf = (screenDbId: string, key: string) =>
  prisma.acceptanceCriterion.findFirstOrThrow({ where: { screenId: screenDbId, externalKey: key }, include: { section: true, targets: { include: { node: true } }, revisions: true } });
const qOf = (key: string) => prisma.question.findFirstOrThrow({ where: { projectId, externalKey: key }, include: { node: true } });
const pieceOf = (b: Bundle, key: string) => b.pieces.find((p) => p.key === key)!;
/** The links of an AC or question as `pieceKey -> mode`. */
const linksOf = async (where: { acId: string } | { questionId: string }) =>
  Object.fromEntries((await prisma.sourceLink.findMany({ where, include: { piece: true } })).map((l) => [l.piece?.key ?? '-', l.mode]));
const allLinks = () => prisma.sourceLink.findMany({ orderBy: { id: 'asc' } });

describe('acceptance criteria', () => {
  it('creates ACs with keys, numbers, targets, section, status and a revision', async () => {
    const r = await run(await withAcs());
    expect(r.counts.acs).toEqual({ created: 2, updated: 0, deleted: 0, unchanged: 0 });
    const ac1 = await acOf(r.screenDbId, 'AC-1');
    expect(ac1).toMatchObject({ number: 1, status: 'confirmed', verify: 'manual', when: 'click' });
    expect(ac1.section?.code).toBe('A');
    expect(ac1.targets.map((t) => t.node.externalKey).sort()).toEqual(['A1', 'BR-1']);
    expect(ac1.given).toMatch(/^Given \[@A1\]\(spec:node\/[^)]+\)$/);
    expect(ac1.importHash).toMatch(/^[0-9a-f]{64}$/);
    expect(ac1.revisions).toHaveLength(1);
    expect(ac1.revisions[0].data).toMatchObject({ given: ac1.given, verify: 'manual', status: 'confirmed', sectionId: ac1.sectionId });
    expect((await acOf(r.screenDbId, 'AC-5')).number).toBe(5);
  });

  it('takes max+1 when the key number is taken by a hand-written AC, and never collides with a later key', async () => {
    const first = await run(await makeBundle());
    await prisma.acceptanceCriterion.create({ data: { screenId: first.screenDbId, number: 2, order: 0, given: 'g', when: 'w', then: 't' } });
    const bundle = await withAcs({
      acs: [
        { key: 'AC-2', given: 'g', when: 'w', then: 't', targets: [] },
        { key: 'AC-3', given: 'g', when: 'w', then: 't', targets: [] },
      ],
    });
    const r = await run(bundle);
    expect((await acOf(r.screenDbId, 'AC-3')).number).toBe(3);
    expect((await acOf(r.screenDbId, 'AC-2')).number).toBe(4);
  });

  it('identical re-import is unchanged; no new revisions', async () => {
    const bundle = await withAcs();
    const first = await run(bundle);
    const again = await run(bundle);
    expect(again.counts.acs).toEqual({ created: 0, updated: 0, deleted: 0, unchanged: 2 });
    expect(again.counts.questions).toEqual({ created: 0, updated: 0, deleted: 0, unchanged: 3 });
    expect(await prisma.acRevision.count({ where: { ac: { screenId: first.screenDbId } } })).toBe(2);
  });

  it('a changed AC is updated in place with a new revision and new targets', async () => {
    const first = await run(await withAcs());
    const before = await acOf(first.screenDbId, 'AC-1');
    const changed = await withAcs();
    changed.acs[0].then = 'new then';
    changed.acs[0].targets = ['B1'];
    const again = await run(changed);
    expect(again.counts.acs.updated).toBe(1);
    const after = await acOf(first.screenDbId, 'AC-1');
    expect(after.id).toBe(before.id);
    expect(after.then).toBe('new then');
    expect(after.targets.map((t) => t.node.externalKey)).toEqual(['B1']);
    expect(after.revisions).toHaveLength(2);
  });

  it('first import links each AC to its piece, verbatim', async () => {
    const r = await run(await withAcs());
    expect(await linksOf({ acId: (await acOf(r.screenDbId, 'AC-1')).id })).toEqual({ 'AC-1': 'verbatim' });
    expect(r.uncovered.filter((k) => k.startsWith('AC-'))).toEqual([]);
  });

  it('an AC edited in Canonspec becomes rewritten; the file then changes its row: untouched and stale; force changes nothing', async () => {
    const first = await run(await withAcs());
    const ac = await acOf(first.screenDbId, 'AC-1');
    await prisma.acceptanceCriterion.update({ where: { id: ac.id }, data: { when: 'hand edit' } });
    const same = await run(await withAcs());
    expect(same.newlyRewritten).toEqual([{ kind: 'ac', key: 'AC-1' }]);
    expect(same.stale).toEqual([]);
    expect(same.counts.acs).toEqual({ created: 0, updated: 0, deleted: 0, unchanged: 2 });
    expect(await linksOf({ acId: ac.id })).toEqual({ 'AC-1': 'rewritten' });

    const changed = await withAcs();
    changed.acs[0].then = 'new then';
    pieceOf(changed, 'AC-1').text = '| AC-1 | new then |';
    for (const force of [false, true]) {
      const again = await run(changed, { force });
      expect(again.newlyRewritten).toEqual([]);
      expect(again.counts.acs.updated).toBe(0);
      expect(again.stale).toEqual([{ kind: 'ac', key: 'AC-1', pieces: [{ key: 'AC-1', removed: false }] }]);
      expect(await acOf(first.screenDbId, 'AC-1')).toMatchObject({ when: 'hand edit', then: 'see [@BR-1 rule](spec:node/' + (await prisma.node.findFirstOrThrow({ where: { screenId: first.screenDbId, externalKey: 'BR-1' } })).id + ')' });
    }
  });

  it('a target added by hand counts as an edit; a 1a AC with a null importHash is edited (stale, its file row unknown)', async () => {
    const first = await run(await withAcs());
    const ac = await acOf(first.screenDbId, 'AC-5');
    await prisma.acceptanceCriterion.update({ where: { id: ac.id }, data: { importHash: null } });
    await prisma.sourceLink.deleteMany({ where: { acId: ac.id } });
    const changed = await withAcs();
    changed.acs[1].then = 'other';
    const r = await run(changed);
    expect(r.counts.acs.updated).toBe(0);
    expect(r.newlyRewritten).toEqual([{ kind: 'ac', key: 'AC-5' }]);
    expect(r.stale).toEqual([{ kind: 'ac', key: 'AC-5', pieces: [{ key: 'AC-5', removed: false }] }]);
    expect((await acOf(first.screenDbId, 'AC-5')).then).not.toBe('other');

    const a1 = await acOf(first.screenDbId, 'AC-1');
    const b1 = await prisma.node.findFirstOrThrow({ where: { screenId: first.screenDbId, externalKey: 'B1' } });
    await prisma.acceptanceCriterionTarget.create({ data: { acId: a1.id, nodeId: b1.id } });
    expect((await run(changed)).newlyRewritten).toEqual([{ kind: 'ac', key: 'AC-1' }]);
  });

  it('an AC all of whose pieces carry another element rewritten link is deleted as covered', async () => {
    const first = await run(await withAcs());
    const ac5 = await acOf(first.screenDbId, 'AC-5');
    const ac1 = await acOf(first.screenDbId, 'AC-1');
    const piece = await prisma.sourcePiece.findFirstOrThrow({ where: { projectId, key: 'AC-5' } });
    await prisma.sourceLink.create({ data: { projectId, pieceId: piece.id, mode: 'rewritten', hashAtWrite: piece.hash, acId: ac1.id } });
    const r = await run(await withAcs());
    expect(await prisma.acceptanceCriterion.count({ where: { id: ac5.id } })).toBe(0);
    expect(r.deleted).toEqual([{ kind: 'ac', key: 'AC-5' }]);
    expect(r.counts.acs.deleted).toBe(1);
  });

  it('an unknown target is dropped and listed; an AC with no known target is still created', async () => {
    const r = await run(
      await withAcs({
        acs: [
          { key: 'AC-1', given: 'g', when: 'w', then: 't', targets: ['A1', 'ZZ-9'] },
          { key: 'AC-2', given: 'g', when: 'w', then: 't', targets: ['NOPE'] },
        ],
      }),
    );
    expect((await acOf(r.screenDbId, 'AC-1')).targets.map((t) => t.node.externalKey)).toEqual(['A1']);
    expect((await acOf(r.screenDbId, 'AC-2')).targets).toEqual([]);
    expect(r.unresolved).toEqual(expect.arrayContaining(['AC-1: target ZZ-9 not found on this screen, dropped', 'AC-2: target NOPE not found on this screen, dropped']));
    expect(r.counts.acs.created).toBe(2);
  });

  it('a missing section code gives no section and a note; an unknown text reference is listed', async () => {
    const r = await run(await withAcs({ acs: [{ key: 'AC-1', section: 'Z', given: 'x [@q](key:GONE)', when: 'w', then: 't', targets: [] }] }));
    const ac = await acOf(r.screenDbId, 'AC-1');
    expect(ac.sectionId).toBeNull();
    expect(ac.given).toBe('x q');
    expect(r.unresolved).toEqual(expect.arrayContaining(['AC-1: section "Z" not found, left without a section', 'AC-1: key:GONE']));
  });

  it('a vanished verbatim AC is deleted; a vanished edited AC is kept, rewritten and stale as removed', async () => {
    const first = await run(await withAcs());
    const ac5 = await acOf(first.screenDbId, 'AC-5');
    const only1 = await withAcs({ acs: [(await withAcs()).acs[0]] });
    const again = await run(only1);
    expect(again.counts.acs.deleted).toBe(1);
    expect(again.deleted).toEqual([{ kind: 'ac', key: 'AC-5' }]);
    expect(await prisma.acceptanceCriterion.findUnique({ where: { id: ac5.id } })).toBeNull();

    const f2 = await run(await withAcs());
    const ac5b = await acOf(f2.screenDbId, 'AC-5');
    await prisma.acceptanceCriterion.update({ where: { id: ac5b.id }, data: { then: 'mine' } });
    const kept = await run(only1);
    expect(kept.counts.acs.deleted).toBe(0);
    expect(kept.newlyRewritten).toEqual([{ kind: 'ac', key: 'AC-5' }]);
    expect(kept.stale).toEqual([{ kind: 'ac', key: 'AC-5', pieces: [{ key: 'AC-5', removed: true }] }]);
    expect(await prisma.acceptanceCriterion.findUnique({ where: { id: ac5b.id } })).not.toBeNull();
    // Rewritten now: kept on the next import too, not listed again.
    const third = await run(only1);
    expect(third.newlyRewritten).toEqual([]);
    expect(await prisma.acceptanceCriterion.count({ where: { id: ac5b.id } })).toBe(1);
  });

  it('a vanished edited 1a AC (no links) is kept with an added link', async () => {
    const first = await run(await withAcs());
    const ac5 = await acOf(first.screenDbId, 'AC-5');
    await prisma.sourceLink.deleteMany({ where: { acId: ac5.id } });
    await prisma.acceptanceCriterion.update({ where: { id: ac5.id }, data: { then: 'mine' } });
    const only1 = await withAcs({ acs: [(await withAcs()).acs[0]] });
    const r = await run(only1);
    expect(r.newlyRewritten).toEqual([{ kind: 'ac', key: 'AC-5' }]);
    expect(await prisma.sourceLink.findMany({ where: { acId: ac5.id } })).toEqual([
      expect.objectContaining({ mode: 'added', pieceId: null, note: 'kept from before source tracking' }),
    ]);
    const again = await run(only1);
    expect(again.newlyRewritten).toEqual([]);
    expect(await prisma.sourceLink.count({ where: { acId: ac5.id } })).toBe(1);
    // Back in the file: linked to its piece, rewritten at a null hash (stale); the text stays.
    const back = await run(await withAcs());
    expect(await linksOf({ acId: ac5.id })).toEqual({ 'AC-5': 'rewritten' });
    expect((await prisma.sourceLink.findFirstOrThrow({ where: { acId: ac5.id } })).hashAtWrite).toBeNull();
    expect(back.stale).toEqual([{ kind: 'ac', key: 'AC-5', pieces: [{ key: 'AC-5', removed: false }] }]);
    expect((await acOf(first.screenDbId, 'AC-5')).then).toBe('mine');
  });

  it('an AC that targeted a node deleted by the same import loses the target (only change) and is not reported as edited', async () => {
    const first = await run(await withAcs());
    const changed = await withAcs();
    changed.items = changed.items.filter((i) => i.key !== 'B1');
    changed.acs[1].targets = [];
    const again = await run(changed);
    expect(again.counts.acs.updated).toBe(1);
    expect((await acOf(first.screenDbId, 'AC-5')).targets).toEqual([]);
    const third = await run(changed);
    expect(third.counts.acs).toEqual({ created: 0, updated: 0, deleted: 0, unchanged: 2 });
  });

  it('the schema refuses a duplicate AC or question key', async () => {
    const dupAc = await withAcs();
    dupAc.acs.push({ ...dupAc.acs[0] });
    expect(screenBundleSchema.safeParse(dupAc).success).toBe(false);
    const dupQ = await withAcs();
    dupQ.questions.push({ ...dupQ.questions[0] });
    expect(screenBundleSchema.safeParse(dupQ).success).toBe(false);
  });
});

describe('questions', () => {
  it('creates project-scoped questions with the screen, item, mapped status and numbers', async () => {
    const r = await run(await withAcs());
    expect(r.counts.questions.created).toBe(3);
    const q1 = await qOf('sc1/Q1');
    expect(q1).toMatchObject({ projectId, screenId: r.screenDbId, priority: 'high', status: 'open', createdVia: 'ui', number: 1 });
    expect(q1.node?.externalKey).toBe('A1');
    expect(q1.body).toEqual({ vi: 'Which one?' });
    const q2 = await qOf('sc1/Q2');
    expect(q2).toMatchObject({ status: 'answered', number: 2, nodeId: null });
    expect(q2.answer).toEqual({ vi: 'About 100' });
    expect(q2.answeredAt).not.toBeNull();
    expect((await qOf('sc1/Q3')).status).toBe('closed');
  });

  it('numbers continue after the highest number in the project', async () => {
    await prisma.question.create({ data: { projectId, number: 7, body: { vi: 'x' } } });
    await run(await withAcs());
    expect((await qOf('sc1/Q1')).number).toBe(8);
  });

  it('a changed question is updated in place', async () => {
    await run(await withAcs());
    const before = await qOf('sc1/Q1');
    const changed = await withAcs();
    changed.questions[0].status = 'answered';
    changed.questions[0].answer = 'A';
    const again = await run(changed);
    expect(again.counts.questions.updated).toBe(1);
    const after = await qOf('sc1/Q1');
    expect(after).toMatchObject({ id: before.id, status: 'answered', number: before.number });
  });

  it('first import links each question to Qn and Qn#state, verbatim', async () => {
    const r = await run(await withAcs());
    expect(await linksOf({ questionId: (await qOf('sc1/Q1')).id })).toEqual({ Q1: 'verbatim', 'Q1#state': 'verbatim' });
    expect(r.uncovered.filter((k) => k.startsWith('Q'))).toEqual([]);
  });

  it('status, answer and priority always follow the file: a status changed in Canonspec is no edit', async () => {
    await run(await withAcs());
    const q = await qOf('sc1/Q1');
    await prisma.question.update({ where: { id: q.id }, data: { status: 'closed', priority: 'low', resolution: 'done by hand' } });
    const again = await run(await withAcs());
    expect(again.newlyRewritten).toEqual([]);
    expect(again.counts.questions).toMatchObject({ updated: 1, unchanged: 2 });
    expect(await qOf('sc1/Q1')).toMatchObject({ status: 'open', priority: 'high' });
  });

  it('body edited in Canonspec, then the file answers it: body kept, state from the file, not stale; then the file rewords it: stale', async () => {
    const first = await run(await withAcs());
    const q = await qOf('sc1/Q1');
    await prisma.question.update({ where: { id: q.id }, data: { body: { vi: 'Which one, really?' } } });

    const answered = await withAcs();
    answered.questions[0].status = 'answered';
    answered.questions[0].answer = 'The first';
    pieceOf(answered, 'Q1#state').text = 'priority: high\nanswer: The first\nstatus: answered';
    const r = await run(answered);
    expect(r.newlyRewritten).toEqual([{ kind: 'question', key: 'sc1/Q1' }]);
    expect(r.counts.questions).toMatchObject({ updated: 1, unchanged: 2 });
    expect(r.stale).toEqual([]);
    const after = await qOf('sc1/Q1');
    expect(after).toMatchObject({ body: { vi: 'Which one, really?' }, status: 'answered', answer: { vi: 'The first' }, priority: 'high' });
    expect(after.answeredAt).not.toBeNull();
    expect(await linksOf({ questionId: q.id })).toEqual({ Q1: 'rewritten', 'Q1#state': 'verbatim' });
    const stateLink = await prisma.sourceLink.findFirstOrThrow({ where: { questionId: q.id, piece: { key: 'Q1#state' } }, include: { piece: true } });
    expect(stateLink.hashAtWrite).toBe(stateLink.piece!.hash);

    // The file closes it: state follows again, the Q1#state link is refreshed, still not stale.
    const closed = await withAcs();
    closed.questions[0].status = 'closed';
    closed.questions[0].answer = 'The first';
    pieceOf(closed, 'Q1#state').text = 'priority: high\nanswer: The first\nstatus: closed';
    const c = await run(closed);
    expect(c.newlyRewritten).toEqual([]);
    expect(c.stale).toEqual([]);
    expect(await qOf('sc1/Q1')).toMatchObject({ body: { vi: 'Which one, really?' }, status: 'closed', resolution: 'Reflected in the spec file.' });
    const stateLink2 = await prisma.sourceLink.findFirstOrThrow({ where: { questionId: q.id, piece: { key: 'Q1#state' } }, include: { piece: true } });
    expect(stateLink2.hashAtWrite).toBe(stateLink2.piece!.hash);

    const reworded = structuredClone(closed);
    reworded.questions[0].body = 'Which one now?';
    pieceOf(reworded, 'Q1').text = 'problem: Which one now?';
    const w = await run(reworded);
    expect(w.stale).toEqual([{ kind: 'question', key: 'sc1/Q1', pieces: [{ key: 'Q1', removed: false }] }]);
    expect((await qOf('sc1/Q1')).body).toEqual({ vi: 'Which one, really?' });
    expect(first.screenDbId).toBe(w.screenDbId);
  });

  it('a rewritten question with a dropped link keeps it when Q1#state changes', async () => {
    const withRelated = async () => {
      const b = await withAcs();
      b.pieces.push({ key: 'related', kind: 'related', path: b.source.path, lineStart: 90, lineEnd: 92, text: '## Related\n- sc2' });
      return b;
    };
    await run(await withRelated());
    const q = await qOf('sc1/Q1');
    await prisma.question.update({ where: { id: q.id }, data: { body: { vi: 'Which one, really?' } } });
    await run(await withRelated());
    expect(await linksOf({ questionId: q.id })).toEqual({ Q1: 'rewritten', 'Q1#state': 'verbatim' });
    const related = await prisma.sourcePiece.findFirstOrThrow({ where: { projectId, key: 'related' } });
    const dropped = await prisma.sourceLink.create({
      data: { projectId, pieceId: related.id, mode: 'dropped', hashAtWrite: related.hash, note: 'not part of the screen', questionId: q.id },
    });

    const answered = await withRelated();
    answered.questions[0].status = 'answered';
    answered.questions[0].answer = 'The first';
    pieceOf(answered, 'Q1#state').text = 'priority: high\nanswer: The first\nstatus: answered';
    await run(answered);
    expect(await prisma.sourceLink.findUnique({ where: { id: dropped.id } })).toEqual(dropped);
    expect(await linksOf({ questionId: q.id })).toEqual({ Q1: 'rewritten', 'Q1#state': 'verbatim', related: 'dropped' });
  });

  it('idempotent re-import of an edited, answered question writes nothing', async () => {
    await run(await withAcs());
    const q = await qOf('sc1/Q1');
    await prisma.question.update({ where: { id: q.id }, data: { body: { vi: 'Mine' } } });
    const answered = await withAcs();
    answered.questions[0].status = 'answered';
    answered.questions[0].answer = 'Yes';
    pieceOf(answered, 'Q1#state').text = 'answer: Yes';
    await run(answered);
    const links = await allLinks();
    const rows = await prisma.question.findMany({ orderBy: { id: 'asc' } });
    const acs = await prisma.acceptanceCriterion.findMany({ orderBy: { id: 'asc' } });
    const again = await run(answered);
    expect(again.newlyRewritten).toEqual([]);
    expect(again.counts.questions).toEqual({ created: 0, updated: 0, deleted: 0, unchanged: 3 });
    expect(again.counts.acs).toEqual({ created: 0, updated: 0, deleted: 0, unchanged: 2 });
    expect(await allLinks()).toEqual(links);
    expect(await prisma.question.findMany({ orderBy: { id: 'asc' } })).toEqual(rows);
    expect(await prisma.acceptanceCriterion.findMany({ orderBy: { id: 'asc' } })).toEqual(acs);
  });

  it('a 1a question (no links, 1a hash): unedited gets links and the new hash; body edited becomes rewritten at the current hash', async () => {
    await run(await withAcs());
    const legacy = (body: string) => importRowHash('question', { body: { vi: body }, answer: {}, priority: 'high', status: 'open', item: 'A1' });
    const as1a = async () => {
      const q = await qOf('sc1/Q1');
      await prisma.sourceLink.deleteMany({ where: { questionId: q.id } });
      await prisma.question.update({ where: { id: q.id }, data: { importHash: legacy('Which one?') } });
      return q;
    };
    let q = await as1a();
    let r = await run(await withAcs());
    expect(r.newlyRewritten).toEqual([]);
    expect(await linksOf({ questionId: q.id })).toEqual({ Q1: 'verbatim', 'Q1#state': 'verbatim' });
    expect((await qOf('sc1/Q1')).importHash).not.toBe(legacy('Which one?'));

    q = await as1a();
    await prisma.question.update({ where: { id: q.id }, data: { body: { vi: 'Edited' } } });
    r = await run(await withAcs());
    expect(r.newlyRewritten).toEqual([{ kind: 'question', key: 'sc1/Q1' }]);
    expect(r.stale).toEqual([]);
    expect(await linksOf({ questionId: q.id })).toEqual({ Q1: 'rewritten', 'Q1#state': 'verbatim' });
    expect((await qOf('sc1/Q1')).body).toEqual({ vi: 'Edited' });
  });

  it('a vanished question is closed, never deleted, and not changed again next time', async () => {
    await run(await withAcs());
    const gone = await withAcs();
    gone.questions = gone.questions.filter((q) => q.key !== 'sc1/Q1');
    await run(gone);
    const q = await qOf('sc1/Q1');
    expect(q.status).toBe('closed');
    expect(q.resolution).toBeTruthy();
    const third = await run(gone);
    expect(third.counts.questions.updated).toBe(0);
    // reappears: updated normally, back to open
    await run(await withAcs());
    expect((await qOf('sc1/Q1')).status).toBe('open');
  });

  it('a vanished rewritten question is closed, kept and stale as removed; an edited one becomes rewritten', async () => {
    await run(await withAcs());
    const q = await qOf('sc1/Q1');
    await prisma.question.update({ where: { id: q.id }, data: { body: { vi: 'Mine' } } });
    const gone = await withAcs();
    gone.questions = gone.questions.filter((x) => x.key !== 'sc1/Q1');
    gone.pieces = gone.pieces.filter((p) => p.key !== 'Q1' && p.key !== 'Q1#state');
    const r = await run(gone);
    expect(r.newlyRewritten).toEqual([{ kind: 'question', key: 'sc1/Q1' }]);
    expect(await qOf('sc1/Q1')).toMatchObject({ status: 'closed', body: { vi: 'Mine' }, resolution: 'No longer in the imported spec file.' });
    expect(r.stale).toEqual([{ kind: 'question', key: 'sc1/Q1', pieces: [{ key: 'Q1', removed: true }] }]);
    const again = await run(gone);
    expect(again.newlyRewritten).toEqual([]);
    expect(again.counts.questions.updated).toBe(0);
    expect(again.stale).toEqual(r.stale);
  });

  it('a vanished question already rewritten is closed too', async () => {
    await run(await withAcs());
    const q = await qOf('sc1/Q1');
    await prisma.question.update({ where: { id: q.id }, data: { body: { vi: 'Mine' } } });
    await run(await withAcs());
    expect(await linksOf({ questionId: q.id })).toEqual({ Q1: 'rewritten', 'Q1#state': 'verbatim' });
    const gone = await withAcs();
    gone.questions = gone.questions.filter((x) => x.key !== 'sc1/Q1');
    gone.pieces = gone.pieces.filter((p) => p.key !== 'Q1' && p.key !== 'Q1#state');
    const r = await run(gone);
    expect(r.newlyRewritten).toEqual([]);
    expect(r.counts.questions.updated).toBe(1);
    expect(await qOf('sc1/Q1')).toMatchObject({ status: 'closed', body: { vi: 'Mine' } });
    expect(r.stale).toEqual([{ kind: 'question', key: 'sc1/Q1', pieces: [{ key: 'Q1', removed: true }] }]);
  });

  it('an unknown item key leaves the question at screen level and is listed', async () => {
    const r = await run(await withAcs({ questions: [{ key: 'sc1/Q1', body: 'b', priority: 'normal', status: 'open', itemKey: 'NOPE' }] }));
    expect((await qOf('sc1/Q1')).nodeId).toBeNull();
    expect(r.unresolved.some((u) => u.startsWith('sc1/Q1: item NOPE'))).toBe(true);
  });
});

describe('question lookup and closed status', () => {
  it('importing SCR_001 does not touch the questions of SCR1001 (LIKE wildcard)', async () => {
    const other = await makeBundle({
      screen: { screenId: 'SCR1001', name: 'Other', description: '' },
      designs: [], items: [], rules: [], sections: [],
      questions: [{ key: 'SCR1001/Q1', body: 'keep me', priority: 'normal', status: 'open' }],
    });
    await run(other);
    const mine = await makeBundle({ screen: { screenId: 'SCR_001', name: 'Mine', description: '' }, designs: [], items: [], rules: [], sections: [], questions: [] });
    await run(mine);
    expect((await qOf('SCR1001/Q1')).status).toBe('open');
  });

  it('a question closed in the file gets a default resolution; a written one is kept', async () => {
    await run(await withAcs());
    expect((await qOf('sc1/Q3')).resolution).toBe('Reflected in the spec file.');
    const q = await qOf('sc1/Q1');
    await prisma.question.update({ where: { id: q.id }, data: { resolution: 'mine' } });
    const changed = await withAcs();
    changed.questions[0].status = 'closed';
    await run(changed);
    expect(await qOf('sc1/Q1')).toMatchObject({ status: 'closed', resolution: 'mine' });
  });
});

describe('size', () => {
  it('a screen with ~85 ACs and ~60 questions applies in well under the transaction timeout', async () => {
    const acs = Array.from({ length: 85 }, (_, i) => ({ key: `AC-${i + 1}`, section: 'A', given: `g${i}`, when: 'w', then: 't', targets: ['A1', 'B1'] }));
    const questions = Array.from({ length: 60 }, (_, i) => ({ key: `sc1/Q${i + 1}`, body: `q${i}`, priority: 'normal', status: 'open', itemKey: 'A1' }));
    const bundle = await makeBundle({ acs, questions });
    const t0 = Date.now();
    await run(bundle);
    const first = Date.now() - t0;
    const t1 = Date.now();
    const again = await run(bundle);
    const second = Date.now() - t1;
    console.log(`[timing] first import ${first} ms, re-import ${second} ms`);
    expect(again.counts.acs.unchanged).toBe(85);
    expect(first).toBeLessThan(10_000);
  });
});
