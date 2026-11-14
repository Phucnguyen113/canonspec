// `confirmAnchor` is the one anchoring path with no core: it stays in the action file by an
// explicit earlier decision (MCP never calls it -- see spec-items-core.ts's header), so the
// core-level harness cannot reach it. Without this file, deleting its scope guard would leave
// the whole suite green while letting the board's one-click confirm set anchorStatus
// 'confirmed' on a business-logic item -- which then satisfies build-bundle's node filter and
// ships as both an image hotspot and a BL- row in the same export.
//
// requireRole() reads a NextAuth session that has no request context here, so the auth door is
// mocked. That is the only thing stubbed: the action's own body, the transaction, the shared
// guard and the database are all real.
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
const { confirmAnchor, acknowledgeAgentAnchors } = await import('@/lib/actions/spec-items');
const { actorFor, createTestDesign, createTestNode, createTestProject, createTestScreen, createTestUser } = await import(
  '../support/fixtures'
);
const { resetUnitTestDb } = await import('../support/reset-db');

const BBOX = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 };

describe('confirmAnchor', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
    actorRef.current = actorFor(await createTestUser({ role: 'editor' }));
  });

  async function suggestedNode(overrides: { specScope?: string } = {}) {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const design = await createTestDesign(screen.id);
    return createTestNode(screen.id, {
      designId: design.id,
      bbox: BBOX,
      anchorStatus: 'suggested',
      specScope: overrides.specScope,
    });
  }

  it('promotes a suggested anchor on a design item', async () => {
    const node = await suggestedNode();
    const result = await confirmAnchor(node.id);
    expect(result.success).toBe(true);
    const after = await prisma.node.findUniqueOrThrow({ where: { id: node.id } });
    expect(after.anchorStatus).toBe('confirmed');
  });

  // The guard the plan named as its highest risk. A screen-scoped node should never hold a
  // bbox at all, but if one ever does (bad data, a future write path), confirming it must not
  // be the thing that promotes it into the shipped bundle.
  it('refuses a business-logic item and leaves the row untouched', async () => {
    const node = await suggestedNode({ specScope: 'screen' });
    const before = await prisma.node.findUniqueOrThrow({ where: { id: node.id } });

    const result = await confirmAnchor(node.id);

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/business-logic item/);
    const after = await prisma.node.findUniqueOrThrow({ where: { id: node.id } });
    expect(after).toEqual(before);
  });
});

describe('acknowledgeAgentAnchors', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  async function agentNode() {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const design = await createTestDesign(screen.id);
    const node = await createTestNode(screen.id, { designId: design.id, bbox: BBOX, anchorStatus: 'confirmed' });
    await prisma.node.update({ where: { id: node.id }, data: { anchorConfirmedVia: 'agent', anchorReviewNote: 'looks right' } });
    return { screen, node };
  }

  it('marks agent rows human', async () => {
    actorRef.current = actorFor(await createTestUser({ role: 'editor' }));
    const { screen, node } = await agentNode();
    const result = await acknowledgeAgentAnchors(screen.id, [node.id]);
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.map((n) => n.anchorConfirmedVia)).toEqual(['human']);
    const after = await prisma.node.findUniqueOrThrow({ where: { id: node.id } });
    expect(after.anchorConfirmedVia).toBe('human');
    expect(after.anchorReviewNote).toBe('looks right');
  });

  it('reviewer role is refused', async () => {
    actorRef.current = actorFor(await createTestUser({ role: 'reviewer' }));
    const { screen, node } = await agentNode();
    const result = await acknowledgeAgentAnchors(screen.id, [node.id]);
    expect(result.success).toBe(false);
    const after = await prisma.node.findUniqueOrThrow({ where: { id: node.id } });
    expect(after.anchorConfirmedVia).toBe('agent');
  });
});
