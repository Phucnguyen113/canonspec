// Acknowledging a source change, reviewing the acks and reverting an element to verbatim (design
// 2026-12-22-spec-rewrite §5.4, §5.6, §11; plan part 2–3 Task 9).
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { readingStatus } = await import('@/lib/reading/status');
const { runReadingChecks, runProjectReadingChecks } = await import('@/lib/reading/checks');
const { writeReadingScreenCore } = await import('@/lib/reading/write-screen');
const { ackSourceChange, listSourceAcks, markSourceAcksReviewed, ACK_NOTE_ERROR } = await import('@/lib/reading/ack');
const { revertToVerbatim } = await import('@/lib/reading/revert');
const { lockScreen } = await import('@/lib/screen-editable');
const { importProjectBundle } = await import('@/lib/spec-import/apply-project');
const { makeProjectBundle } = await import('../spec-import/helpers');
const { actorFor, createTestProject, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { atCommit, base, C1, C2, FOLDER, run: runAs } = await import('./screen-fixture');

type Input = import('@/lib/reading/write-schema').ReadingScreenInput;
type Bundle = import('../spec-import/helpers').Bundle;
type AckInput = Parameters<typeof ackSourceChange>[2];
type RevertInput = Parameters<typeof revertToVerbatim>[2];

let uploads: string;
beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-reading-ack-'));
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
async function written(input: Omit<Input, 'projectId' | 'screen'>) {
  const r = await writeReadingScreenCore(actorFor(user), { projectId, screen: 'sc1', ...input });
  if (!r.success) throw new Error(r.error);
  return r.data;
}
const ack = (input: Omit<AckInput, 'projectId'>) => prisma.$transaction((tx) => ackSourceChange(tx, actorFor(user), { projectId, ...input }));
const revert = (elements: RevertInput['elements']) => prisma.$transaction((tx) => revertToVerbatim(tx, actorFor(user), { projectId, screen: 'sc1', elements }));
const status = () => prisma.$transaction((tx) => readingStatus(tx, { projectId, scope: 'sc1' }));
const screenDbId = async () => (await prisma.screen.findFirstOrThrow({ where: { projectId, screenId: 'sc1' } })).id;
const check = async () => {
  const id = await screenDbId();
  return prisma.$transaction((tx) => runReadingChecks(tx, { projectId, screenDbId: id }));
};
const node = (key: string) => prisma.node.findFirst({ where: { screen: { projectId, screenId: 'sc1' }, externalKey: key } });
const pieceOf = (key: string) => prisma.sourcePiece.findFirstOrThrow({ where: { projectId, scope: 'sc1', key } });
/** The element's links as `[piece key, mode, at the current hash]`, sorted. */
async function linksOf(where: { nodeId?: string; questionId?: string }) {
  const rows = await prisma.sourceLink.findMany({ where, include: { piece: true } });
  return rows.map((l) => [l.piece?.key ?? `added: ${l.note}`, l.mode, l.piece ? l.hashAtWrite === l.piece.hash : null] as const).sort((a, b) => a[0].localeCompare(b[0]));
}

const NOTE = 'chỉ sửa lỗi chính tả, nghĩa không đổi';
const B1 = { key: 'B1', name: { vi: 'Ô từ khoá' }, type: 'Textbox' as const, logic: 'Nhập từ khoá.', sources: ['item:B1', 'data:B1'] };

describe('ackSourceChange', () => {
  it('agent ack waits for review', async () => {
    await run(atCommit(await base(), C1));
    await written({ items: [B1] });
    const old = (await pieceOf('item:B1')).hash;
    await run(atCommit(await base(), C2, { texts: { 'item:B1': 'Từ khoá (sửa chính tả)' } }));
    expect((await status()).stale.map((s) => [s.kind, s.key])).toEqual([['item', 'B1']]);

    await expect(ack({ screen: 'sc1', elements: [{ kind: 'item', key: 'B1' }], note: ' ngắn ', via: 'agent' })).rejects.toThrow(ACK_NOTE_ERROR);
    expect(ACK_NOTE_ERROR).toBe('Say in the note why the source change does not affect the text (at least 10 characters).');

    const out = await ack({ screen: 'sc1', elements: [{ kind: 'item', key: 'B1' }], note: NOTE, via: 'agent' });
    expect(out.acknowledged).toEqual([{ kind: 'item', key: 'B1', piece: 'item:B1' }]);
    expect((await status()).stale).toEqual([]);
    const b1 = (await node('B1'))!;
    expect(await linksOf({ nodeId: b1.id })).toEqual([
      ['data:B1', 'rewritten', true],
      ['display:B1', 'verbatim', true],
      ['item:B1', 'rewritten', true],
    ]);
    const sync = await prisma.sourceSync.findFirstOrThrow({ where: { projectId, commit: C2 } });
    const rows = await prisma.sourceAck.findMany({ where: { projectId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: out.ackIds[0],
      elementKind: 'item',
      elementId: b1.id,
      elementKey: 'sc1/B1',
      pieceKey: 'item:B1',
      fromHash: old,
      toHash: (await pieceOf('item:B1')).hash,
      syncId: sync.id,
      note: NOTE,
      actorId: user.id,
      via: 'agent',
      reviewedAt: null,
      reviewedById: null,
    });
    expect((await prisma.sourceLink.findFirstOrThrow({ where: { nodeId: b1.id, piece: { key: 'item:B1' } } })).syncId).toBe(sync.id);
    expect((await check()).counts.acksWaitingReview).toBe(1);
  });

  it("a removed piece's link on an element with another link: only that link goes", async () => {
    await run(atCommit(await base(), C1));
    await written({ items: [B1] });
    await run(atCommit(await base(), C2, { without: ['data:B1'] }));
    expect((await status()).stale).toMatchObject([{ kind: 'item', key: 'B1', pieces: [{ key: 'data:B1', removed: true }] }]);
    const out = await ack({ screen: 'sc1', elements: [{ kind: 'item', key: 'B1' }], note: NOTE, via: 'agent' });
    expect(out.acknowledged).toEqual([{ kind: 'item', key: 'B1', piece: 'data:B1' }]);
    const b1 = (await node('B1'))!;
    expect(await linksOf({ nodeId: b1.id })).toEqual([
      ['display:B1', 'verbatim', true],
      ['item:B1', 'rewritten', true],
    ]);
    expect(await prisma.sourceAck.findFirstOrThrow({ where: { projectId } })).toMatchObject({ pieceKey: 'data:B1', toHash: '' });
    expect((await status()).stale).toEqual([]);
  });

  it("a removed piece's link that was the element's only one: an added link with the note keeps it the reading layer's", async () => {
    await run(atCommit(await base(), C1, { extra: ['data:B1', 'display:B1', 'text:note'] }));
    await written({ parts: [{ key: 'COMMON', name: 'Quy tắc chung', logic: 'Áp dụng chung.', sources: ['text:note'] }] });
    await run(atCommit(await base(), C2));
    const out = await ack({ screen: 'sc1', elements: [{ kind: 'part', key: 'COMMON' }], note: NOTE, via: 'agent' });
    expect(out.acknowledged).toEqual([{ kind: 'part', key: 'COMMON', piece: 'text:note' }]);
    const common = (await node('COMMON'))!;
    expect(await linksOf({ nodeId: common.id })).toEqual([[`added: ${NOTE}`, 'added', null]]);
    expect((await status()).stale).toEqual([]);
  });

  it('an element with nothing stale, an unknown element, and nothing to acknowledge are refused', async () => {
    await run(atCommit(await base(), C1));
    await written({ items: [B1] });
    await expect(ack({ screen: 'sc1', elements: [{ kind: 'item', key: 'B1' }], note: NOTE, via: 'agent' })).rejects.toThrow('item B1 is not stale');
    await expect(ack({ screen: 'sc1', elements: [{ kind: 'rule', key: 'B1' }], note: NOTE, via: 'agent' })).rejects.toThrow('no rule "B1" on screen sc1');
    await expect(ack({ elements: [{ kind: 'item', key: 'B1' }], note: NOTE, via: 'agent' })).rejects.toThrow('item B1: give the screen');
    await expect(ack({ screen: 'sc1', note: NOTE, via: 'agent' })).rejects.toThrow('nothing to acknowledge');
    expect(await prisma.sourceAck.count()).toBe(0);
  });

  it('a stale dropped piece: its link moves to the current text; a piece that is not dropped is refused', async () => {
    await run(atCommit(await base(), C1, { extra: ['data:B1', 'display:B1', 'text:note'] }));
    await written({ dropped: [{ piece: 'text:note', reason: 'ghi chú nội bộ' }] });
    await run(atCommit(await base(), C2, { extra: ['data:B1', 'display:B1', 'text:note'], texts: { 'text:note': 'ghi chú đã sửa' } }));
    expect((await status()).dropped).toEqual([{ key: 'text:note', reason: 'ghi chú nội bộ', stale: true }]);
    await expect(ack({ screen: 'sc1', dropped: ['data:B1'], note: NOTE, via: 'ui' })).rejects.toThrow('piece data:B1 is not dropped');
    const out = await ack({ screen: 'sc1', dropped: ['text:note'], note: NOTE, via: 'ui' });
    expect(out.acknowledged).toEqual([{ kind: 'dropped', key: 'text:note', piece: 'text:note' }]);
    expect((await status()).dropped).toEqual([{ key: 'text:note', reason: 'ghi chú nội bộ', stale: false }]);
    expect(await prisma.sourceAck.findFirstOrThrow({ where: { projectId } })).toMatchObject({ elementKind: 'dropped', elementKey: 'sc1/text:note', via: 'ui' });
    await expect(ack({ screen: 'sc1', dropped: ['text:note'], note: NOTE, via: 'ui' })).rejects.toThrow('dropped text:note is not stale');
  });

  it('waits for the screen lock an import holds, and acknowledges on an approved screen', async () => {
    await run(atCommit(await base(), C1));
    await written({ items: [B1] });
    await run(atCommit(await base(), C2, { texts: { 'item:B1': 'Từ khoá (sửa chính tả)' } }));
    const id = await screenDbId();
    await prisma.screen.update({ where: { id }, data: { status: 'approved' } });

    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const importing = prisma.$transaction(
      async (tx) => {
        await lockScreen(tx, id);
        locked();
        await held;
      },
      { timeout: 10_000 },
    );
    await isLocked;
    let done = false;
    const acking = ack({ screen: 'sc1', elements: [{ kind: 'item', key: 'B1' }], note: NOTE, via: 'agent' }).then((r) => {
      done = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(done).toBe(false);
    release();
    await importing;
    expect((await acking).acknowledged).toEqual([{ kind: 'item', key: 'B1', piece: 'item:B1' }]);
    expect((await status()).stale).toEqual([]);
  });

  it('an item stale through a project piece: one ack, counted for the screen and the project', async () => {
    const shared = (logic: string) => makeProjectBundle({ sharedSpecs: [{ key: '_common/loan', name: 'Loan', logic }] });
    const finish = () => prisma.sourceSync.updateMany({ where: { projectId, finishedAt: null }, data: { finishedAt: new Date() } });
    await importProjectBundle(actorFor(user), projectId, shared('Loan rule'), { force: false });
    await finish();
    await run(atCommit(await base(), C1));
    await written({ items: [{ ...B1, sources: ['item:B1', 'data:B1', '_common/loan#top'] }] });
    await importProjectBundle(actorFor(user), projectId, shared('Loan rule, typo fixed'), { force: false });
    await finish();
    expect((await status()).stale).toMatchObject([{ kind: 'item', key: 'B1', pieces: [{ scope: '', key: '_common/loan#top' }] }]);

    const out = await ack({ screen: 'sc1', elements: [{ kind: 'item', key: 'B1' }], note: NOTE, via: 'agent' });
    expect(out.acknowledged).toEqual([{ kind: 'item', key: 'B1', piece: '_common/loan#top' }]);
    expect((await status()).stale).toEqual([]);
    expect((await check()).counts.acksWaitingReview).toBe(1);
    expect((await prisma.$transaction((tx) => runProjectReadingChecks(tx, projectId))).counts.acksWaitingReview).toBe(1);
  });

  it('a question by its Qn key or its full key', async () => {
    await run(atCommit(await base(), C1));
    await written({ questions: [{ key: 'Q1', body: 'Chọn sách nào?', sources: ['Q1'] }] });
    await run(atCommit(await base(), C2, { texts: { Q1: 'Which one? (typo fixed)' } }));
    const out = await ack({ screen: 'sc1', elements: [{ kind: 'question', key: 'sc1/Q1' }], note: NOTE, via: 'agent' });
    expect(out.acknowledged).toEqual([{ kind: 'question', key: 'sc1/Q1', piece: 'Q1' }]);
    expect(await prisma.sourceAck.findFirstOrThrow({ where: { projectId } })).toMatchObject({ elementKind: 'question', elementKey: 'sc1/Q1' });
  });
});

describe('listSourceAcks and markSourceAcksReviewed', () => {
  it('waiting lists only the unreviewed; marking them reviewed sets who and when, and the next check counts 0', async () => {
    await run(atCommit(await base(), C1));
    await written({ items: [B1] });
    await run(atCommit(await base(), C2, { texts: { 'item:B1': 'v2', 'data:B1': 'v2' } }));
    const out = await ack({ screen: 'sc1', elements: [{ kind: 'item', key: 'B1' }], note: NOTE, via: 'agent' });
    expect(out.ackIds).toHaveLength(2);
    // An ack on another screen is not this screen's.
    await prisma.sourceAck.create({ data: { projectId, elementKind: 'item', elementId: 'x', elementKey: 'sc2/A1', pieceKey: 'item:A1', toHash: 'h', note: NOTE, via: 'agent' } });
    expect((await check()).counts.acksWaitingReview).toBe(2);
    expect((await prisma.$transaction((tx) => runProjectReadingChecks(tx, projectId))).counts.acksWaitingReview).toBe(3);

    const list = (args: { screen?: string; waiting?: boolean }) => prisma.$transaction((tx) => listSourceAcks(tx, { projectId, ...args }));
    expect((await list({ screen: 'sc1' })).acks.map((a) => a.pieceKey).sort()).toEqual(['data:B1', 'item:B1']);
    const [first] = (await list({ screen: 'sc1' })).acks;
    expect(first).toMatchObject({ elementKind: 'item', elementKey: 'sc1/B1', note: NOTE, via: 'agent', actorName: user.name, reviewedAt: null });

    const marked = await prisma.$transaction((tx) => markSourceAcksReviewed(tx, actorFor(user), { projectId, ackIds: [out.ackIds[0]] }));
    expect(marked.reviewed).toEqual([out.ackIds[0]]);
    expect(await prisma.sourceAck.findUniqueOrThrow({ where: { id: out.ackIds[0] } })).toMatchObject({ reviewedById: user.id, reviewedAt: expect.any(Date) });
    expect((await list({ screen: 'sc1', waiting: true })).acks.map((a) => a.id)).toEqual([out.ackIds[1]]);
    expect((await list({ waiting: true })).acks).toHaveLength(2);
    expect((await list({})).acks).toHaveLength(3);

    await prisma.$transaction((tx) => markSourceAcksReviewed(tx, actorFor(user), { projectId, ackIds: [out.ackIds[1]] }));
    expect((await check()).counts.acksWaitingReview).toBe(0);
    await expect(prisma.$transaction((tx) => markSourceAcksReviewed(tx, actorFor(user), { projectId, ackIds: ['nope'] }))).rejects.toThrow('unknown ack id "nope"');
  });
});

describe('revertToVerbatim', () => {
  it('B1: the row goes, its pieces are not shown until the next import; one rewrite version', async () => {
    await run(atCommit(await base(), C1));
    await written({ items: [B1] });
    const id = await screenDbId();
    const versions = await prisma.screenVersion.count({ where: { screenId: id } });
    const out = await revert([{ kind: 'item', key: 'B1' }]);
    expect(out.deleted).toEqual([{ kind: 'item', key: 'B1' }]);
    expect(await node('B1')).toBeNull();
    expect(out.notShown).toContain('item:B1');
    expect(out.notShown).toContain('data:B1');
    expect(out.reimport).toBe(`canonspec import ${FOLDER} --ref aaaaaaa`);
    const after = await prisma.screenVersion.findMany({ where: { screenId: id }, orderBy: { number: 'asc' } });
    expect(after).toHaveLength(versions + 1);
    expect(after.at(-1)).toMatchObject({ source: 'rewrite', reason: 'revert to verbatim' });
  });

  it('a verbatim item is refused; nothing is written', async () => {
    await run(atCommit(await base(), C1));
    await written({ items: [B1] });
    await expect(revert([{ kind: 'item', key: 'B1' }, { kind: 'item', key: 'A1' }])).rejects.toThrow('item A1 is already verbatim');
    expect(await node('B1')).not.toBeNull();
  });

  it('Q1 keeps the question, its links turned verbatim and its issue gone', async () => {
    await run(atCommit(await base(), C1));
    await written({ questions: [{ key: 'Q1', body: 'Chọn sách nào?', sources: ['Q1'] }] });
    const before = (await prisma.question.findFirstOrThrow({ where: { projectId, externalKey: 'sc1/Q1' } })).id;
    const out = await revert([{ kind: 'question', key: 'Q1' }]);
    expect(out.deleted).toEqual([{ kind: 'question', key: 'Q1' }]);
    const q1 = await prisma.question.findFirstOrThrow({ where: { projectId, externalKey: 'sc1/Q1' } });
    expect(q1.id).toBe(before);
    expect(await linksOf({ questionId: q1.id })).toEqual([
      ['Q1', 'verbatim', true],
      ['Q1#state', 'verbatim', true],
    ]);
  });

  it('an approved screen is refused', async () => {
    await run(atCommit(await base(), C1));
    await written({ items: [B1] });
    await prisma.screen.update({ where: { id: await screenDbId() }, data: { status: 'approved' } });
    await expect(revert([{ kind: 'item', key: 'B1' }])).rejects.toThrow(/approved/);
    expect(await node('B1')).not.toBeNull();
  });
});
