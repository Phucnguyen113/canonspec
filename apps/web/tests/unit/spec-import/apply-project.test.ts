// Applying the project bundle (design 5, 7.2, 7.6): shared specs, overview, actors.
import { beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { importProjectBundle } = await import('@/lib/spec-import/apply-project');
const { importScreenBundle } = await import('@/lib/spec-import/apply-screen');
const { actorFor, createTestProject, createTestScreen, createTestNode, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { makeBundle, makeProjectBundle } = await import('./helpers');

let user: Awaited<ReturnType<typeof createTestUser>>;
let projectId: string;
type PieceOpts = Parameters<typeof makeProjectBundle>[1];
const run = (raw: Parameters<typeof makeProjectBundle>[0], opts: { force?: boolean; dryRun?: boolean } & PieceOpts = {}) => {
  const { force = false, dryRun, ...pieceOpts } = opts;
  return importProjectBundle(actorFor(user), projectId, makeProjectBundle(raw, pieceOpts), { force, dryRun });
};
/** The piece links of one element: `[piece key, mode, hashAtWrite equals the piece's hash]`, by key. */
const linksOf = async (where: { sharedSpecId?: string; overviewId?: string; actorId?: string }) =>
  (await prisma.sourceLink.findMany({ where, include: { piece: true } }))
    .map((l) => [l.piece?.key ?? null, l.mode, l.piece ? l.hashAtWrite === l.piece.hash : null] as const)
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
const sharedRow = (key: string) => prisma.sharedSpec.findFirstOrThrow({ where: { projectId, externalKey: key } });
const overviewRow = () => prisma.projectOverview.findUniqueOrThrow({ where: { projectId } });

beforeEach(async () => {
  await resetUnitTestDb();
  user = await createTestUser();
  projectId = (await createTestProject()).id;
});

const bundle = () => ({
  sharedSpecs: [
    { key: '_common/loan', name: 'Loan rules', logic: 'Loan **rule** see [@docs](key:shared/docs/flow)' },
    { key: 'docs/flow', name: 'Flow', logic: 'Back to [@loan](key:shared/_common/loan) and [@x](key:shared/nope)' },
  ],
  overview: { body: 'Project **overview**', actors: [{ name: 'Admin', description: 'Runs it' }, { name: 'Guest' }] },
});

describe('project bundle', () => {
  it('creates shared specs, the overview and actors, keyed as written', async () => {
    const r = await run(bundle());
    expect(r.sharedSpecs).toMatchObject({ created: 2, updated: 0, unchanged: 0 });
    expect(r.actors.created).toBe(2);
    expect(r.overview).toBe('created');
    expect(r.unresolved).toEqual(['shared/nope']);
    const loan = await prisma.sharedSpec.findFirstOrThrow({ where: { projectId, externalKey: '_common/loan' } });
    const flow = await prisma.sharedSpec.findFirstOrThrow({ where: { projectId, externalKey: 'docs/flow' } });
    expect([loan.code, flow.code]).toEqual(['CS-01', 'CS-02']);
    expect(loan.importHash).toMatch(/^[0-9a-f]{64}$/);
    // Refs between shared specs resolve, also forward ones within the bundle; unknown -> label.
    expect((loan.logic as { vi: string }).vi).toContain(`(spec:shared/${flow.id})`);
    expect((flow.logic as { vi: string }).vi).toContain(`(spec:shared/${loan.id})`);
    expect((flow.logic as { vi: string }).vi).toContain('and x');
    const ov = await prisma.projectOverview.findUniqueOrThrow({ where: { projectId }, include: { actors: true } });
    expect(ov.body).toEqual({ vi: 'Project **overview**' });
    expect(ov.actors.map((a) => [a.externalKey, a.order]).sort()).toEqual([['Admin', 0], ['Guest', 1]]);
  });

  it('a screen bundle imported after resolves key:shared/ to those rows', async () => {
    await run(bundle());
    const r = await importScreenBundle(actorFor(user), projectId, await makeBundle(), { force: false });
    expect(r.unresolved).not.toContain('shared/_common/loan');
    const shared = await prisma.sharedSpec.findFirstOrThrow({ where: { projectId, externalKey: '_common/loan' } });
    const rule = await prisma.node.findFirstOrThrow({ where: { screenId: r.screenDbId, externalKey: 'UI-6' }, include: { spec: true } });
    expect((rule.spec!.logic as { vi: string }).vi).toContain(`spec:shared/${shared.id}`);
  });

  it('re-import unchanged: everything unchanged, no rewrite', async () => {
    await run(bundle());
    const links = await prisma.sourceLink.findMany({ orderBy: { id: 'asc' } });
    const revisions = await prisma.sourcePieceRevision.count();
    const r = await run(bundle());
    expect(r.sharedSpecs).toMatchObject({ created: 0, updated: 0, unchanged: 2 });
    expect(r.actors).toMatchObject({ created: 0, updated: 0, unchanged: 2 });
    expect(r.overview).toBe('unchanged');
    expect(r.source).toEqual({ added: [], changed: [], removed: [], restored: [], unchanged: 5 });
    expect(r.newlyRewritten).toEqual([]);
    expect(r.stale).toEqual([]);
    expect(r.uncovered).toEqual([]);
    expect(await prisma.sourcePieceRevision.count()).toBe(revisions);
    expect(await prisma.sourceLink.findMany({ orderBy: { id: 'asc' } })).toEqual(links);
  });

  it('first import links each shared spec to its file\'s pieces, the overview to docs/project-overview#*, each actor to its own roles row', async () => {
    const r = await run(bundle());
    expect(r.source.added.sort()).toEqual(['_common/loan#top', 'docs/flow#top', 'docs/project-overview#role:admin', 'docs/project-overview#role:guest', 'docs/project-overview#top']);
    expect(await prisma.sourcePiece.count({ where: { projectId, scope: '' } })).toBe(5);
    expect(await linksOf({ sharedSpecId: (await sharedRow('_common/loan')).id })).toEqual([['_common/loan#top', 'verbatim', true]]);
    expect(await linksOf({ sharedSpecId: (await sharedRow('docs/flow')).id })).toEqual([['docs/flow#top', 'verbatim', true]]);
    const ov = await prisma.projectOverview.findUniqueOrThrow({ where: { projectId }, include: { actors: true } });
    expect(await linksOf({ overviewId: ov.id })).toEqual([
      ['docs/project-overview#role:admin', 'verbatim', true],
      ['docs/project-overview#role:guest', 'verbatim', true],
      ['docs/project-overview#top', 'verbatim', true],
    ]);
    for (const a of ov.actors) {
      expect(await linksOf({ actorId: a.id })).toEqual([[`docs/project-overview#role:${a.externalKey!.toLowerCase()}`, 'verbatim', true]]);
    }
    expect(r.uncovered).toEqual([]);
  });

  it('flow pieces belong to no element: listed in uncovered', async () => {
    const r = await run(bundle(), { extraPieces: [{ key: 'docs/screen-flow#top', path: 'docs/screen-flow.md', text: 'A -> B' }] });
    expect(r.uncovered).toEqual(['docs/screen-flow#top']);
  });

  it('partial project bundle removes nothing outside its files', async () => {
    await run(bundle(), { extraPieces: [{ key: 'docs/screen-flow#top', path: 'docs/screen-flow.md', text: 'A -> B' }] });
    // One _SPEC.md that depends on _common/loan only: only that file was read.
    const r = await run({ sharedSpecs: [bundle().sharedSpecs[0]] }, { complete: false, files: ['_common/loan.md'] });
    expect(r.source.removed).toEqual([]);
    expect(r.sharedSpecs.unchanged).toBe(1);
    expect(await prisma.sourcePiece.count({ where: { projectId, scope: '', removedInSyncId: { not: null } } })).toBe(0);
    expect((await sharedRow('docs/flow')).logic).toEqual({ vi: expect.stringContaining('Back to') });
    // A piece of a file that was read but no longer has it does go.
    const gone = await run({ sharedSpecs: [{ key: '_common/loan', name: 'Loan rules', logic: 'x' }] }, {
      complete: false,
      files: ['_common/loan.md', 'docs/flow.md'],
    });
    expect(gone.source.removed).toEqual(['docs/flow#top']);
  });

  it('complete bundle without _common/messages.md: its pieces are removed; the shared spec stays with its links', async () => {
    const withMessages = () => ({ ...bundle(), sharedSpecs: [...bundle().sharedSpecs, { key: '_common/messages', name: 'Messages', logic: 'MSG-1' }] });
    await run(withMessages());
    const messages = await sharedRow('_common/messages');
    const r = await run(bundle());
    expect(r.source.removed).toEqual(['_common/messages#top']);
    expect(r.keptNotInFile).toContainEqual({ kind: 'shared', key: '_common/messages' });
    expect(await prisma.sharedSpec.findUnique({ where: { id: messages.id } })).not.toBeNull();
    // Verbatim: its link stays on the removed piece, and only rewritten rows are stale.
    expect(await linksOf({ sharedSpecId: messages.id })).toEqual([['_common/messages#top', 'verbatim', true]]);
    expect(r.stale).toEqual([]);
    expect(r.uncovered).toEqual([]);
  });

  it('a vanished shared spec edited in Canonspec is listed stale with its removed piece', async () => {
    const withMessages = () => ({ ...bundle(), sharedSpecs: [...bundle().sharedSpecs, { key: '_common/messages', name: 'Messages', logic: 'MSG-1' }] });
    await run(withMessages());
    await prisma.sharedSpec.updateMany({ where: { projectId, externalKey: '_common/messages' }, data: { logic: { vi: 'Hand' } } });
    expect((await run(withMessages())).newlyRewritten).toEqual([{ kind: 'shared', key: '_common/messages' }]);
    const r = await run(bundle());
    expect(r.stale).toEqual([{ kind: 'shared', key: '_common/messages', pieces: [{ key: '_common/messages#top', removed: true }] }]);
  });

  it('changed text in the file updates in place (same id and code)', async () => {
    await run(bundle());
    const before = await prisma.sharedSpec.findFirstOrThrow({ where: { projectId, externalKey: '_common/loan' } });
    const b = bundle();
    b.sharedSpecs[0].logic = 'New loan text';
    b.overview.actors[0].description = 'Runs everything';
    b.overview.body = 'Changed';
    const r = await run(b);
    expect(r.sharedSpecs).toMatchObject({ updated: 1, unchanged: 1 });
    expect(r.actors).toMatchObject({ updated: 1, unchanged: 1 });
    expect(r.overview).toBe('updated');
    const after = await prisma.sharedSpec.findFirstOrThrow({ where: { projectId, externalKey: '_common/loan' } });
    expect(after.id).toBe(before.id);
    expect(after.code).toBe(before.code);
    expect(after.logic).toEqual({ vi: 'New loan text' });
  });

  it('a shared spec, actor and overview edited in Canonspec become rewritten: listed once, links rewritten, not stale while the file is unchanged', async () => {
    await run(bundle());
    await prisma.sharedSpec.updateMany({ where: { projectId, externalKey: '_common/loan' }, data: { logic: { vi: 'Hand edit' } } });
    await prisma.actor.updateMany({ where: { externalKey: 'Admin' }, data: { description: { vi: 'Hand' } } });
    await prisma.projectOverview.update({ where: { projectId }, data: { body: { vi: 'Hand body' } } });
    const r = await run(bundle());
    expect(r.newlyRewritten).toEqual([
      { kind: 'shared', key: '_common/loan' },
      { kind: 'overview', key: 'overview' },
      { kind: 'actor', key: 'Admin' },
    ]);
    expect(r.overview).toBe('rewritten');
    expect(r.stale).toEqual([]);
    expect(r.sharedSpecs).toMatchObject({ updated: 0, unchanged: 2 });
    expect(r.actors).toMatchObject({ updated: 0, unchanged: 2 });
    const loan = await sharedRow('_common/loan');
    expect(loan.logic).toEqual({ vi: 'Hand edit' });
    expect(await linksOf({ sharedSpecId: loan.id })).toEqual([['_common/loan#top', 'rewritten', true]]);
    expect(await linksOf({ overviewId: (await overviewRow()).id })).toEqual([
      ['docs/project-overview#role:admin', 'rewritten', true],
      ['docs/project-overview#role:guest', 'rewritten', true],
      ['docs/project-overview#top', 'rewritten', true],
    ]);
    // Guest keeps its verbatim link on its roles row, which the rewritten overview also names: it is not covered.
    const guest = await prisma.actor.findFirstOrThrow({ where: { externalKey: 'Guest' } });
    expect(await linksOf({ actorId: guest.id })).toEqual([['docs/project-overview#role:guest', 'verbatim', true]]);
    // Again: nothing new.
    const again = await run(bundle(), { force: true });
    expect(again.newlyRewritten).toEqual([]);
    expect(again.overview).toBe('rewritten');
    expect(again.actors).toMatchObject({ created: 0, deleted: 0, unchanged: 2 });
  });

  it('overview edited in Canonspec, then the file changes: overview untouched, stale (force changes nothing)', async () => {
    await run(bundle());
    await prisma.projectOverview.update({ where: { projectId }, data: { body: { vi: 'Hand body' } } });
    await run(bundle());
    const b = bundle();
    b.overview.body = 'File body';
    const r = await run(b, { force: true });
    expect(r.overview).toBe('rewritten');
    expect(r.newlyRewritten).toEqual([]);
    expect((await overviewRow()).body).toEqual({ vi: 'Hand body' });
    expect(r.source.changed).toEqual(['docs/project-overview#top']);
    expect(r.stale).toEqual([{ kind: 'overview', key: 'overview', pieces: [{ key: 'docs/project-overview#top', removed: false }] }]);
    // A rewritten shared spec whose file changes: the same.
    await prisma.sharedSpec.updateMany({ where: { projectId, externalKey: '_common/loan' }, data: { logic: { vi: 'Hand edit' } } });
    await run(b);
    b.sharedSpecs[0].logic = 'File loan';
    const s = await run(b);
    expect((await sharedRow('_common/loan')).logic).toEqual({ vi: 'Hand edit' });
    expect(s.stale).toContainEqual({ kind: 'shared', key: '_common/loan', pieces: [{ key: '_common/loan#top', removed: false }] });
  });

  it('a verbatim overview and actors follow a changed file; their links move to the new hashes', async () => {
    await run(bundle());
    const b = bundle();
    b.overview.body = 'New body';
    b.overview.actors[0].description = 'New';
    const r = await run(b);
    expect(r.overview).toBe('updated');
    expect(r.actors).toMatchObject({ updated: 1, unchanged: 1 });
    expect(await linksOf({ overviewId: (await overviewRow()).id })).toEqual([
      ['docs/project-overview#role:admin', 'verbatim', true],
      ['docs/project-overview#role:guest', 'verbatim', true],
      ['docs/project-overview#top', 'verbatim', true],
    ]);
    expect(r.stale).toEqual([]);
  });

  it('a changed roles row makes only its own actor stale (and the overview, which names every row)', async () => {
    await run(bundle());
    await prisma.actor.updateMany({ where: { externalKey: { in: ['Admin', 'Guest'] } }, data: { description: { vi: 'Hand' } } });
    await prisma.projectOverview.update({ where: { projectId }, data: { body: { vi: 'Hand body' } } });
    await run(bundle());
    const b = bundle();
    b.overview.actors[1].description = 'Visits';
    const r = await run(b);
    expect(r.source.changed).toEqual(['docs/project-overview#role:guest']);
    expect(r.stale).toEqual([
      { kind: 'overview', key: 'overview', pieces: [{ key: 'docs/project-overview#role:guest', removed: false }] },
      { kind: 'actor', key: 'Guest', pieces: [{ key: 'docs/project-overview#role:guest', removed: false }] },
    ]);
  });

  it('a null importHash with other content counts as edited: rewritten, never overwritten', async () => {
    await run(bundle());
    await prisma.sharedSpec.updateMany({ where: { projectId, externalKey: 'docs/flow' }, data: { importHash: null, logic: { vi: 'x' } } });
    const r = await run(bundle());
    expect(r.newlyRewritten).toContainEqual({ kind: 'shared', key: 'docs/flow' });
    expect((await sharedRow('docs/flow')).logic).toEqual({ vi: 'x' });
  });

  it('1a data (no links): an unedited row gets verbatim links; an edited one becomes rewritten, current when the file did not change', async () => {
    await run(bundle());
    await prisma.sourceLink.deleteMany({});
    await prisma.sharedSpec.updateMany({ where: { projectId, externalKey: '_common/loan' }, data: { logic: { vi: 'Hand edit' } } });
    const r = await run(bundle());
    expect(r.newlyRewritten).toEqual([{ kind: 'shared', key: '_common/loan' }]);
    expect(r.stale).toEqual([]);
    expect(await linksOf({ sharedSpecId: (await sharedRow('_common/loan')).id })).toEqual([['_common/loan#top', 'rewritten', true]]);
    expect(await linksOf({ sharedSpecId: (await sharedRow('docs/flow')).id })).toEqual([['docs/flow#top', 'verbatim', true]]);
  });

  it('vanished shared spec and actor stay and are listed; nothing is deleted', async () => {
    await run(bundle());
    const r = await run({ sharedSpecs: [], overview: { body: 'Project **overview**', actors: [{ name: 'Admin', description: 'Runs it' }] } });
    expect(r.keptNotInFile).toEqual(
      expect.arrayContaining([
        { kind: 'shared', key: '_common/loan' },
        { kind: 'shared', key: 'docs/flow' },
        { kind: 'actor', key: 'Guest' },
      ]),
    );
    expect(await prisma.sharedSpec.count({ where: { projectId } })).toBe(2);
    expect(await prisma.actor.count()).toBe(2);
  });

  it('the lazily empty overview is not an edit; a hand-made actor with the same name is adopted, not duplicated', async () => {
    await prisma.projectOverview.create({ data: { projectId, actors: { create: [{ name: { vi: 'Mine' }, order: 0 }, { name: { vi: 'Admin' }, description: { vi: 'Hand' }, order: 1 }] } } });
    const r = await run(bundle());
    expect(r.newlyRewritten).toEqual([{ kind: 'actor', key: 'Admin' }]); // adopted, null hash, content differs -> edited
    // Nothing says what the file held when it was written by hand: stale until a person checks it.
    expect(r.stale).toEqual([{ kind: 'actor', key: 'Admin', pieces: [{ key: 'docs/project-overview#role:admin', removed: false }] }]);
    expect(r.actors.created).toBe(1); // Guest
    expect(await prisma.actor.count()).toBe(3); // Mine, Admin (adopted), Guest
    const admin = await prisma.actor.findFirstOrThrow({ where: { externalKey: 'Admin' } });
    expect(admin).toMatchObject({ importHash: null, description: { vi: 'Hand' } });
    expect(await prisma.actor.findFirstOrThrow({ where: { name: { equals: { vi: 'Mine' } } } })).toMatchObject({ externalKey: null });
    // Same again (force too): still kept, listed once only, no new duplicate.
    expect((await run(bundle(), { force: true })).newlyRewritten).toEqual([]);
    expect(await prisma.actor.count()).toBe(3);
    expect(await prisma.actor.findFirstOrThrow({ where: { externalKey: 'Admin' } })).toMatchObject({ description: { vi: 'Hand' } });
  });

  it('a shared spec whose pieces all carry another element rewritten link is kept and listed in covered', async () => {
    await run(bundle());
    const loan = await sharedRow('_common/loan');
    const piece = await prisma.sourcePiece.findFirstOrThrow({ where: { projectId, key: '_common/loan#top' } });
    const node = await createTestNode((await createTestScreen(projectId)).id);
    await prisma.sourceLink.create({ data: { projectId, pieceId: piece.id, mode: 'rewritten', hashAtWrite: piece.hash, nodeId: node.id } });
    const r = await run(bundle());
    expect(r.covered).toEqual([{ kind: 'shared', key: '_common/loan' }]);
    expect(r.skipped).toEqual([]);
    expect(r.sharedSpecs).toMatchObject({ created: 0, updated: 0, deleted: 0, unchanged: 1 });
    expect(await sharedRow('_common/loan')).toMatchObject({ id: loan.id, logic: loan.logic });
    expect(await linksOf({ sharedSpecId: loan.id })).toEqual([['_common/loan#top', 'verbatim', true]]);
    // Every import lists it while it stays covered.
    expect((await run(bundle())).covered).toEqual([{ kind: 'shared', key: '_common/loan' }]);
  });

  it('M3: a shared spec whose file is empty is skipped and named; the others are written', async () => {
    await run(bundle());
    const b = bundle();
    b.sharedSpecs[0].logic = '  ';
    const r = await run(b);
    expect(r.skipped).toEqual(['_common/loan: the file has no text; left as it is']);
    expect((await prisma.sharedSpec.findFirstOrThrow({ where: { projectId, externalKey: '_common/loan' } })).logic).toEqual({ vi: expect.stringContaining('Loan **rule**') });
    // The same on create: nothing made from an empty file.
    await resetUnitTestDb();
    user = await createTestUser();
    projectId = (await createTestProject()).id;
    const fresh = await run(b);
    expect(fresh.skipped).toEqual(['_common/loan: the file has no text; left as it is']);
    expect(fresh.sharedSpecs.created).toBe(1);
    expect(await prisma.sharedSpec.count({ where: { projectId, externalKey: '_common/loan' } })).toBe(0);
  });

  it('an overview with an empty body and no actors is still applied (1a): a verbatim body follows the emptied file', async () => {
    await run(bundle());
    const r = await run({ sharedSpecs: bundle().sharedSpecs, overview: { body: '', actors: [] } });
    expect(r.overview).toBe('updated');
    expect((await overviewRow()).body).toEqual({ vi: '' });
    expect(r.keptNotInFile).toEqual(expect.arrayContaining([{ kind: 'actor', key: 'Admin' }, { kind: 'actor', key: 'Guest' }]));
  });

  it('a project without an overview in the bundle touches no overview', async () => {
    const r = await run({ sharedSpecs: [{ key: 'docs/a', name: 'A', logic: 'x' }] });
    expect(r.overview).toBe('none');
    expect(await prisma.projectOverview.count({ where: { projectId } })).toBe(0);
  });

  it('an approved overview blocks only a body or actor write; an unchanged overview and a changed shared spec still import', async () => {
    await run(bundle());
    await prisma.projectOverview.update({ where: { projectId }, data: { status: 'approved' } });
    const b = bundle();
    b.sharedSpecs[0].logic = 'Shared changed while overview approved';
    const ok = await run(b);
    expect(ok.sharedSpecs.updated).toBe(1);
    expect(ok.overview).toBe('unchanged');
    const changed = bundle();
    changed.overview.body = 'New body';
    await expect(run(changed)).rejects.toThrow(/approved/);
    const moreActors = bundle();
    moreActors.overview.actors.push({ name: 'Newcomer' } as never);
    await expect(run(moreActors)).rejects.toThrow(/approved/);
  });

  it('changing a shared spec fans out to items a person linked, and reports the count', async () => {
    await run(bundle());
    const shared = await prisma.sharedSpec.findFirstOrThrow({ where: { projectId, externalKey: '_common/loan' } });
    const screen = await createTestScreen(projectId);
    const node = await createTestNode(screen.id);
    const { withSharedSpecCoreBypass } = await import('@/lib/prisma');
    await withSharedSpecCoreBypass(() => prisma.spec.create({ data: { nodeId: node.id, logic: shared.logic as object, sharedSpecId: shared.id } }));
    const b = bundle();
    b.sharedSpecs[0].logic = 'Fan out text';
    const r = await run(b);
    expect(r.sharedLinkedItems).toBe(1);
    expect((await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } })).logic).toEqual({ vi: 'Fan out text' });
    expect(await prisma.specRevision.count({ where: { nodeId: node.id } })).toBe(1);
  });

  it('refuses a fan-out onto an approved screen and changes nothing', async () => {
    await run(bundle());
    const shared = await prisma.sharedSpec.findFirstOrThrow({ where: { projectId, externalKey: '_common/loan' } });
    const screen = await createTestScreen(projectId, { status: 'approved' });
    const node = await createTestNode(screen.id);
    const { withSharedSpecCoreBypass } = await import('@/lib/prisma');
    await withSharedSpecCoreBypass(() => prisma.spec.create({ data: { nodeId: node.id, logic: shared.logic as object, sharedSpecId: shared.id } }));
    const b = bundle();
    b.sharedSpecs[0].logic = 'Blocked';
    await expect(run(b)).rejects.toThrow(/approved screen/);
    expect((await prisma.sharedSpec.findUniqueOrThrow({ where: { id: shared.id } })).logic).toEqual(shared.logic);
  });

  it('duplicate shared-spec keys or actor names are refused by the schema', () => {
    expect(() => makeProjectBundle({ sharedSpecs: [{ key: 'docs/a', name: 'A', logic: 'x' }, { key: 'docs/a', name: 'B', logic: 'y' }] })).toThrow(/twice/);
    expect(() => makeProjectBundle({ sharedSpecs: [], overview: { body: '', actors: [{ name: 'A' }, { name: 'A ' }] } })).toThrow(/twice/);
  });

  it('dryRun reports the same counts and writes nothing', async () => {
    const dry = await run(bundle(), { dryRun: true });
    expect(dry.sharedSpecs.created).toBe(2);
    expect(await prisma.sharedSpec.count({ where: { projectId } })).toBe(0);
    expect(await prisma.projectOverview.count({ where: { projectId } })).toBe(0);
    expect(await prisma.actor.count()).toBe(0);
    const real = await run(bundle());
    expect(real).toEqual(dry);
  });
});
