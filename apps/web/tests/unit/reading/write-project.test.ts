// write_reading_project's core (design 2026-12-22-spec-rewrite §5.5.5, §5.6, plan part 2–3 Task 10):
// shared specs, the overview, actors and flows in one transaction, each linked to the project
// pieces it was written from.
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { importProjectBundle } = await import('@/lib/spec-import/apply-project');
const { linkSpecToSharedCore } = await import('@/lib/spec-write/shared-spec-core');
const { readingStatus } = await import('@/lib/reading/status');
const { writeReadingProjectCore } = await import('@/lib/reading/write-project');
const { ackSourceChange } = await import('@/lib/reading/ack');
const { lockProjectSource } = await import('@/lib/source/project-lock');
const { makeProjectBundle } = await import('../spec-import/helpers');
const { actorFor, createTestProject, createTestScreen, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { atCommit, base, C1, FOLDER, run: runScreenAs } = await import('./screen-fixture');

type Input = import('@/lib/reading/write-schema').ReadingProjectInput;

let uploads: string;
beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-reading-project-'));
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

const LOAN = '_common/loan-rules';
const LIBRARIAN = 'Thủ thư (司書)';
const COUNTER = 'Nhân viên quầy (受付)';
const role = (name: string) => `docs/project-overview#role:${name.toLowerCase()}`;
const FLOW_PIECES = ['docs/screen-flow#top', 'docs/screen-flow#luong-muon'];
const LOAN_RULES = [`${LOAN}#BR-1`, `${LOAN}#BR-2`, `${LOAN}#BR-3`];
const OLD_LOGIC = '- **BR-1.** Bỏ dấu cách.\n- **BR-2.** Hạn mượn 14 ngày.\n- **BR-3.** Tối đa 5 cuốn.';

/** The fixture's project files (`_common/loan-rules.md`, `docs/project-overview.md`, `docs/screen-flow.md`), as the CLI sends them. */
function projectBundle() {
  const b = makeProjectBundle(
    {
      sharedSpecs: [{ key: LOAN, name: 'Quy tắc mượn sách chung', logic: OLD_LOGIC }],
      overview: {
        body: 'Hệ thống giúp thư viện công cộng quản lý sách và lượt mượn.',
        actors: [
          { name: LIBRARIAN, description: 'Quản lý kho sách, thêm sách' },
          { name: COUNTER, description: 'Tìm sách, ghi cho mượn và trả' },
        ],
      },
    },
    {
      extraPieces: [
        { key: `${LOAN}#BR-1`, path: `${LOAN}.md`, text: '- **BR-1. Bỏ dấu cách.** Bỏ dấu cách đầu / cuối.' },
        { key: `${LOAN}#BR-2`, path: `${LOAN}.md`, text: '- **BR-2. Hạn mượn.** Hạn mượn mặc định 14 ngày.' },
        { key: `${LOAN}#BR-3`, path: `${LOAN}.md`, text: '- **BR-3. Giới hạn.** Tối đa 5 cuốn một bạn đọc.' },
        { key: 'docs/screen-flow#top', path: 'docs/screen-flow.md', text: '# Luồng màn hình' },
        { key: 'docs/screen-flow#luong-muon', path: 'docs/screen-flow.md', text: 'sc1 → sc2.' },
      ],
    },
  );
  // The shared spec names every piece of its file, as attach-pieces does.
  b.sharedSpecs[0].pieces = [`${LOAN}#top`, ...LOAN_RULES];
  return { ...b, sync: { ...b.sync, commit: C1, folderPath: FOLDER } };
}

/** Imports the project files and finishes the run, as `canonspec import` does. */
async function runProject(bundle = projectBundle()) {
  const r = await importProjectBundle(actorFor(user), projectId, bundle, {});
  await prisma.sourceSync.updateMany({ where: { projectId, finishedAt: null }, data: { finishedAt: new Date() } });
  return r;
}
/** Screen sc1, its item A1 holding the shared rules' text (a person may link it to the shared spec without editing it). */
async function screenBundle() {
  const b = await base();
  b.items[0].spec.logic = OLD_LOGIC;
  return atCommit(b, C1);
}
const runScreen = async () => runScreenAs(user, projectId, await screenBundle());

const write = (input: Omit<Input, 'projectId'>) => writeReadingProjectCore(actorFor(user), { projectId, ...input });
async function written(input: Omit<Input, 'projectId'>) {
  const r = await write(input);
  if (!r.success) throw new Error(r.error);
  return r.data;
}
const refused = async (input: Omit<Input, 'projectId'>) => {
  const r = await write(input);
  expect(r.success).toBe(false);
  return r.success ? '' : r.error;
};
const status = () => prisma.$transaction((tx) => readingStatus(tx, { projectId, scope: '' }));
/** The element's links as `[piece key, mode, at the current hash]`, sorted. */
async function linksOf(where: { sharedSpecId?: string; overviewId?: string; actorId?: string; flowId?: string }) {
  const rows = await prisma.sourceLink.findMany({ where, include: { piece: true } });
  return rows.map((l) => [l.piece?.key ?? `added: ${l.note}`, l.mode, l.piece ? l.hashAtWrite === l.piece.hash : null] as const).sort((a, b) => a[0].localeCompare(b[0]));
}
const shared = () => prisma.sharedSpec.findFirstOrThrow({ where: { projectId, externalKey: LOAN } });
const actorRow = (key: string) => prisma.actor.findFirst({ where: { overview: { projectId }, externalKey: key } });
const flowRow = (key: string) =>
  prisma.flow.findFirst({ where: { projectId, externalKey: key }, include: { steps: { orderBy: { order: 'asc' }, include: { screen: true, actors: true } } } });
const node = (key: string) => prisma.node.findFirstOrThrow({ where: { screen: { projectId, screenId: 'sc1' }, externalKey: key }, include: { spec: true } });

const NEW_LOGIC = '- Bỏ dấu cách đầu / cuối trước khi so khớp.\n- Hạn mượn mặc định là 14 ngày.\n- Mỗi bạn đọc mượn tối đa 5 cuốn, và không được có sách quá hạn.';
const LOAN_ENTRY = { key: LOAN, name: 'Quy tắc mượn sách', logic: NEW_LOGIC, sources: LOAN_RULES };
const FLOW = {
  key: 'muon-sach',
  name: 'Mượn sách',
  purpose: 'Nhân viên quầy tìm sách rồi ghi cho mượn.',
  steps: [
    { screen: 'sc1', note: 'Tìm sách theo từ khoá.' },
    { screen: 'sc2', note: 'Ghi cho mượn.' },
  ],
  sources: FLOW_PIECES,
};

describe('writeReadingProjectCore', () => {
  it('writing _common/loan-rules from its #BR-* pieces updates the row and fans the text out to the items linked to it; the #top piece stays verbatim', async () => {
    await runScreen();
    await runProject();
    const before = await shared();
    const linked = await linkSpecToSharedCore(actorFor(user), (await node('A1')).id, before.id);
    expect(linked.success).toBe(true);

    const out = await written({ shared: [LOAN_ENTRY], reason: 'rewrite loan rules' });
    expect(out.written).toEqual([{ kind: 'shared', key: LOAN, action: 'updated' }]);
    expect(out.deleted).toEqual([]);
    expect(out.reimport).toBeNull();
    const after = await shared();
    expect(after.id).toBe(before.id);
    expect(after.code).toBe(before.code);
    expect(after.name).toBe('Quy tắc mượn sách');
    expect(after.logic).toEqual({ vi: NEW_LOGIC });
    expect(await linksOf({ sharedSpecId: after.id })).toEqual([
      [`${LOAN}#BR-1`, 'rewritten', true],
      [`${LOAN}#BR-2`, 'rewritten', true],
      [`${LOAN}#BR-3`, 'rewritten', true],
      [`${LOAN}#top`, 'verbatim', true],
    ]);
    // The linked item got the new text, and its screen a version.
    const a1 = await node('A1');
    expect(a1.spec?.sharedSpecId).toBe(after.id);
    expect(a1.spec?.logic).toEqual({ vi: NEW_LOGIC });
    expect(out.check.errors).toEqual([]);
    expect(out.check.counts.stale).toBe(0);
  });

  it('the next imports of the same commit write nothing to the shared spec, overview and actor; an item linked by hand to the shared spec is kept as edited, not overwritten', async () => {
    await runScreen();
    await runProject();
    // A1, linked by hand, already held the shared text: linking it is no edit.
    const sharedId = (await shared()).id;
    expect((await linkSpecToSharedCore(actorFor(user), (await node('A1')).id, sharedId)).success).toBe(true);
    expect((await runScreen()).newlyRewritten).toEqual([]);

    await written({
      shared: [LOAN_ENTRY],
      overview: { body: 'Thư viện quản lý sách và lượt mượn.', sources: ['docs/project-overview#top'] },
      actors: [{ key: LIBRARIAN, name: 'Thủ thư', description: 'Quản lý kho sách.', sources: [role(LIBRARIAN)] }],
    });
    const snapshot = async () => ({
      shared: await shared(),
      overview: await prisma.projectOverview.findUniqueOrThrow({ where: { projectId } }),
      librarian: await actorRow(LIBRARIAN),
    });
    const was = await snapshot();

    const project = await runProject();
    expect(project.sharedSpecs).toMatchObject({ created: 0, updated: 0, unchanged: 1 });
    expect(project.actors).toMatchObject({ created: 0, updated: 0, unchanged: 2 });
    expect(project.overview).toBe('rewritten');
    expect(project.newlyRewritten).toEqual([]);
    expect(project.stale).toEqual([]);
    expect(project.sharedLinkedItems).toBe(0);
    expect(await snapshot()).toEqual(was);

    // The screen import: A1 is the item a person linked to the shared spec; its text now is the
    // shared spec's, so it is kept as edited (never overwritten, which would unlink it).
    const screen = await runScreen();
    expect(screen.newlyRewritten).toEqual([{ kind: 'item', key: 'A1' }]);
    const a1 = await node('A1');
    expect(a1.spec?.sharedSpecId).toBe(sharedId);
    expect(a1.spec?.logic).toEqual({ vi: NEW_LOGIC });
    // Once more: nothing new.
    expect((await runScreen()).newlyRewritten).toEqual([]);
  });

  it('a flow muon-sach with two screen steps, written from the docs/screen-flow pieces: those pieces leave notShown', async () => {
    await runScreen();
    await createTestScreen(projectId, { screenId: 'sc2', name: 'Đăng ký mượn' });
    await runProject();
    expect((await status()).notShown).toEqual(expect.arrayContaining(FLOW_PIECES));

    const out = await written({ flows: [FLOW] });
    expect(out.written).toEqual([{ kind: 'flow', key: 'muon-sach', action: 'created' }]);
    for (const k of FLOW_PIECES) expect(out.notShown).not.toContain(k);
    expect(out.check.counts.notShown).toBe(out.notShown.length);
    const flow = (await flowRow('muon-sach'))!;
    expect(flow.code).toBe('FL-01');
    expect(flow.name).toEqual({ vi: 'Mượn sách' });
    expect(flow.purpose).toEqual({ vi: FLOW.purpose });
    expect(flow.steps.map((s) => [s.screen?.screenId, s.note])).toEqual([
      ['sc1', { vi: 'Tìm sách theo từ khoá.' }],
      ['sc2', { vi: 'Ghi cho mượn.' }],
    ]);
    expect(await linksOf({ flowId: flow.id })).toEqual([...FLOW_PIECES].sort().map((k) => [k, 'rewritten', true]));

    // Written again: the flow and its first step keep their rows (and the step its users); an
    // off-screen step replaces the second; a step no longer listed goes.
    const librarian = (await actorRow(LIBRARIAN))!;
    await prisma.flowStepActor.create({ data: { stepId: flow.steps[0].id, actorId: librarian.id } });
    const again = await written({ flows: [{ ...FLOW, steps: [{ screen: 'sc1', note: 'Tìm sách.' }, { external: 'Bạn đọc nhận sách', note: '' }] }] });
    expect(again.written).toEqual([{ kind: 'flow', key: 'muon-sach', action: 'updated' }]);
    const now = (await flowRow('muon-sach'))!;
    expect(now.id).toBe(flow.id);
    expect(now.steps.map((s) => s.id)).toEqual(flow.steps.map((s) => s.id));
    expect(now.steps[0].actors.map((a) => a.actorId)).toEqual([librarian.id]);
    expect(now.steps.map((s) => [s.screen?.screenId ?? null, s.title, s.note])).toEqual([
      ['sc1', null, { vi: 'Tìm sách.' }],
      [null, { vi: 'Bạn đọc nhận sách' }, { vi: '' }],
    ]);
  });

  it('an actor written with its #role: piece takes over the imported row', async () => {
    await runProject();
    const before = (await actorRow(LIBRARIAN))!;
    expect(await linksOf({ actorId: before.id })).toEqual([[role(LIBRARIAN), 'verbatim', true]]);

    const out = await written({ actors: [{ key: LIBRARIAN, name: 'Thủ thư', description: 'Quản lý kho sách, thêm sách, duyệt ngoại lệ.', sources: [role(LIBRARIAN)] }] });
    expect(out.written).toEqual([{ kind: 'actor', key: LIBRARIAN, action: 'updated' }]);
    const after = (await actorRow(LIBRARIAN))!;
    expect(after.id).toBe(before.id);
    expect(after.order).toBe(before.order);
    expect(after.name).toEqual({ vi: 'Thủ thư' });
    expect(after.description).toEqual({ vi: 'Quản lý kho sách, thêm sách, duyệt ngoại lệ.' });
    expect(await linksOf({ actorId: after.id })).toEqual([[role(LIBRARIAN), 'rewritten', true]]);
    // A new key creates one, last.
    const added = await written({ actors: [{ key: 'reader', name: 'Bạn đọc', added: 'the flow needs the reader who takes the book' }] });
    expect(added.written).toEqual([{ kind: 'actor', key: 'reader', action: 'created' }]);
    const reader = (await actorRow('reader'))!;
    expect(reader.order).toBe(2);
    expect(await linksOf({ actorId: reader.id })).toEqual([['added: the flow needs the reader who takes the book', 'added', null]]);
  });

  it('replace: true deletes an owned actor the call does not name; the next import brings it back verbatim', async () => {
    await runProject();
    await written({
      actors: [
        { key: LIBRARIAN, name: 'Thủ thư', sources: [role(LIBRARIAN)] },
        { key: COUNTER, name: 'Nhân viên quầy', sources: [role(COUNTER)] },
      ],
    });
    const counter = (await actorRow(COUNTER))!;

    const out = await written({ replace: true, actors: [{ key: LIBRARIAN, name: 'Thủ thư', sources: [role(LIBRARIAN)] }] });
    expect(out.deleted).toEqual([{ kind: 'actor', key: COUNTER, why: 'replace' }]);
    expect(out.reimport).toBe(`canonspec import ${FOLDER} --ref ${C1.slice(0, 7)}`);
    expect(await actorRow(COUNTER)).toBeNull();
    // The overview still shows the role row verbatim.
    expect(out.notShown).not.toContain(role(COUNTER));

    const again = await runProject();
    expect(again.actors).toMatchObject({ created: 1 });
    const back = (await actorRow(COUNTER))!;
    expect(back.id).not.toBe(counter.id);
    expect(back.name).toEqual({ vi: COUNTER });
    expect(await linksOf({ actorId: back.id })).toEqual([[role(COUNTER), 'verbatim', true]]);
    expect(again.newlyRewritten).toEqual([]);
  });

  it('replace: true without the overview gives it back to the file, and drops no longer listed are removed', async () => {
    await runProject();
    await written({ overview: { body: 'Thư viện quản lý sách.', sources: ['docs/project-overview#top'] }, dropped: [{ piece: 'docs/screen-flow#top', reason: 'chỉ là tiêu đề' }] });
    expect((await status()).dropped).toEqual([{ key: 'docs/screen-flow#top', reason: 'chỉ là tiêu đề', stale: false }]);

    const out = await written({ replace: true });
    expect(out.deleted).toEqual([
      { kind: 'overview', key: 'overview', why: 'replace' },
      { kind: 'dropped', key: 'docs/screen-flow#top', why: 'replace' },
    ]);
    expect(out.reimport).toBeNull();
    expect(out.notShown).toContain('docs/screen-flow#top');
    const ov = await prisma.projectOverview.findUniqueOrThrow({ where: { projectId } });
    expect((await linksOf({ overviewId: ov.id })).every(([, mode]) => mode === 'verbatim')).toBe(true);

    const again = await runProject();
    expect(again.overview).toBe('updated');
    expect(again.newlyRewritten).toEqual([]);
    expect((await prisma.projectOverview.findUniqueOrThrow({ where: { projectId } })).body).toEqual({ vi: 'Hệ thống giúp thư viện công cộng quản lý sách và lượt mượn.' });
  });

  it('refusals: an unknown screen in a step (nothing written), a screen piece, a dropped piece also a source, no finished sync, an approved overview, a linked shared spec under replace', async () => {
    await runScreen();
    await runProject();
    const flowsBefore = await prisma.flow.count();
    const linksBefore = await prisma.sourceLink.count();
    expect(await refused({ shared: [LOAN_ENTRY], flows: [{ ...FLOW, steps: [{ screen: 'sc1', note: 'a' }, { screen: 'sc9', note: 'b' }] }] })).toBe(
      'flows[0].steps[1].screen: unknown screen "sc9" in this project: use a screenCode from list_screens',
    );
    expect(await prisma.flow.count()).toBe(flowsBefore);
    expect(await prisma.sourceLink.count()).toBe(linksBefore);
    expect((await shared()).logic).toEqual({ vi: OLD_LOGIC });

    expect(await refused({ flows: [{ ...FLOW, sources: ['item:B1'] }] })).toBe('flows[0]: unknown source piece "item:B1"');
    expect(await refused({ flows: [{ ...FLOW, steps: [{ screen: 'sc1', external: 'x', note: '' }] }] })).toBe('flows[0].steps[0]: give either screen or external, not both');
    expect(await refused({ flows: [{ ...FLOW, key: 'Muon' }] })).toMatch(/^flows\[0\]\.key: a flow key is/);
    expect(await refused({ shared: [LOAN_ENTRY], dropped: [{ piece: `${LOAN}#BR-1`, reason: 'trùng' }] })).toBe(
      `dropped[0]: "${LOAN}#BR-1" is also a source of shared[0]: a piece is either written or dropped`,
    );
    expect(await refused({})).toBe('nothing to write: give shared, overview, actors, flows or dropped (or replace: true)');

    await prisma.projectOverview.update({ where: { projectId }, data: { status: 'approved' } });
    expect(await refused({ actors: [{ key: LIBRARIAN, name: 'Thủ thư', sources: [role(LIBRARIAN)] }] })).toMatch(/^the project overview \(and its actors\): This is approved/);
    await prisma.projectOverview.update({ where: { projectId }, data: { status: 'draft' } });

    // A shared spec with a linked item is never deleted.
    await written({ shared: [LOAN_ENTRY] });
    expect((await linkSpecToSharedCore(actorFor(user), (await node('A1')).id, (await shared()).id)).success).toBe(true);
    expect(await refused({ replace: true })).toBe(`replace: true would delete shared specs with linked items: ${LOAN} (1 item(s)). Name them in shared, or unlink the items first`);

    await prisma.sourceSync.updateMany({ where: { projectId }, data: { finishedAt: null } });
    expect(await refused({ shared: [LOAN_ENTRY] })).toBe('Import the spec folder first (canonspec import <folder>): there is no source to link to.');
  });

  it('a new shared spec key creates one with the next code; replace: true deletes it when unnamed and the import does not bring it back', async () => {
    await runProject();
    const out = await written({ shared: [{ key: '_common/holidays', name: 'Ngày nghỉ', logic: 'Thư viện nghỉ ngày lễ.', added: 'the flow needs the closing days' }] });
    expect(out.written).toEqual([{ kind: 'shared', key: '_common/holidays', action: 'created' }]);
    const row = await prisma.sharedSpec.findFirstOrThrow({ where: { projectId, externalKey: '_common/holidays' } });
    expect(row.code).toBe('CS-02');
    expect(row.logic).toEqual({ vi: 'Thư viện nghỉ ngày lễ.' });

    const replaced = await written({ replace: true, shared: [LOAN_ENTRY] });
    expect(replaced.deleted).toEqual([{ kind: 'shared', key: '_common/holidays', why: 'replace' }]);
    // It was not in the files: no import brings it back.
    expect(replaced.reimport).toBeNull();
    expect(await prisma.sharedSpec.count({ where: { projectId, externalKey: '_common/holidays' } })).toBe(0);
  });
});

describe('dropped, then a source', () => {
  it('a project piece dropped by one call and named as a source by a later one is dropped no longer', async () => {
    await runProject();
    await written({ dropped: [{ piece: 'docs/screen-flow#top', reason: 'chỉ là tiêu đề' }] });
    expect((await status()).dropped).toEqual([{ key: 'docs/screen-flow#top', reason: 'chỉ là tiêu đề', stale: false }]);
    await runScreen();
    await createTestScreen(projectId, { screenId: 'sc2' });
    await written({ flows: [FLOW] });
    expect((await status()).dropped).toEqual([]);
    const piece = await prisma.sourcePiece.findFirstOrThrow({ where: { projectId, scope: '', key: 'docs/screen-flow#top' } });
    expect((await prisma.sourceLink.findMany({ where: { pieceId: piece.id } })).map((l) => l.mode)).toEqual(['rewritten']);
  });
});

describe('refreshedStale', () => {
  it('a stale shared spec written again from the same pieces is listed', async () => {
    await runProject();
    expect((await written({ shared: [LOAN_ENTRY] })).refreshedStale).toEqual([]);
    const v2 = projectBundle();
    v2.pieces = v2.pieces.map((p) => (p.key === `${LOAN}#BR-3` ? { ...p, text: '- **BR-3. Giới hạn.** Tối đa 3 cuốn một bạn đọc.' } : p));
    await runProject(v2);
    const out = await written({ shared: [LOAN_ENTRY] });
    expect(out.refreshedStale).toEqual([{ kind: 'shared', key: LOAN, pieces: [`${LOAN}#BR-3`] }]);
    expect((await status()).stale).toEqual([]);
  });
});

describe('the project source lock', () => {
  /** Holds the lock in a transaction of its own; `call` must wait for it, and finishes once it is let go. */
  async function waitsForLock<T>(call: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const holding = prisma.$transaction(
      async (tx) => {
        await lockProjectSource(tx, projectId);
        locked();
        await held;
      },
      { timeout: 10_000 },
    );
    await isLocked;
    let done = false;
    const running = call().then((r) => {
      done = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(done).toBe(false);
    release();
    await holding;
    return running;
  }

  it('the project import, write_reading_project and a project ack each wait for it; an import after the write leaves the rewritten shared spec alone', async () => {
    await waitsForLock(() => runProject());
    const out = await waitsForLock(() => written({ shared: [LOAN_ENTRY] }));
    expect(out.written).toEqual([{ kind: 'shared', key: LOAN, action: 'updated' }]);

    // The file changes BR-2: the import that waited keeps the row as the write left it, now stale.
    const v2 = projectBundle();
    v2.pieces = v2.pieces.map((p) => (p.key === `${LOAN}#BR-2` ? { ...p, text: '- **BR-2. Hạn mượn.** Hạn mượn mặc định 21 ngày.' } : p));
    const imported = await waitsForLock(() => runProject(v2));
    expect(imported.stale).toEqual([{ kind: 'shared', key: LOAN, pieces: [{ key: `${LOAN}#BR-2`, removed: false }] }]);
    expect((await shared()).logic).toEqual({ vi: NEW_LOGIC });

    const acked = await waitsForLock(() =>
      prisma.$transaction((tx) => ackSourceChange(tx, actorFor(user), { projectId, elements: [{ kind: 'shared', key: LOAN }], note: 'chỉ thử khoá, không đổi nghĩa', via: 'agent' })),
    );
    expect(acked.acknowledged).toEqual([{ kind: 'shared', key: LOAN, piece: `${LOAN}#BR-2` }]);
  });
});
