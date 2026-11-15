// Design history at approval (spec §2, §4): approve pins the newest revision of every design
// (backfilling a design with none), deleting a design keeps only its pinned revisions, and the
// screen's designs are compared with the set its latest approval pinned (banner, readiness, MCP).
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesignRevisionDiff, RevisionPoolElement } from '@screen-spec/shared';

const actorRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  requireSession: async () => actorRef.current!,
  getOptionalSession: async () => actorRef.current,
}));

const { prisma } = await import('@/lib/prisma');
const { createDesignFromImage, writeFilesThenTransact } = await import('@/lib/design-ingest');
const { recordRevisionInTx, settleRevisionImages, stageRevisionImage } = await import('@/lib/design-history/record');
const { countDesignChangesSinceApproval, designChangesSinceApproval, mapChangesToItems } = await import('@/lib/design-history/since-approval');
const { transitionScreenStatusCore } = await import('@/lib/spec-write/review-core');
const { loadSubmitReadiness } = await import('@/lib/spec-write/submit-readiness');
const { deleteDesign } = await import('@/lib/actions/designs');
const { designImagePath } = await import('@/lib/uploads');
const { actorFor, createTestDesign, createTestNode, createTestProject, createTestScreen, createTestUser, loc } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

let uploads: string;
let reviewer: Awaited<ReturnType<typeof createTestUser>>;

beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-design-rev-approval-'));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});
beforeEach(async () => {
  await resetUnitTestDb();
  actorRef.current = actorFor(await createTestUser({ role: 'admin' }));
  reviewer = await createTestUser({ role: 'reviewer' });
});

const png = (width: number, height: number, background = '#fff') => sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
const revFiles = (screenId: string) => readdir(path.join(uploads, screenId, 'rev')).catch(() => [] as string[]);

const el = (figmaNodeId: string, overrides: Partial<RevisionPoolElement> = {}): RevisionPoolElement => ({
  figmaNodeId,
  figmaName: figmaNodeId,
  itemType: 'Button',
  textContent: 'Save',
  contentSig: null,
  bbox: { x: 0.1, y: 0.1, w: 0.2, h: 0.05 },
  ...overrides,
});

/** A revision row only (no image file): what pinning and comparing read. */
async function revision(design: { id: string; screenId: string; label: string }, number: number, pool: RevisionPoolElement[] = []) {
  return prisma.designRevision.create({
    data: {
      designId: design.id,
      screenId: design.screenId,
      label: design.label,
      number,
      kind: number === 1 ? 'created' : 'replaced',
      via: 'ui',
      width: 400,
      height: 800,
      imageHash: String(number).repeat(64).slice(0, 64),
      pool: pool as unknown as object,
    },
  });
}

async function reviewScreen() {
  const project = await createTestProject();
  return createTestScreen(project.id, { status: 'review' });
}

async function approve(screenId: string) {
  await prisma.screen.update({ where: { id: screenId }, data: { status: 'review' } });
  const result = await transitionScreenStatusCore(actorFor(reviewer), screenId, 'approve', undefined);
  expect(result).toMatchObject({ success: true });
  return prisma.reviewEvent.findFirstOrThrow({ where: { screenId, action: 'approve' }, orderBy: { createdAt: 'desc' } });
}

const reopen = (screenId: string) => prisma.screen.update({ where: { id: screenId }, data: { status: 'draft' } });

describe('approve', () => {
  it('approve pins newest revision of every design with pinnedEventId', async () => {
    const screen = await reviewScreen();
    const a = await createTestDesign(screen.id, { label: 'A' });
    const b = await createTestDesign(screen.id, { label: 'B' });
    const a1 = await revision(a, 1);
    const a2 = await revision(a, 2);
    const b1 = await revision(b, 1);

    const event = await approve(screen.id);

    const rows = await prisma.designRevision.findMany({ where: { screenId: screen.id } });
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(a1.id)).toMatchObject({ pinned: false, pinnedAt: null, pinnedEventId: null });
    for (const id of [a2.id, b1.id]) expect(byId.get(id)).toMatchObject({ pinned: true, pinnedAt: event.createdAt, pinnedEventId: event.id });
    expect(rows).toHaveLength(3);
  });

  it('approve backfills a design with no revision and pins it', async () => {
    const screen = await reviewScreen();
    const legacy = await createTestDesign(screen.id, { label: 'Legacy', width: 30, height: 20 });
    const bytes = await png(30, 20, '#123');
    await mkdir(path.dirname(designImagePath(screen.id, legacy.id)), { recursive: true });
    await writeFile(designImagePath(screen.id, legacy.id), bytes);

    // A failed approve (the screen is not in review) records nothing and leaves no file behind.
    await prisma.screen.update({ where: { id: screen.id }, data: { status: 'draft' } });
    expect(await transitionScreenStatusCore(actorFor(reviewer), screen.id, 'approve', undefined)).toMatchObject({ success: false });
    expect(await prisma.designRevision.count()).toBe(0);
    expect(await revFiles(screen.id)).toEqual([]);

    const event = await approve(screen.id);

    const [rev, ...rest] = await prisma.designRevision.findMany({ where: { designId: legacy.id } });
    expect(rest).toEqual([]);
    expect(rev).toMatchObject({ number: 1, via: 'backfill', label: 'Legacy', width: 30, height: 20, pinned: true, pinnedAt: event.createdAt, pinnedEventId: event.id });
    expect(await revFiles(screen.id)).toEqual([`${rev.id}.png`]);
  });

  it('re-approve moves pinnedEventId to the new event', async () => {
    const screen = await reviewScreen();
    const same = await createTestDesign(screen.id, { label: 'Same' });
    const moved = await createTestDesign(screen.id, { label: 'Moved' });
    const same1 = await revision(same, 1);
    const moved1 = await revision(moved, 1);
    const first = await approve(screen.id);

    await reopen(screen.id);
    const moved2 = await revision(moved, 2, [el('html:node:x')]);
    const second = await approve(screen.id);

    expect(second.id).not.toBe(first.id);
    const get = (id: string) => prisma.designRevision.findUniqueOrThrow({ where: { id } });
    // Unchanged design: its one revision now belongs to the latest approval.
    expect(await get(same1.id)).toMatchObject({ pinned: true, pinnedEventId: second.id, pinnedAt: second.createdAt });
    // Changed design: the old pinned revision stays pinned to the first approval.
    expect(await get(moved1.id)).toMatchObject({ pinned: true, pinnedEventId: first.id, pinnedAt: first.createdAt });
    expect(await get(moved2.id)).toMatchObject({ pinned: true, pinnedEventId: second.id });
    expect(await designChangesSinceApproval(screen.id)).toEqual({ approvedAt: second.createdAt, changes: [] });
  });
});

describe('transaction timeout', () => {
  it('approve and reopen run with the 20 s transaction timeout of design ingest', async () => {
    const screen = await reviewScreen();
    // Recorded by hand: vi.spyOn's restore leaves the extended client without $transaction.
    const original = prisma.$transaction;
    const options: unknown[] = [];
    const set = (value: unknown) => Object.defineProperty(prisma, '$transaction', { configurable: true, writable: true, value });
    set((...args: unknown[]) => {
      options.push(args[1]);
      return (original as (...a: unknown[]) => unknown).apply(prisma, args);
    });
    try {
      await approve(screen.id);
      expect(await transitionScreenStatusCore(actorRef.current!, screen.id, 'reopen', undefined)).toMatchObject({ success: true });
      expect(options).toEqual([{ timeout: 20_000 }, { timeout: 20_000 }]);
    } finally {
      set(original);
    }
  });
});

describe('deleteDesign', () => {
  it('deleteDesign removes unpinned revisions and files, keeps pinned with designId null', async () => {
    const screen = await reviewScreen();
    const { designId } = await createDesignFromImage({ actor: { userId: 'u', via: 'ui' }, target: { kind: 'existing', screenId: screen.id }, image: await png(10, 10), label: 'Pic' });
    await approve(screen.id);
    await reopen(screen.id);
    const image = stageRevisionImage(screen.id, await png(10, 10, '#000'));
    const recorded = await writeFilesThenTransact([image], (tx) =>
      recordRevisionInTx(tx, {
        designId,
        screenId: screen.id,
        label: 'Pic',
        kind: 'replaced',
        via: 'ui',
        actorId: null,
        width: 10,
        height: 10,
        sourceHash: null,
        sectionLabel: null,
        renderWidth: null,
        pool: [],
        image,
      }),
    );
    await settleRevisionImages([image], [recorded]);
    const [pinned, unpinned] = await prisma.designRevision.findMany({ where: { designId }, orderBy: { number: 'asc' } });
    expect([pinned.pinned, unpinned.pinned]).toEqual([true, false]);
    expect((await revFiles(screen.id)).sort()).toEqual([`${pinned.id}.png`, `${unpinned.id}.png`].sort());

    expect(await deleteDesign(designId)).toMatchObject({ success: true });

    const left = await prisma.designRevision.findMany({ where: { screenId: screen.id } });
    expect(left.map((r) => [r.id, r.designId, r.pinned])).toEqual([[pinned.id, null, true]]);
    expect(await revFiles(screen.id)).toEqual([`${pinned.id}.png`]);
    expect(await readdir(path.join(uploads, screen.id))).toEqual(['rev']);
  });
});

describe('designChangesSinceApproval', () => {
  it('no approval → null', async () => {
    const screen = await reviewScreen();
    const design = await createTestDesign(screen.id);
    await revision(design, 1);
    expect(await designChangesSinceApproval(screen.id)).toBeNull();

    await prisma.reviewEvent.create({ data: { screenId: screen.id, actorId: reviewer.id, action: 'submit' } });
    expect(await designChangesSinceApproval(screen.id)).toBeNull();
  });

  it('changes since approval: changed', async () => {
    const screen = await reviewScreen();
    const design = await createTestDesign(screen.id, { label: 'Home' });
    const v1 = await revision(design, 1, [el('html:node:save'), el('html:node:gone'), el('html:0.1')]);
    const event = await approve(screen.id);
    await reopen(screen.id);
    const v2 = await revision(design, 2, [el('html:node:save', { textContent: 'Store' }), el('html:node:new'), el('html:0.1'), el('html:0.2')]);

    expect(await designChangesSinceApproval(screen.id)).toEqual({
      approvedAt: event.createdAt,
      changes: [
        {
          status: 'changed',
          designId: design.id,
          label: 'Home',
          pinned: { revisionId: v1.id, number: 1 },
          current: { revisionId: v2.id, number: 2 },
          counts: { added: 1, removed: 1, textChanged: 1, typeChanged: 0, moved: 0 },
          uncomparable: { from: 1, to: 2 },
        },
      ],
    });
    // Without diffs: the same statuses, no element counts.
    const [bare] = (await designChangesSinceApproval(screen.id, prisma, { withDiffs: false }))!.changes;
    expect(bare).toEqual({ status: 'changed', designId: design.id, label: 'Home', pinned: { revisionId: v1.id, number: 1 }, current: { revisionId: v2.id, number: 2 } });
  });

  it('changes since approval compare content, so restoring the approved version clears the change', async () => {
    const screen = await reviewScreen();
    const design = await createTestDesign(screen.id, { label: 'Home' });
    const v1 = await revision(design, 1, [el('html:node:save')]);
    await approve(screen.id);
    await reopen(screen.id);
    await revision(design, 2, [el('html:node:save', { textContent: 'Store' })]);
    expect((await designChangesSinceApproval(screen.id))!.changes.map((c) => c.status)).toEqual(['changed']);
    expect(await countDesignChangesSinceApproval(screen.id)).toBe(1);

    // The restore writes a new revision (number 3) carrying the approved content.
    const { id: _id, number: _number, createdAt: _createdAt, pinnedEventId: _pinned, ...content } = v1;
    await prisma.designRevision.create({ data: { ...content, number: 3, kind: 'reverted', revertedFrom: 1, pool: content.pool as object } });
    expect((await designChangesSinceApproval(screen.id))!.changes).toEqual([]);
    expect(await countDesignChangesSinceApproval(screen.id)).toBe(0);
    expect(await loadSubmitReadiness(screen.id)).toMatchObject({ designsChangedSinceApproval: 0 });
  });

  it('changes since approval read pools only for pairs whose size and image match', async () => {
    const screen = await reviewScreen();
    const a = await createTestDesign(screen.id, { label: 'A' });
    const b = await createTestDesign(screen.id, { label: 'B' });
    await revision(a, 1);
    const b1 = await revision(b, 1);
    await approve(screen.id);
    await reopen(screen.id);
    // A: a new image (hash differs). B: same image and size as approved, another pool.
    await revision(a, 2);
    const b2 = await prisma.designRevision.create({
      data: { designId: b.id, screenId: screen.id, label: b.label, number: 2, kind: 'replaced', via: 'ui', width: b1.width, height: b1.height, imageHash: b1.imageHash, pool: [el('html:node:x')] as unknown as object },
    });

    const poolReads: unknown[] = [];
    const recording = new Proxy(prisma, {
      get(target, prop, receiver) {
        if (prop !== 'designRevision') return Reflect.get(target, prop, receiver);
        return new Proxy(target.designRevision, {
          get(delegate, method, r) {
            const fn = Reflect.get(delegate, method, r);
            if (typeof fn !== 'function') return fn;
            return (args: { where?: unknown; select?: { pool?: boolean } }) => {
              if (args?.select?.pool) poolReads.push(args.where);
              return fn.call(delegate, args);
            };
          },
        });
      },
    });

    expect(await countDesignChangesSinceApproval(screen.id, recording)).toBe(2);
    // One read, of B's pair only: A's image differs, so its pool is never needed.
    expect(poolReads).toEqual([{ id: { in: [b1.id, b2.id] } }]);
  });

  it('changes since approval: a design approved before history is unrecorded', async () => {
    const screen = await reviewScreen();
    const old = await createTestDesign(screen.id, { label: 'Old' });
    const old1 = await revision(old, 1);
    // An approval from before design history: it pinned nothing.
    const event = await prisma.reviewEvent.create({ data: { screenId: screen.id, actorId: reviewer.id, action: 'approve', createdAt: new Date(Date.now() + 1000) } });
    // Created before that approval too, with no revision at all.
    const bare = await createTestDesign(screen.id, { label: 'Bare' });

    expect(await designChangesSinceApproval(screen.id)).toEqual({
      approvedAt: event.createdAt,
      changes: [
        { status: 'unrecorded', designId: old.id, label: 'Old', current: { revisionId: old1.id, number: 1 } },
        { status: 'unrecorded', designId: bare.id, label: 'Bare', current: { revisionId: null, number: null } },
      ],
    });
    expect(await countDesignChangesSinceApproval(screen.id)).toBe(0);
    expect(await loadSubmitReadiness(screen.id)).toMatchObject({ designsChangedSinceApproval: 0 });

    // A design created after that approval is 'added'.
    const later = await createTestDesign(screen.id, { label: 'Later' });
    await prisma.design.update({ where: { id: later.id }, data: { createdAt: new Date(event.createdAt.getTime() + 1000), order: 1 } });
    expect((await designChangesSinceApproval(screen.id))!.changes.map((c) => [c.label, c.status])).toEqual([
      ['Old', 'unrecorded'],
      ['Bare', 'unrecorded'],
      ['Later', 'added'],
    ]);
    expect(await loadSubmitReadiness(screen.id)).toMatchObject({ designsChangedSinceApproval: 1 });
  });

  it('changes since approval: removed and added designs', async () => {
    const screen = await reviewScreen();
    const gone = await createTestDesign(screen.id, { label: 'Gone' });
    await mkdir(path.dirname(designImagePath(screen.id, gone.id)), { recursive: true });
    await writeFile(designImagePath(screen.id, gone.id), await png(10, 10));
    const kept = await createTestDesign(screen.id, { label: 'Kept' });
    const gone1 = await revision(gone, 1);
    await revision(kept, 1);
    const event = await approve(screen.id);
    await reopen(screen.id);

    expect(await deleteDesign(gone.id)).toMatchObject({ success: true });
    const later = await createTestDesign(screen.id, { label: 'Later' });
    const fresh = await createTestDesign(screen.id, { label: 'Fresh' });
    await prisma.design.update({ where: { id: later.id }, data: { order: 3 } });
    await prisma.design.update({ where: { id: fresh.id }, data: { order: 2 } });
    const fresh1 = await revision(fresh, 1);
    // `later` has no revision at all: still a design the approval did not see.

    expect(await designChangesSinceApproval(screen.id)).toEqual({
      approvedAt: event.createdAt,
      changes: [
        { status: 'added', designId: fresh.id, label: 'Fresh', current: { revisionId: fresh1.id, number: 1 } },
        { status: 'added', designId: later.id, label: 'Later', current: { revisionId: null, number: null } },
        { status: 'removed', designId: null, label: 'Gone', pinned: { revisionId: gone1.id, number: 1 } },
      ],
    });
  });
});

describe('readiness', () => {
  it('readiness reports designsChangedSinceApproval without changing the verdict', async () => {
    const screen = await reviewScreen();
    const section = await prisma.section.create({ data: { screenId: screen.id, code: 'S1', name: loc('S') as unknown as object, order: 0 } });
    const node = await createTestNode(screen.id, { sectionId: section.id, anchorStatus: 'confirmed' });
    await prisma.spec.create({ data: { nodeId: node.id, required: false, logic: loc('rule') as unknown as object } });
    const a = await createTestDesign(screen.id, { label: 'A' });
    const b = await createTestDesign(screen.id, { label: 'B' });
    await revision(a, 1);
    await revision(b, 1);

    expect(await loadSubmitReadiness(screen.id)).toMatchObject({ verdict: 'ready', designsChangedSinceApproval: 0 });
    await approve(screen.id);
    await reopen(screen.id);
    expect(await loadSubmitReadiness(screen.id)).toMatchObject({ verdict: 'ready', designsChangedSinceApproval: 0 });

    await revision(a, 2, [el('html:node:x')]);
    await createTestDesign(screen.id, { label: 'C' });
    expect(await loadSubmitReadiness(screen.id)).toMatchObject({ verdict: 'ready', designsChangedSinceApproval: 2 });
  });
});

describe('mapChangesToItems', () => {
  it('mapChangesToItems maps html:node and figma ids', async () => {
    const screen = await reviewScreen();
    const other = await createTestScreen(screen.projectId);
    const design = await createTestDesign(screen.id);
    const sibling = await createTestDesign(screen.id, { label: 'Sibling' });
    const htmlItem = await createTestNode(screen.id, { itemName: { vi: 'Lưu', en: 'Save', ja: '保存' } });
    const elsewhere = await createTestNode(other.id);
    const figmaItem = await createTestNode(screen.id, { designId: design.id, figmaNodeId: '12:34', bbox: { x: 0, y: 0, w: 0.1, h: 0.1 }, itemName: { vi: '', en: 'Pay', ja: '' } });
    await createTestNode(screen.id, { designId: sibling.id, figmaNodeId: '56:78', bbox: { x: 0, y: 0, w: 0.1, h: 0.1 } });

    const change = (figmaNodeId: string) => ({ figmaNodeId, kinds: ['added' as const], name: figmaNodeId });
    const diff: DesignRevisionDiff = {
      changes: [change(`html:node:${htmlItem.id}`), change(`html:node:${elsewhere.id}`), change('12:34'), change('56:78'), change('html:node:missing')],
      counts: { added: 5, removed: 0, textChanged: 0, typeChanged: 0, moved: 0 },
      uncomparable: { from: 0, to: 0 },
    };

    expect(await mapChangesToItems(screen.id, design.id, diff, 'vi')).toEqual([
      { ...change(`html:node:${htmlItem.id}`), nodeId: htmlItem.id, itemName: 'Lưu' },
      change(`html:node:${elsewhere.id}`),
      // No text in 'vi': any other locale with text.
      { ...change('12:34'), nodeId: figmaItem.id, itemName: 'Pay' },
      // Anchored on another design of the screen: not this design's item.
      change('56:78'),
      change('html:node:missing'),
    ]);
  });
});
