// The board's two bulk controls live in the action file for the same reason `confirmAnchor`
// does (MCP never calls them), so the core-level harness cannot reach them either -- see
// spec-items-actions.test.ts for the full rationale and the same auth-door mock.
//
// What these tests are really protecting: the batch is all-or-nothing on membership and on the
// scope guard, but skip-not-fail on rows that simply need no work. Losing that distinction in
// either direction is silent: rejecting too much looks like a flaky control, and applying to a
// resolved subset looks in the UI exactly like applying to everything.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const actorRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };

vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  requireRole: async () => {
    if (!actorRef.current) throw new Error('test actor not set');
    return actorRef.current;
  },
  requireSession: async () => {
    if (!actorRef.current) throw new Error('test actor not set');
    return actorRef.current;
  },
}));

const { prisma } = await import('@/lib/prisma');
const { bulkConfirmAnchors, bulkSetSpecItemStatus } = await import('@/lib/actions/spec-items');
const { actorFor, createTestDesign, createTestNode, createTestProject, createTestScreen, createTestUser } = await import(
  '../support/fixtures'
);
const { resetUnitTestDb } = await import('../support/reset-db');

const BBOX = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 };

// A screen plus a design to anchor onto -- every test here needs both.
async function screenWithDesign() {
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  const design = await createTestDesign(screen.id);
  return { screen, design };
}

describe('bulkConfirmAnchors', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
    actorRef.current = actorFor(await createTestUser({ role: 'editor' }));
  });

  async function suggested(screenId: string, designId: string, overrides: Record<string, unknown> = {}) {
    return createTestNode(screenId, { designId, bbox: BBOX, anchorStatus: 'suggested', ...overrides });
  }

  it('promotes every suggested anchor in the batch', async () => {
    const { screen, design } = await screenWithDesign();
    const nodes = await Promise.all([
      suggested(screen.id, design.id, { badgeNumber: 1 }),
      suggested(screen.id, design.id, { badgeNumber: 2 }),
      suggested(screen.id, design.id, { badgeNumber: 3 }),
    ]);

    const result = await bulkConfirmAnchors(
      screen.id,
      nodes.map((n) => n.id),
    );

    expect(result.success).toBe(true);
    const after = await prisma.node.findMany({ where: { id: { in: nodes.map((n) => n.id) } } });
    expect(after.every((n) => n.anchorStatus === 'confirmed')).toBe(true);
  });

  // Skip, not fail: a selection that carries rows needing no work is ordinary use, not an error.
  it('skips rows that are not suggested and still promotes the ones that are', async () => {
    const { screen, design } = await screenWithDesign();
    const target = await suggested(screen.id, design.id, { badgeNumber: 1 });
    const already = await createTestNode(screen.id, {
      designId: design.id,
      bbox: BBOX,
      anchorStatus: 'confirmed',
      badgeNumber: 2,
    });
    const unanchored = await createTestNode(screen.id, { anchorStatus: 'none', badgeNumber: 3 });

    const result = await bulkConfirmAnchors(screen.id, [target.id, already.id, unanchored.id]);

    expect(result.success).toBe(true);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: target.id } })).anchorStatus).toBe('confirmed');
    expect((await prisma.node.findUniqueOrThrow({ where: { id: already.id } })).anchorStatus).toBe('confirmed');
    expect((await prisma.node.findUniqueOrThrow({ where: { id: unanchored.id } })).anchorStatus).toBe('none');
  });

  // A suggested row with no bbox is incoherent data, but confirming it would put a node with a
  // null bbox past build-bundle's anchor filter.
  it('leaves a suggested row that has no bbox alone', async () => {
    const { screen } = await screenWithDesign();
    const node = await createTestNode(screen.id, { anchorStatus: 'suggested', bbox: null, designId: null });

    const result = await bulkConfirmAnchors(screen.id, [node.id]);

    expect(result.success).toBe(true);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: node.id } })).anchorStatus).toBe('suggested');
  });

  // Reject the whole batch, not the offending row: a business-logic item in the selection means
  // the UI offered something it should not have, which is worth surfacing rather than absorbing.
  it('rejects the whole batch when it contains a business-logic item', async () => {
    const { screen, design } = await screenWithDesign();
    const good = await suggested(screen.id, design.id, { badgeNumber: 1 });
    const scoped = await suggested(screen.id, design.id, { badgeNumber: 2, specScope: 'screen' });

    const result = await bulkConfirmAnchors(screen.id, [good.id, scoped.id]);

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/business-logic item/);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: good.id } })).anchorStatus).toBe('suggested');
  });

  it('rejects the whole batch when an id is not on this screen', async () => {
    const { screen, design } = await screenWithDesign();
    const mine = await suggested(screen.id, design.id);
    const other = await screenWithDesign();
    const foreign = await suggested(other.screen.id, other.design.id);

    const result = await bulkConfirmAnchors(screen.id, [mine.id, foreign.id]);

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/not on this screen/);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: mine.id } })).anchorStatus).toBe('suggested');
  });

  it('refuses an approved screen', async () => {
    const { screen, design } = await screenWithDesign();
    const node = await suggested(screen.id, design.id);
    await prisma.screen.update({ where: { id: screen.id }, data: { status: 'approved' } });

    const result = await bulkConfirmAnchors(screen.id, [node.id]);

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/approved/);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: node.id } })).anchorStatus).toBe('suggested');
  });

  it('rejects an empty selection', async () => {
    const { screen } = await screenWithDesign();
    const result = await bulkConfirmAnchors(screen.id, []);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/at least one/);
  });

  // Bounded so an oversized batch fails with a sentence instead of a P2028 write conflict.
  it('rejects a batch over the cap', async () => {
    const { screen } = await screenWithDesign();
    const ids = Array.from({ length: 201 }, (_, i) => `node-${i}`);
    const result = await bulkConfirmAnchors(screen.id, ids);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/at most 200/);
  });

  // Confirming changes how far anchoring has got, not spec content -- and the single-row
  // confirmAnchor writes no revision either.
  it('writes no SpecRevision', async () => {
    const { screen, design } = await screenWithDesign();
    const node = await suggested(screen.id, design.id);

    await bulkConfirmAnchors(screen.id, [node.id]);

    expect(await prisma.specRevision.count({ where: { nodeId: node.id } })).toBe(0);
  });
});

describe('bulkSetSpecItemStatus', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
    actorRef.current = actorFor(await createTestUser({ role: 'editor' }));
  });

  it('moves every row to the target status and records one revision each', async () => {
    const { screen } = await screenWithDesign();
    const nodes = await Promise.all([
      createTestNode(screen.id, { badgeNumber: 1 }),
      createTestNode(screen.id, { badgeNumber: 2 }),
    ]);

    const result = await bulkSetSpecItemStatus(
      screen.id,
      nodes.map((n) => n.id),
      'review',
    );

    expect(result.success).toBe(true);
    const after = await prisma.node.findMany({ where: { id: { in: nodes.map((n) => n.id) } } });
    expect(after.every((n) => n.status === 'review')).toBe(true);
    expect(await prisma.specRevision.count({ where: { nodeId: { in: nodes.map((n) => n.id) } } })).toBe(2);
  });

  // The filter that keeps the history panel readable: a shared selection means already-correct
  // rows ride along on every press.
  it('skips rows already at the target status and writes them no revision', async () => {
    const { screen } = await screenWithDesign();
    const stale = await createTestNode(screen.id, { status: 'draft', badgeNumber: 1 });
    const already = await createTestNode(screen.id, { status: 'review', badgeNumber: 2 });

    const result = await bulkSetSpecItemStatus(screen.id, [stale.id, already.id], 'review');

    expect(result.success).toBe(true);
    expect(await prisma.specRevision.count({ where: { nodeId: stale.id } })).toBe(1);
    expect(await prisma.specRevision.count({ where: { nodeId: already.id } })).toBe(0);
  });

  it('is a no-op when the whole batch is already at the target status', async () => {
    const { screen } = await screenWithDesign();
    const node = await createTestNode(screen.id, { status: 'approved' });

    const result = await bulkSetSpecItemStatus(screen.id, [node.id], 'approved');

    expect(result.success).toBe(true);
    if (result.success) expect(result.data).toEqual([]);
    expect(await prisma.specRevision.count({ where: { nodeId: node.id } })).toBe(0);
  });

  // `status` is the publish gate for a business-logic item, and a person is allowed to open it.
  // assertMayPublishScope only refuses machine writes, so it must stay inert on this path.
  it('lets a person publish a business-logic item', async () => {
    const { screen } = await screenWithDesign();
    const node = await createTestNode(screen.id, { specScope: 'screen', status: 'draft' });

    const result = await bulkSetSpecItemStatus(screen.id, [node.id], 'approved');

    expect(result.success).toBe(true);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: node.id } })).status).toBe('approved');
  });

  it('rejects a status outside the vocabulary', async () => {
    const { screen } = await screenWithDesign();
    const node = await createTestNode(screen.id);

    const result = await bulkSetSpecItemStatus(screen.id, [node.id], 'done' as never);

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/Invalid status/);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: node.id } })).status).toBe('draft');
  });

  it('rejects the whole batch when an id is not on this screen', async () => {
    const { screen } = await screenWithDesign();
    const mine = await createTestNode(screen.id);
    const other = await screenWithDesign();
    const foreign = await createTestNode(other.screen.id);

    const result = await bulkSetSpecItemStatus(screen.id, [mine.id, foreign.id], 'review');

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/not on this screen/);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: mine.id } })).status).toBe('draft');
  });

  it('refuses an approved screen', async () => {
    const { screen } = await screenWithDesign();
    const node = await createTestNode(screen.id);
    await prisma.screen.update({ where: { id: screen.id }, data: { status: 'approved' } });

    const result = await bulkSetSpecItemStatus(screen.id, [node.id], 'review');

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/approved/);
  });

  // A node with no Spec row still needs a coherent snapshot, not a crash.
  it('snapshots a spec-less node with the empty spec defaults', async () => {
    const { screen } = await screenWithDesign();
    const node = await createTestNode(screen.id);

    const result = await bulkSetSpecItemStatus(screen.id, [node.id], 'review');

    expect(result.success).toBe(true);
    const revision = await prisma.specRevision.findFirstOrThrow({ where: { nodeId: node.id } });
    const data = revision.data as unknown as { status: string; spec: { required: boolean; logic: Record<string, string> } };
    expect(data.status).toBe('review');
    expect(data.spec.required).toBe(false);
    // Nothing written in any language, rather than three blank strings claiming the project
    // writes in exactly those three.
    expect(data.spec.logic).toEqual({});
  });

  it('rejects a batch over the cap', async () => {
    const { screen } = await screenWithDesign();
    const ids = Array.from({ length: 201 }, (_, i) => `node-${i}`);
    const result = await bulkSetSpecItemStatus(screen.id, ids, 'review');
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/at most 200/);
  });
});
