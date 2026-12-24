// The reading checks on stored data (design 2026-12-22-spec-rewrite §5.7, plan part 2–3 Task 8):
// one load of a screen after real writes, the counts, the checks a write runs inside its
// transaction (an error refuses the whole call), the project parts, and acks waiting for review.
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { runProjectReadingChecks, runReadingChecks } = await import('@/lib/reading/checks');
const { writeReadingScreenCore } = await import('@/lib/reading/write-screen');
const { importProjectBundle } = await import('@/lib/spec-import/apply-project');
const { KEPT_BEFORE_TRACKING } = await import('@/lib/source/links');
const { makeProjectBundle } = await import('../spec-import/helpers');
const { actorFor, createTestProject, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { atCommit, base, C1, C2, run: runAs } = await import('./screen-fixture');

type Input = import('@/lib/reading/write-schema').ReadingScreenInput;
type Bundle = import('../spec-import/helpers').Bundle;

let uploads: string;
beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-reading-checks-'));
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
const screenDbId = async () => (await prisma.screen.findFirstOrThrow({ where: { projectId, screenId: 'sc1' } })).id;
const check = async () => {
  const id = await screenDbId();
  return prisma.$transaction((tx) => runReadingChecks(tx, { projectId, screenDbId: id }));
};
const of = (r: { warnings: { check: string; key: string }[] }, id: string) => r.warnings.filter((f) => f.check === id).map((f) => f.key);

const b1 = (extra: Record<string, unknown> = {}) => ({
  key: 'B1',
  name: { vi: 'Ô từ khoá', ja: 'キーワード' },
  type: 'Textbox' as const,
  logic: 'Nhập từ khoá để tìm sách.',
  sources: ['item:B1', 'data:B1', 'display:B1'],
  ...extra,
});
const acWaiting = (key: string, waitQuestion?: string) => ({
  key,
  title: `Tìm ${key}`,
  given: 'Người dùng đang tìm sách',
  when: 'Nhập từ khoá và bấm Tìm',
  then: `Hiện kết quả ${key}`,
  target: 'B1',
  sources: ['AC-2'],
  ...(waitQuestion ? { waitQuestion } : {}),
});

/** Everything a refused write must leave as it was. */
async function snapshot() {
  const id = await screenDbId();
  return {
    nodes: await prisma.node.findMany({ where: { screenId: id }, include: { spec: true }, orderBy: { id: 'asc' } }),
    acs: await prisma.acceptanceCriterion.findMany({ where: { screenId: id }, include: { targets: true }, orderBy: { id: 'asc' } }),
    questions: await prisma.question.findMany({ where: { projectId }, orderBy: { id: 'asc' } }),
    links: await prisma.sourceLink.findMany({ where: { projectId }, orderBy: { id: 'asc' } }),
    versions: await prisma.screenVersion.count({ where: { screenId: id } }),
  };
}

describe('runReadingChecks on a written screen', () => {
  it('the write result carries the check; acsTestableNow leaves out the AC waiting on the open Q1; wait-question warns once Q1 is closed', async () => {
    await run(atCommit(await base(), C1));
    const out = await written({ items: [b1()], acs: [acWaiting('AC-2.1', 'Q1'), acWaiting('AC-2.2')] });
    expect(out.check.errors).toEqual([]);
    expect(out.check.counts).toEqual({ cards: 2, parts: 3, acs: 3, acsTestableNow: 2, issues: 0, stale: 0, staleDropped: 0, notShown: 0, notRewritten: out.check.counts.notRewritten, acksWaitingReview: 0 });
    expect(out.check.counts.notRewritten).toBeGreaterThan(0);
    expect(await check()).toEqual(out.check);

    // Q1 answered in the file: the AC is testable now, but an answer may leave part open, so no warning yet.
    const q1 = (status: string) => ({ key: 'sc1/Q1', body: 'Which one?', priority: 'high', status, itemKey: 'B1', answer: 'This one' });
    const q3 = { key: 'sc1/Q3', body: 'Max length?', priority: 'normal', status: 'open' };
    await run(atCommit(await base({ questions: [q1('answered'), q3] }), C2));
    const after = await check();
    expect(after.counts.acsTestableNow).toBe(3);
    expect(after.warnings.filter((f) => f.check === 'wait-question')).toEqual([]);

    // Q1 closed: the wait no longer applies.
    const third = atCommit(await base({ questions: [q1('closed'), q3] }), C2);
    await run({ ...third, sync: { ...third.sync, commit: 'ccccccc3333' } });
    const closed = await check();
    expect(closed.counts.acsTestableNow).toBe(3);
    expect(closed.warnings.filter((f) => f.check === 'wait-question')).toEqual([
      { check: 'wait-question', key: 'AC-2.1', message: 'waits on Q1, which is closed: the wait no longer applies; remove it or rewrite the AC from the answer' },
    ]);
  });

  it('japanese meaning: itemName.ja and Vietnamese-only text give none; a bare Japanese run in the logic gives one', async () => {
    await run(atCommit(await base(), C1));
    const clean = await written({ items: [b1({ logic: 'Bấm `貸出` (cho mượn) để mượn. 貸出 (kashidashi – cho mượn) xong.', facts: '- Tối đa 100 ký tự' })] });
    expect(of(clean.check, 'japanese-meaning')).toEqual([]);
    const bare = await written({ items: [b1({ logic: '貸出 là nút chính' })] });
    expect(bare.check.warnings.filter((f) => f.check === 'japanese-meaning')).toEqual([
      { check: 'japanese-meaning', key: 'B1', message: 'logic: 貸出 needs its meaning in Latin letters in ( … ) in the same sentence' },
    ]);
  });

  it('reads the text checks, item box and card checks from the stored rows', async () => {
    await run(atCommit(await base(), C1));
    const name = (await prisma.screen.findFirstOrThrow({ where: { projectId, screenId: 'sc1' } })).name;
    const sentence = 'Kết quả tìm kiếm hiện theo thứ tự tên sách tăng dần.';
    const out = await written({
      items: [
        b1({ logic: `Ở màn này, nhập từ khoá. ${sentence}` }),
        { key: 'C1', name: { vi: 'Kết quả' }, type: 'Text', logic: `Mở sc1 ${name}. ${sentence}`, added: 'ô kết quả thiếu trong spec' },
      ],
    });
    expect(out.check.errors).toEqual([]);
    expect(of(out.check, 'bare-screen-ref')).toEqual(['B1']);
    expect(of(out.check, 'duplicate-text')).toEqual(['C1']);
    expect(of(out.check, 'item-box')).toEqual(['C1']);
    expect(of(out.check, 'card-ac-or-gap')).toEqual(['C1']);
  });

  it('a part-1 kept row alone does not own the screen: no coverage warnings', async () => {
    await run(atCommit(await base(), C1));
    const br = await prisma.node.findFirstOrThrow({ where: { screen: { projectId, screenId: 'sc1' }, externalKey: 'BR-1' } });
    await prisma.sourceLink.create({ data: { projectId, pieceId: null, mode: 'added', note: KEPT_BEFORE_TRACKING, nodeId: br.id } });
    const r = await check();
    expect(r.warnings).toEqual([]);
    expect(r.counts.notRewritten).toBe(0);
  });

  it("counts the screen's acks no person has reviewed yet", async () => {
    await run(atCommit(await base(), C1));
    const ack = { projectId, elementKind: 'item', elementId: 'x', elementKey: 'sc1/B1', pieceKey: 'item:B1', toHash: 'h', note: 'chỉ sửa lỗi chính tả', via: 'agent' };
    await prisma.sourceAck.createMany({ data: [ack, { ...ack, reviewedAt: new Date() }, { ...ack, elementKey: 'sc2/B1' }] });
    expect((await check()).counts.acksWaitingReview).toBe(1);
  });
});

describe('errors refuse the write inside its transaction', () => {
  it('an AC not written from its own piece refuses the whole call after its items were written: nothing stored', async () => {
    await run(atCommit(await base(), C1));
    const before = await snapshot();
    const r = await write({
      items: [b1()],
      parts: [{ key: 'COMMON', name: 'Chung', logic: 'Quy tắc chung.', added: 'gom các quy tắc chung' }],
      acs: [acWaiting('AC-2.1'), { ...acWaiting('AC-2.2'), sources: ['item:B1'] }],
    });
    expect(r).toEqual({ success: false, error: 'check failed: own-pieces AC-2.2: AC-2.2 is not written from its own piece AC-2: name it in sources' });
    expect(await snapshot()).toEqual(before);
  });

  it('an item card written only from other pieces is refused', async () => {
    await run(atCommit(await base(), C1));
    const r = await write({ items: [b1({ sources: ['data:B1'] })] });
    expect(r).toEqual({ success: false, error: 'check failed: own-pieces B1: B1 is not written from its own piece item:B1: name it in sources' });
  });

  it('a stored issue whose quote is no longer in its piece at the pinned hash is an error, the next write is refused, and writing the question without issue clears it', async () => {
    await run(atCommit(await base(), C1));
    await written({ questions: [{ key: 'I-1', body: 'Thiếu giới hạn', sources: ['item:B1'], issue: { title: 't', context: 'c', impact: 'i', sides: [{ label: 'Spec', quote: 'source of item:B1', piece: 'item:B1' }, { label: 'Web', quote: 'x', url: 'https://example.com/x' }] } }] });
    expect((await check()).errors).toEqual([]);
    expect((await check()).counts.issues).toBe(1);

    const q = await prisma.question.findFirstOrThrow({ where: { projectId, externalKey: 'sc1/I-1' } });
    const issue = q.issue as { sides: { hash?: string }[] };
    issue.sides[0].hash = 'ffffffffffff';
    await prisma.question.update({ where: { id: q.id }, data: { issue } });
    expect((await check()).errors).toEqual([
      { check: 'issue-quote', key: 'I-1', message: 'side "Spec": no text of item:B1 at fffffff is stored — write I-1 again with a fresh issue, or without issue' },
    ]);
    const r = await write({ items: [b1()] });
    expect(r.success).toBe(false);
    expect(r.success ? '' : r.error).toMatch(/^check failed: issue-quote I-1: /);

    // The remedy the message names: the question written again without its issue.
    await written({ questions: [{ key: 'I-1', body: 'Thiếu giới hạn', sources: ['item:B1'] }] });
    expect((await prisma.question.findFirstOrThrow({ where: { id: q.id } })).issue).toBeNull();
    expect((await check()).errors).toEqual([]);
    expect((await check()).counts.issues).toBe(0);
  });
});

describe('runProjectReadingChecks', () => {
  it('the project parts: coverage once owned, and the text checks on owned shared specs', async () => {
    await run(atCommit(await base(), C1));
    const bundle = makeProjectBundle({ sharedSpecs: [{ key: '_common/loan', name: 'Loan', logic: 'Loan logic' }, { key: '_common/fine', name: 'Fine', logic: 'Fine logic' }] });
    await importProjectBundle(actorFor(user), projectId, { ...bundle, sync: { ...bundle.sync, commit: C1 } }, { force: false });
    const project = () => prisma.$transaction((tx) => runProjectReadingChecks(tx, projectId));
    expect(await project()).toMatchObject({ errors: [], warnings: [], counts: { cards: 0, acs: 0, notRewritten: 0, acksWaitingReview: 0 } });

    const loan = await prisma.sharedSpec.findFirstOrThrow({ where: { projectId, externalKey: '_common/loan' } });
    const piece = await prisma.sourcePiece.findFirstOrThrow({ where: { projectId, scope: '', key: '_common/loan#top' } });
    await prisma.sourceLink.updateMany({ where: { sharedSpecId: loan.id, pieceId: piece.id }, data: { mode: 'rewritten' } });
    await prisma.sharedSpec.update({ where: { id: loan.id }, data: { logic: { vi: 'Quay lại màn trước. 貸出 là nút chính.' } } });
    const r = await project();
    expect(r.errors).toEqual([]);
    expect(of(r, 'bare-screen-ref')).toEqual(['_common/loan']);
    expect(of(r, 'japanese-meaning')).toEqual(['_common/loan']);
    expect(of(r, 'coverage')).toEqual(expect.arrayContaining(['_common/fine#top']));
    expect(r.counts.notRewritten).toBe(of(r, 'coverage').length - r.counts.notShown);
  });
});
