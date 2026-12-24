// write_reading_screen's ACs and questions (design 2026-12-22-spec-rewrite §5.6, plan part 2–3
// Task 7): ACs with one target, a title and a wait question; BrSE questions rewritten while their
// state keeps following the file; spec issues (`I-n`) as the reading layer's own questions.
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { readingStatus } = await import('@/lib/reading/status');
const { writeReadingScreenCore } = await import('@/lib/reading/write-screen');
const { actorFor, createTestProject, createTestScreen, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { atCommit, base, C1, C2, run: runAs } = await import('./screen-fixture');

type Input = import('@/lib/reading/write-schema').ReadingScreenInput;
type Bundle = import('../spec-import/helpers').Bundle;

let uploads: string;
beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-reading-acq-'));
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

const run = (bundle: Bundle) => runAs(user, projectId, bundle);
const write = (input: Omit<Input, 'projectId' | 'screen'>) => writeReadingScreenCore(actorFor(user), { projectId, screen: 'sc1', ...input });
async function written(input: Omit<Input, 'projectId' | 'screen'>) {
  const r = await write(input);
  if (!r.success) throw new Error(r.error);
  return r.data;
}
const refused = async (input: Omit<Input, 'projectId' | 'screen'>) => {
  const r = await write(input);
  expect(r.success).toBe(false);
  return r.success ? '' : r.error;
};
const status = () => prisma.$transaction((tx) => readingStatus(tx, { projectId, scope: 'sc1' }));
const ac = (key: string) => prisma.acceptanceCriterion.findFirst({ where: { screen: { projectId, screenId: 'sc1' }, externalKey: key }, include: { targets: true } });
const question = (key: string) => prisma.question.findFirst({ where: { projectId, externalKey: `sc1/${key}` } });
const node = (key: string) => prisma.node.findFirstOrThrow({ where: { screen: { projectId, screenId: 'sc1' }, externalKey: key } });
async function linksOf(where: { acId?: string; questionId?: string }) {
  const rows = await prisma.sourceLink.findMany({ where, include: { piece: true } });
  return rows.map((l) => [l.piece?.key ?? `added: ${l.note}`, l.mode, l.piece ? l.hashAtWrite === l.piece.hash : null] as const).sort((a, b) => a[0].localeCompare(b[0]));
}

const split = (key: string, then: string, extra: Partial<NonNullable<Input['acs']>[number]> = {}) => ({
  key,
  title: `Tìm theo từ khoá ${key}`,
  given: 'Người dùng ở màn tìm sách',
  when: 'Nhập từ khoá và bấm Tìm',
  then,
  target: 'B1',
  sources: ['AC-2'],
  ...extra,
});

describe('write_reading_screen: ACs', () => {
  it('AC-2.1 from AC-2 targets B1 only, sits in its section, keeps its title, and deletes the verbatim AC-2 it covers; AC-2.2 may link AC-2 too', async () => {
    await run(atCommit(await base(), C1));
    const out = await written({ acs: [split('AC-2.1', 'Hiện sách khớp')] });
    expect(out.written).toEqual([{ kind: 'ac', key: 'AC-2.1', action: 'created' }]);
    expect(out.deleted).toEqual([{ kind: 'ac', key: 'AC-2', why: 'covered' }]);
    expect(await ac('AC-2')).toBeNull();
    const a = (await ac('AC-2.1'))!;
    const b1 = await node('B1');
    expect(a.targets.map((t) => t.nodeId)).toEqual([b1.id]);
    expect(a.sectionId).toBe(b1.sectionId);
    expect([a.title, a.given, a.when, a.then, a.verify, a.status]).toEqual(['Tìm theo từ khoá AC-2.1', 'Người dùng ở màn tìm sách', 'Nhập từ khoá và bấm Tìm', 'Hiện sách khớp', 'manual', 'confirmed']);
    // A split key has no number of its own: after the screen's last.
    expect(a.number).toBe(3);
    expect(await linksOf({ acId: a.id })).toEqual([['AC-2', 'rewritten', true]]);
    const revs = await prisma.acRevision.findMany({ where: { acId: a.id } });
    expect(revs.map((r) => r.data)).toEqual([
      { given: a.given, when: a.when, then: a.then, verify: 'manual', status: 'confirmed', sectionId: b1.sectionId, targetIds: [b1.id] },
    ]);
    expect(out.check.counts).toMatchObject({ acs: 2, acsTestableNow: 2, issues: 0 });

    const two = await written({ acs: [split('AC-2.2', 'Không có sách: hiện thông báo', { when: '' })] });
    expect(two.written).toEqual([{ kind: 'ac', key: 'AC-2.2', action: 'created' }]);
    const a2 = (await ac('AC-2.2'))!;
    expect([a2.number, a2.order > a.order, a2.when]).toEqual([4, true, '']);
    expect(await prisma.sourceLink.count({ where: { mode: 'rewritten', piece: { key: 'AC-2' } } })).toBe(2);
  });

  it('writing the same AC again changes nothing and writes no revision; a change writes one', async () => {
    await run(atCommit(await base(), C1));
    await written({ acs: [split('AC-2.1', 'Hiện sách khớp')] });
    const id = (await ac('AC-2.1'))!.id;
    await written({ acs: [split('AC-2.1', 'Hiện sách khớp')] });
    expect(await prisma.acRevision.count({ where: { acId: id } })).toBe(1);
    const out = await written({ acs: [split('AC-2.1', 'Hiện sách khớp', { target: 'A1', verify: 'auto' })] });
    expect(out.written).toEqual([{ kind: 'ac', key: 'AC-2.1', action: 'updated' }]);
    const a = (await ac('AC-2.1'))!;
    const a1 = await node('A1');
    expect([a.id, a.targets.map((t) => t.nodeId), a.sectionId, a.verify]).toEqual([id, [a1.id], a1.sectionId, 'auto']);
    expect(await prisma.acRevision.count({ where: { acId: id } })).toBe(2);
  });

  it('the wait question: Qn of the screen, a full key, an I-n of the same call, Q-<number> of a question made in Canonspec; unknown refused', async () => {
    await run(atCommit(await base(), C1));
    const q1 = (await question('Q1'))!;
    const out = await written({
      questions: [{ key: 'I-1', body: 'Từ khoá rỗng thì sao?', added: 'found while rewriting' }],
      acs: [
        split('AC-2.1', 'a', { waitQuestion: 'Q1' }),
        split('AC-2.2', 'b', { waitQuestion: 'sc1/Q3' }),
        split('AC-2.3', 'c', { waitQuestion: 'I-1' }),
      ],
    });
    // ACs before questions, as the input lists them.
    expect(out.written.map((w) => `${w.kind} ${w.key}`)).toEqual(['ac AC-2.1', 'ac AC-2.2', 'ac AC-2.3', 'question I-1']);
    const i1 = (await question('I-1'))!;
    expect((await ac('AC-2.1'))!.waitQuestionId).toBe(q1.id);
    expect((await ac('AC-2.2'))!.waitQuestionId).toBe((await question('Q3'))!.id);
    expect((await ac('AC-2.3'))!.waitQuestionId).toBe(i1.id);
    // Every wait question is open: only AC-1 is testable now.
    expect(out.check.counts).toMatchObject({ acs: 4, acsTestableNow: 1 });

    // Q-<number> names a question made in Canonspec (a keyed one's number is never shown).
    const made = await prisma.question.create({ data: { projectId, number: i1.number + 1, body: { vi: 'Hỏi thêm' } } });
    await written({ acs: [split('AC-2.3', 'c', { waitQuestion: `Q-${made.number}` })] });
    expect((await ac('AC-2.3'))!.waitQuestionId).toBe(made.id);
    expect(await refused({ acs: [split('AC-2.3', 'c', { waitQuestion: `Q-${i1.number}` })] })).toBe(`acs[0]: unknown wait question "Q-${i1.number}"`);
    await written({ acs: [split('AC-2.3', 'c')] });
    expect((await ac('AC-2.3'))!.waitQuestionId).toBeNull();

    expect(await refused({ acs: [split('AC-2.4', 'd', { waitQuestion: 'Q9' })] })).toBe('acs[0]: unknown wait question "Q9"');
    expect(await refused({ acs: [split('AC-2.4', 'd', { waitQuestion: 'Q-999' })] })).toBe('acs[0]: unknown wait question "Q-999"');
    expect(await ac('AC-2.4')).toBeNull();
  });

  it('refuses a target that is not on the screen, and one replace: true deletes', async () => {
    await run(atCommit(await base(), C1));
    expect(await refused({ acs: [split('AC-2.1', 'a', { target: 'C9' })] })).toBe('acs[0]: no item or part "C9" on this screen or in this call');
    await written({ items: [{ key: 'C1', name: { vi: 'Mới' }, type: 'Text', logic: 'x', added: 'a new card' }] });
    expect(await refused({ replace: true, acs: [split('AC-2.1', 'a', { target: 'C1' })] })).toBe(
      'acs[0]: "C1" is not in this call\'s items or parts, and replace: true deletes it',
    );
    // A card of the same call is a target.
    const out = await written({ items: [{ key: 'C2', name: { vi: 'Mới 2' }, type: 'Text', logic: 'x', added: 'a new card' }], acs: [split('AC-2.1', 'a', { target: 'C2' })] });
    expect((await ac('AC-2.1'))!.targets.map((t) => t.nodeId)).toEqual([(await node('C2')).id]);
    expect(out.written.map((w) => w.key)).toEqual(['C2', 'AC-2.1']);
  });

  it('the next import of the same commit leaves rewritten ACs alone and does not bring back the covered AC-2; AC-1 on a rewritten A1 stays verbatim', async () => {
    const bundle = atCommit(await base(), C1);
    await run(bundle);
    await written({
      items: [{ key: 'A1', name: { vi: 'Nút tìm' }, type: 'Button', logic: 'Tìm sách.', sources: ['item:A1'] }],
      acs: [split('AC-2.1', 'a'), split('AC-2.2', 'b')],
    });
    const before = await prisma.acceptanceCriterion.findMany({ orderBy: { number: 'asc' }, include: { targets: true } });
    const again = await run(bundle);
    expect(again.newlyRewritten).toEqual([]);
    expect(again.counts.acs).toEqual({ created: 0, updated: 0, unchanged: 1, deleted: 1 });
    expect(await prisma.acceptanceCriterion.findMany({ orderBy: { number: 'asc' }, include: { targets: true } })).toEqual(before);
    expect(await linksOf({ acId: (await ac('AC-1'))!.id })).toEqual([['AC-1', 'verbatim', true]]);
    expect((await status()).stale).toEqual([]);
  });

  it('replace: true deletes the rewritten ACs it does not name; the next import brings AC-2 back verbatim', async () => {
    const bundle = atCommit(await base(), C1);
    await run(bundle);
    await written({ acs: [split('AC-2.1', 'a')] });
    const out = await written({ replace: true, acs: [] });
    expect(out.deleted).toEqual([{ kind: 'ac', key: 'AC-2.1', why: 'replace' }]);
    expect(out.notShown).toContain('AC-2');
    expect(out.reimport).toBe('canonspec import /work/spec-folder --ref aaaaaaa');
    const again = await run(bundle);
    expect(again.newlyRewritten).toEqual([]);
    expect(await linksOf({ acId: (await ac('AC-2'))!.id })).toEqual([['AC-2', 'verbatim', true]]);
  });
});

describe('write_reading_screen: questions', () => {
  it('Q1 rewritten: body and item change, status and priority kept; after v2 answers Q1 its status, answer and priority follow the file and the body stays', async () => {
    await run(atCommit(await base(), C1));
    const before = (await question('Q1'))!;
    expect(await refused({ questions: [{ key: 'Q1', body: 'Chọn sách nào?', priority: 'low', sources: ['Q1'] }] })).toBe(
      'questions[0]: the priority of Qn follows the spec file; set it only on I-n questions',
    );
    expect(await question('Q1')).toEqual(before);
    const out = await written({ questions: [{ key: 'Q1', body: 'Chọn sách nào?', item: 'A1', sources: ['Q1'] }] });
    expect(out.written).toEqual([{ kind: 'question', key: 'Q1', action: 'updated' }]);
    const q = (await question('Q1'))!;
    expect([q.id, q.body, q.nodeId, q.priority, q.status, q.createdVia]).toEqual([before.id, { vi: 'Chọn sách nào?' }, (await node('A1')).id, 'high', 'open', before.createdVia]);
    expect(await linksOf({ questionId: q.id })).toEqual([
      ['Q1', 'rewritten', true],
      ['Q1#state', 'verbatim', true],
    ]);

    const v2 = await base({
      questions: [
        { key: 'sc1/Q1', body: 'Which one?', priority: 'low', status: 'answered', answer: 'The first.', itemKey: 'B1' },
        { key: 'sc1/Q3', body: 'Max length?', priority: 'normal', status: 'open' },
      ],
    });
    const again = await run(atCommit(v2, C2, { texts: { 'Q1#state': 'answered: The first.' } }));
    expect(again.newlyRewritten).toEqual([]);
    const after = (await question('Q1'))!;
    expect([after.status, after.answer, after.priority]).toEqual(['answered', { vi: 'The first.' }, 'low']);
    expect([after.body, after.nodeId]).toEqual([{ vi: 'Chọn sách nào?' }, (await node('A1')).id]);
    expect((await status()).stale).toEqual([]);
  });

  it('a Qn not in the file is refused; I-1 is created as the agent\'s open question with the next number, and written again in place', async () => {
    await run(atCommit(await base(), C1));
    expect(await refused({ questions: [{ key: 'Q7', body: 'x', sources: ['Q1'] }] })).toBe(
      'questions[0]: no question "Q7" on this screen: a Qn question comes from the spec file; write a spec issue as I-n',
    );
    const top = (await prisma.question.aggregate({ where: { projectId }, _max: { number: true } }))._max.number!;
    const out = await written({ questions: [{ key: 'I-1', body: 'Hai chỗ nói khác nhau', item: 'B1', sources: ['item:B1'] }] });
    expect(out.written).toEqual([{ kind: 'question', key: 'I-1', action: 'created' }]);
    const i1 = (await question('I-1'))!;
    expect([i1.number, i1.createdVia, i1.status, i1.priority, i1.body, i1.nodeId, i1.createdById]).toEqual([
      top + 1,
      'agent',
      'open',
      'normal',
      { vi: 'Hai chỗ nói khác nhau' },
      (await node('B1')).id,
      user.id,
    ]);
    expect(await linksOf({ questionId: i1.id })).toEqual([['item:B1', 'rewritten', true]]);
    const again = await written({ questions: [{ key: 'I-1', body: 'Hai chỗ nói khác nhau (sửa)', priority: 'high', added: 'found while rewriting' }] });
    expect(again.written).toEqual([{ kind: 'question', key: 'I-1', action: 'updated' }]);
    const after = (await question('I-1'))!;
    expect([after.id, after.body, after.nodeId, after.priority]).toEqual([i1.id, { vi: 'Hai chỗ nói khác nhau (sửa)' }, null, 'high']);
    expect(await linksOf({ questionId: i1.id })).toEqual([['added: found while rewriting', 'added', null]]);
  });

  it('the next import leaves I-1 open and untouched', async () => {
    const bundle = atCommit(await base(), C1);
    await run(bundle);
    await written({ questions: [{ key: 'I-1', body: 'Vấn đề', added: 'found while rewriting' }] });
    const before = (await question('I-1'))!;
    const again = await run(bundle);
    expect(again.newlyRewritten).toEqual([]);
    expect(await question('I-1')).toEqual(before);
  });

  it('replace: true deletes an I-n it does not name, and gives a rewritten Q1 back to the file, which the next import rewrites', async () => {
    const bundle = atCommit(await base(), C1);
    await run(bundle);
    await written({
      questions: [
        { key: 'Q1', body: 'Chọn sách nào?', sources: ['Q1'], issue: { title: 't', context: 'c', impact: 'i', sides: [{ label: 'a', quote: 'source of Q1', piece: 'Q1' }, { label: 'b', quote: 'x', url: 'https://example.com/x' }] } },
        { key: 'I-1', body: 'Vấn đề', added: 'found while rewriting' },
      ],
      acs: [split('AC-2.1', 'a', { waitQuestion: 'I-1' })],
    });
    expect(await refused({ replace: true, acs: [split('AC-2.1', 'a', { waitQuestion: 'I-1' })] })).toBe(
      'acs[0]: wait question "I-1" is not in this call, and replace: true deletes it',
    );
    // The verbatim AC-1 and an AC of another screen wait on I-1 too (set by a person).
    const i1 = (await question('I-1'))!;
    await prisma.acceptanceCriterion.update({ where: { id: (await ac('AC-1'))!.id }, data: { waitQuestionId: i1.id } });
    const sc2 = await createTestScreen(projectId, { screenId: 'sc2' });
    const other = await prisma.acceptanceCriterion.create({ data: { screenId: sc2.id, number: 7, order: 0, given: 'g', when: 'w', then: 't', externalKey: 'AC-7', waitQuestionId: i1.id } });
    const out = await written({ replace: true, acs: [split('AC-2.1', 'a')] });
    expect(out.deleted).toEqual(expect.arrayContaining([{ kind: 'question', key: 'Q1', why: 'replace' }, { kind: 'question', key: 'I-1', why: 'replace' }]));
    expect(await question('I-1')).toBeNull();
    // Every AC that waited on I-1 now waits on nothing, and the result says which.
    expect(out.clearedWaits).toEqual(
      expect.arrayContaining([
        { ac: 'AC-1', question: 'I-1' },
        { ac: 'AC-2.1', question: 'I-1' },
        { ac: 'sc2/AC-7', question: 'I-1' },
      ]),
    );
    expect(out.clearedWaits).toHaveLength(3);
    expect((await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: other.id } })).waitQuestionId).toBeNull();
    const q1 = (await question('Q1'))!;
    expect(q1.issue).toBeNull();
    expect(await linksOf({ questionId: q1.id })).toEqual([
      ['Q1', 'verbatim', true],
      ['Q1#state', 'verbatim', true],
    ]);
    const again = await run(bundle);
    expect(again.newlyRewritten).toEqual([]);
    expect((await question('Q1'))!.body).toEqual({ vi: 'Which one?' });
    expect((await question('Q1'))!.nodeId).toBe((await node('B1')).id);
  });

  it('a spec issue: quotes checked and pinned, a quoted piece must be a source, the design box must exist', async () => {
    await run(atCommit(await base(), C1));
    const issue = {
      title: 'Độ dài tối đa',
      box: { designKey: 'list', x: 0.4, y: 0.1, w: 0.2, h: 0.2 },
      context: 'Ô từ khoá',
      impact: 'Không biết giới hạn',
      sides: [
        { label: 'Bảng mục', quote: 'source  of\nitem:B1', piece: 'item:B1' },
        { label: 'Câu hỏi', quote: 'source of Q3', piece: 'Q3' },
      ],
    };
    const out = await written({ questions: [{ key: 'I-1', body: 'Giới hạn là bao nhiêu?', item: 'B1', sources: ['item:B1', 'Q3'], issue }] });
    expect(out.check.counts.issues).toBe(1);
    const stored = (await question('I-1'))!.issue as { sides: Record<string, unknown>[] };
    const piece = await prisma.sourcePiece.findFirstOrThrow({ where: { projectId, key: 'item:B1' } });
    expect(stored.sides[0]).toEqual({ label: 'Bảng mục', quote: 'source  of\nitem:B1', piece: 'item:B1', commit: C1, path: piece.path, lineStart: piece.lineStart, lineEnd: piece.lineEnd, hash: piece.hash });

    expect(await refused({ questions: [{ key: 'I-2', body: 'x', sources: ['item:B1'], issue }] })).toBe('questions[0].issue.sides[1]: link the quoted pieces in sources');
    expect(await refused({ questions: [{ key: 'I-2', body: 'x', sources: ['item:B1', 'Q3'], issue: { ...issue, box: { ...issue.box, designKey: 'nope' } } }] })).toBe(
      'questions[0].issue.box: no design "nope" on this screen',
    );
    expect(
      await refused({ questions: [{ key: 'I-2', body: 'x', sources: ['item:B1', 'Q3'], issue: { ...issue, sides: [issue.sides[0], { ...issue.sides[1], quote: 'not there' }] } }] }),
    ).toBe('questions[0].issue.sides[1]: the quote is not in Q3 at aaaaaaa');
    expect(await question('I-2')).toBeNull();
  });
});
