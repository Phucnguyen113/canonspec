// SharedSpec core (2026-08-29-shared-spec-reuse, phase 2). Central invariant under test
// throughout: sharedSpecId != null ⟹ Spec.logic == sharedSpec.logic, fanned out on write, never
// resolved on read. Most of what's pinned here is what a fan-out must NOT do: touch Node.status,
// change inline fields (required/min/max/default/formatPlaceholder), or partially apply when any
// consumer screen is approved.
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma, withSharedSpecCoreBypass } from '@/lib/prisma';
import {
  createSharedSpecCore,
  createSharedSpecFromGroupCore,
  deleteSharedSpecCore,
  getSharedSpecConsumersCore,
  linkManyToSharedCore,
  linkSpecToSharedCore,
  listSharedSpecsCore,
  listSharedSpecsWithUsageCore,
  unlinkAllConsumersCore,
  unlinkSpecCore,
  updateSharedSpecCore,
} from '@/lib/spec-write/shared-spec-core';
import {
  actorFor,
  createTestNode,
  createTestProject,
  createTestScreen,
  createTestSharedSpec,
  createTestSpec,
  createTestUser,
  loc,
} from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

async function setup(overrides: { role?: string } = {}) {
  const user = await createTestUser({ role: overrides.role ?? 'editor' });
  const project = await createTestProject();
  return { user, project, actor: actorFor(user) };
}

describe('shared-spec-core', () => {
  beforeEach(resetUnitTestDb);

  describe('createSharedSpecCore', () => {
    it('generates an increasing code per project', async () => {
      const { project, actor } = await setup();
      const first = await createSharedSpecCore(actor, { projectId: project.id, name: 'Timezone rule', logic: loc('a') });
      const second = await createSharedSpecCore(actor, { projectId: project.id, name: 'Date format rule', logic: loc('b') });
      expect(first.success && first.data.sharedSpec.code).toBe('CS-01');
      expect(second.success && second.data.sharedSpec.code).toBe('CS-02');
    });

    it('lets two independent projects both have CS-01', async () => {
      const { actor } = await setup();
      const projectA = await createTestProject();
      const projectB = await createTestProject();
      const a = await createSharedSpecCore(actor, { projectId: projectA.id, name: 'Rule A', logic: loc('a') });
      const b = await createSharedSpecCore(actor, { projectId: projectB.id, name: 'Rule B', logic: loc('b') });
      expect(a.success && a.data.sharedSpec.code).toBe('CS-01');
      expect(b.success && b.data.sharedSpec.code).toBe('CS-01');
    });

    // The reason code generation is max+1 rather than count+1. With count+1 this fails outright
    // ("Could not generate a unique code"): the retry loop recomputes the SAME count, so all 5
    // attempts propose the identical taken code. Deleting a shared spec is rare today only
    // because there is no management UI -- once there is, create-delete-create is routine.
    it('skips a deleted code instead of colliding with the highest one', async () => {
      const { project, actor } = await setup();
      await createSharedSpecCore(actor, { projectId: project.id, name: 'One', logic: loc('a') });
      const second = await createSharedSpecCore(actor, { projectId: project.id, name: 'Two', logic: loc('b') });
      await createSharedSpecCore(actor, { projectId: project.id, name: 'Three', logic: loc('c') });

      const deleted = await deleteSharedSpecCore(actor, (second as { data: { sharedSpec: { id: string } } }).data.sharedSpec.id);
      expect(deleted.success).toBe(true);

      const fourth = await createSharedSpecCore(actor, { projectId: project.id, name: 'Four', logic: loc('d') });
      expect(fourth.success && fourth.data.sharedSpec.code).toBe('CS-04');
    });

    // The accepted limit of deriving the ceiling from live rows rather than a persistent
    // counter: a gap in the MIDDLE is permanent (test above), but deleting the HIGHEST code
    // lowers the ceiling and that one code does come back. Pinned deliberately -- a future
    // reader should see this is the known cost of max+1, not an oversight. Making it truly
    // never-reissue needs per-project persistent state (a counter column or a sequence),
    // which is a schema change this deliberately does not take on.
    it('does reissue the highest code once it is deleted -- the known limit of max+1', async () => {
      const { project, actor } = await setup();
      await createSharedSpecCore(actor, { projectId: project.id, name: 'One', logic: loc('a') });
      const second = await createSharedSpecCore(actor, { projectId: project.id, name: 'Two', logic: loc('b') });
      await deleteSharedSpecCore(actor, (second as { data: { sharedSpec: { id: string } } }).data.sharedSpec.id);

      const third = await createSharedSpecCore(actor, { projectId: project.id, name: 'Three', logic: loc('c') });
      expect(third.success && third.data.sharedSpec.code).toBe('CS-02');
    });

    // The from-a-duplicate-group path shares the code generator, and shared the broken count+1
    // before it. Regression: fixing one call site and forgetting the other leaves the bug in
    // place, just harder to reproduce.
    it('generates a gap-skipping code on the duplicate-group path too', async () => {
      const { project, actor } = await setup();
      await createSharedSpecCore(actor, { projectId: project.id, name: 'One', logic: loc('a') });
      const second = await createSharedSpecCore(actor, { projectId: project.id, name: 'Two', logic: loc('b') });
      await createSharedSpecCore(actor, { projectId: project.id, name: 'Three', logic: loc('c') });
      await deleteSharedSpecCore(actor, (second as { data: { sharedSpec: { id: string } } }).data.sharedSpec.id);

      const screen = await createTestScreen(project.id);
      const node = await createTestNode(screen.id);
      await createTestSpec(node.id, { logic: loc('shared text') });

      const result = await createSharedSpecFromGroupCore(actor, project.id, 'From group', loc('shared text'), [node.id]);
      expect(result.success).toBe(true);
      const created = await prisma.sharedSpec.findFirst({ where: { projectId: project.id, name: 'From group' } });
      expect(created?.code).toBe('CS-04');
    });

    it('gives two concurrent creates in one project distinct codes', async () => {
      const { project, actor } = await setup();
      const [a, b] = await Promise.all([
        createSharedSpecCore(actor, { projectId: project.id, name: 'A', logic: loc('a') }),
        createSharedSpecCore(actor, { projectId: project.id, name: 'B', logic: loc('b') }),
      ]);
      expect(a.success).toBe(true);
      expect(b.success).toBe(true);
      const codes = [a.success && a.data.sharedSpec.code, b.success && b.data.sharedSpec.code].sort();
      expect(codes).toEqual(['CS-01', 'CS-02']);
    });
  });

  describe('linkSpecToSharedCore', () => {
    it('copies logic onto the Spec row and writes a SpecRevision', async () => {
      const { project, actor } = await setup();
      const screen = await createTestScreen(project.id);
      const node = await createTestNode(screen.id);
      const shared = await createTestSharedSpec(project.id, { code: 'CS-01', name: 'Timezone rule', logic: loc('shared text') });

      const result = await linkSpecToSharedCore(actor, node.id, shared.id);
      expect(result.success).toBe(true);
      if (result.success) {
        // The DTO must carry code/name, not just the id -- the editor UI renders this badge
        // ("CS-01 · Timezone rule") straight from the action's response, with no second fetch.
        expect(result.data.spec.sharedSpec).toEqual({ id: shared.id, code: 'CS-01', name: 'Timezone rule' });
      }

      const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
      expect(spec.sharedSpecId).toBe(shared.id);
      expect((spec.logic as { vi: string }).vi).toBe('shared text');

      const revisions = await prisma.specRevision.findMany({ where: { nodeId: node.id } });
      expect(revisions).toHaveLength(1);
    });

    it('links against the CURRENT SharedSpec.logic, not a value read before the call', async () => {
      // Regression guard for a fix where the SharedSpec row was read once, outside the
      // transaction, and that stale value was written into the newly-linked Spec -- silently
      // breaking sharedSpecId != null ⟹ Spec.logic == sharedSpec.logic the moment a concurrent
      // updateSharedSpecCore landed in between. The fix re-reads (and locks) the row inside the
      // transaction; this test at least proves the read isn't a cached/stale value by updating
      // the SharedSpec's logic sequentially before linking.
      const { project, actor } = await setup();
      const screen = await createTestScreen(project.id);
      const node = await createTestNode(screen.id);
      const shared = await createTestSharedSpec(project.id, { logic: loc('version A') });
      await updateSharedSpecCore(actor, shared.id, { logic: loc('version B') });

      const result = await linkSpecToSharedCore(actor, node.id, shared.id);
      expect(result.success).toBe(true);

      const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
      expect((spec.logic as { vi: string }).vi).toBe('version B');
    });

    it('rejects linking to a SharedSpec from a different project', async () => {
      const { project, actor } = await setup();
      const otherProject = await createTestProject();
      const screen = await createTestScreen(project.id);
      const node = await createTestNode(screen.id);
      const shared = await createTestSharedSpec(otherProject.id);

      const result = await linkSpecToSharedCore(actor, node.id, shared.id);
      expect(result.success).toBe(false);
    });

    it('rejects linking when the target screen is approved', async () => {
      const { project, actor } = await setup();
      const screen = await createTestScreen(project.id, { status: 'approved' });
      const node = await createTestNode(screen.id);
      const shared = await createTestSharedSpec(project.id);

      const result = await linkSpecToSharedCore(actor, node.id, shared.id);
      expect(result.success).toBe(false);
    });

    it('links a specScope "screen" (business-logic) node without touching Node.status', async () => {
      const { project, actor } = await setup();
      const screen = await createTestScreen(project.id);
      const node = await createTestNode(screen.id, { specScope: 'screen', status: 'draft' });
      const shared = await createTestSharedSpec(project.id, { logic: loc('business rule') });

      const result = await linkSpecToSharedCore(actor, node.id, shared.id);
      expect(result.success).toBe(true);

      const after = await prisma.node.findUniqueOrThrow({ where: { id: node.id } });
      expect(after.status).toBe('draft');
      expect(after.specScope).toBe('screen');
    });

    // requireIncluded (code review, phase 7): MCP is the only caller that opts in -- curation
    // (the UI) legitimately links excluded nodes, same posture as every other node-targeted
    // core's requireIncluded.
    it('rejects an excluded node when requireIncluded is true', async () => {
      const { project, actor } = await setup();
      const screen = await createTestScreen(project.id);
      const node = await createTestNode(screen.id, { include: false });
      const shared = await createTestSharedSpec(project.id);

      const result = await linkSpecToSharedCore(actor, node.id, shared.id, { requireIncluded: true });
      expect(result.success).toBe(false);

      const spec = await prisma.spec.findUnique({ where: { nodeId: node.id } });
      expect(spec).toBeNull();
    });

    it('links an excluded node when requireIncluded is omitted -- the UI\'s own posture', async () => {
      const { project, actor } = await setup();
      const screen = await createTestScreen(project.id);
      const node = await createTestNode(screen.id, { include: false });
      const shared = await createTestSharedSpec(project.id);

      const result = await linkSpecToSharedCore(actor, node.id, shared.id);
      expect(result.success).toBe(true);
    });
  });

  describe('updateSharedSpecCore', () => {
    it('fans out to every consumer across screens and writes one SpecRevision each', async () => {
      const { project, actor } = await setup();
      const screenA = await createTestScreen(project.id);
      const screenB = await createTestScreen(project.id);
      const nodeA1 = await createTestNode(screenA.id);
      const nodeA2 = await createTestNode(screenA.id);
      const nodeB1 = await createTestNode(screenB.id);
      const shared = await createTestSharedSpec(project.id, { logic: loc('old') });
      await linkSpecToSharedCore(actor, nodeA1.id, shared.id);
      await linkSpecToSharedCore(actor, nodeA2.id, shared.id);
      await linkSpecToSharedCore(actor, nodeB1.id, shared.id);

      const result = await updateSharedSpecCore(actor, shared.id, { logic: loc('new') });
      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.updatedNodeIds.sort()).toEqual([nodeA1.id, nodeA2.id, nodeB1.id].sort());

      for (const node of [nodeA1, nodeA2, nodeB1]) {
        const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
        expect((spec.logic as { vi: string }).vi).toBe('new');
        // one revision from the link + one from the fan-out
        const revisions = await prisma.specRevision.findMany({ where: { nodeId: node.id } });
        expect(revisions).toHaveLength(2);
      }
    });

    // Split from a single "rejects the whole update ... not conditioned on which field changed"
    // case: the approved-screen lock now guards CONTENT only. This half keeps every original
    // assertion -- a logic edit is still rejected wholesale and nothing moves.
    it('rejects a logic edit when one of the consumer screens is approved -- no screen changes', async () => {
      const { project, actor } = await setup();
      const draftScreen = await createTestScreen(project.id, { status: 'draft' });
      const approvedScreen = await createTestScreen(project.id, { status: 'approved' });
      const draftNode = await createTestNode(draftScreen.id);
      const approvedNode = await createTestNode(approvedScreen.id);
      const shared = await createTestSharedSpec(project.id, { logic: loc('old') });
      // Link the approved-screen node directly (bypassing the lock) to seed the fixture --
      // linking itself would also be rejected on an approved screen, so we set it up via a
      // direct write, exactly like existing spec-detail-core tests seed pre-existing state.
      await createTestSpec(draftNode.id, { logic: loc('old') });
      await withSharedSpecCoreBypass(() => prisma.spec.update({ where: { nodeId: draftNode.id }, data: { sharedSpecId: shared.id } }));
      await createTestSpec(approvedNode.id, { logic: loc('old') });
      await withSharedSpecCoreBypass(() => prisma.spec.update({ where: { nodeId: approvedNode.id }, data: { sharedSpecId: shared.id } }));

      const result = await updateSharedSpecCore(actor, shared.id, { logic: loc('new') });
      expect(result.success).toBe(false);

      const draftSpec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: draftNode.id } });
      const approvedSpec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: approvedNode.id } });
      expect((draftSpec.logic as { vi: string }).vi).toBe('old');
      expect((approvedSpec.logic as { vi: string }).vi).toBe('old');
      const sharedAfter = await prisma.sharedSpec.findUniqueOrThrow({ where: { id: shared.id } });
      expect((sharedAfter.logic as { vi: string }).vi).toBe('old');
    });

    // The other half of the split. `name` never reaches SpecBundle -- it is only the label that
    // helps an author pick the right shared spec -- and a patch without `logic` writes no Spec
    // row and no SpecRevision at all. Locking a rename behind an approved screen protected
    // nothing and left a typo unfixable for the life of the project.
    it('accepts a name-only edit even when a consumer screen is approved', async () => {
      const { project, actor } = await setup();
      const approvedScreen = await createTestScreen(project.id, { status: 'approved', name: 'Checkout Review' });
      const node = await createTestNode(approvedScreen.id);
      const shared = await createTestSharedSpec(project.id, { name: 'Tiemzone rule', logic: loc('old') });
      await createTestSpec(node.id, { logic: loc('old') });
      await withSharedSpecCoreBypass(() => prisma.spec.update({ where: { nodeId: node.id }, data: { sharedSpecId: shared.id } }));

      const result = await updateSharedSpecCore(actor, shared.id, { name: 'Timezone rule' });
      expect(result.success).toBe(true);
      if (!result.success) return;

      const sharedAfter = await prisma.sharedSpec.findUniqueOrThrow({ where: { id: shared.id } });
      expect(sharedAfter.name).toBe('Timezone rule');
      // Content untouched on both sides of the link.
      expect((sharedAfter.logic as { vi: string }).vi).toBe('old');
      const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
      expect((spec.logic as { vi: string }).vi).toBe('old');
      // Nothing was written per-node, so nothing is worth telling the caller to re-render --
      // returning the full consumer list here would make callers patch client state that never
      // changed, and would misreport a rename as a content fan-out in any audit that reads it.
      expect(result.data.updatedNodeIds).toEqual([]);
      const revisions = await prisma.specRevision.findMany({ where: { nodeId: node.id } });
      expect(revisions).toHaveLength(0);
    });

    it('rejects a patch carrying both name and logic when a consumer screen is approved -- the name does not slip through', async () => {
      const { project, actor } = await setup();
      const approvedScreen = await createTestScreen(project.id, { status: 'approved' });
      const node = await createTestNode(approvedScreen.id);
      const shared = await createTestSharedSpec(project.id, { name: 'Original name', logic: loc('old') });
      await createTestSpec(node.id, { logic: loc('old') });
      await withSharedSpecCoreBypass(() => prisma.spec.update({ where: { nodeId: node.id }, data: { sharedSpecId: shared.id } }));

      const result = await updateSharedSpecCore(actor, shared.id, { name: 'New name', logic: loc('new') });
      expect(result.success).toBe(false);

      const sharedAfter = await prisma.sharedSpec.findUniqueOrThrow({ where: { id: shared.id } });
      expect(sharedAfter.name).toBe('Original name');
      expect((sharedAfter.logic as { vi: string }).vi).toBe('old');
    });

    it('names the approved screen in the rejection message', async () => {
      const { project, actor } = await setup();
      const approvedScreen = await createTestScreen(project.id, { status: 'approved', name: 'Checkout Review' });
      const node = await createTestNode(approvedScreen.id);
      const shared = await createTestSharedSpec(project.id, { logic: loc('old') });
      await createTestSpec(node.id, { logic: loc('old') });
      await withSharedSpecCoreBypass(() => prisma.spec.update({ where: { nodeId: node.id }, data: { sharedSpecId: shared.id } }));

      const result = await updateSharedSpecCore(actor, shared.id, { logic: loc('new') });
      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toContain('Checkout Review');
    });

    it('has no consumers -- succeeds with no error and no revision', async () => {
      const { project, actor } = await setup();
      const shared = await createTestSharedSpec(project.id, { logic: loc('old') });

      const result = await updateSharedSpecCore(actor, shared.id, { logic: loc('new') });
      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.updatedNodeIds).toHaveLength(0);
    });

    it('fans out to a specScope "screen" node without touching Node.status', async () => {
      const { project, actor } = await setup();
      const screen = await createTestScreen(project.id);
      const node = await createTestNode(screen.id, { specScope: 'screen', status: 'draft' });
      const shared = await createTestSharedSpec(project.id, { logic: loc('old') });
      await linkSpecToSharedCore(actor, node.id, shared.id);

      const result = await updateSharedSpecCore(actor, shared.id, { logic: loc('new') });
      expect(result.success).toBe(true);

      const after = await prisma.node.findUniqueOrThrow({ where: { id: node.id } });
      expect(after.status).toBe('draft');
      const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
      expect((spec.logic as { vi: string }).vi).toBe('new');
    });

    it('writes a POST-update revision snapshot with full Node + Spec fields', async () => {
      const { project, actor } = await setup();
      const screen = await createTestScreen(project.id);
      const node = await createTestNode(screen.id, { itemType: 'Datepicker' });
      const shared = await createTestSharedSpec(project.id, { logic: loc('old') });
      await linkSpecToSharedCore(actor, node.id, shared.id);
      await prisma.spec.update({ where: { nodeId: node.id }, data: { required: true, min: '0', max: '10' } });

      await updateSharedSpecCore(actor, shared.id, { logic: loc('new') });

      const revisions = await prisma.specRevision.findMany({ where: { nodeId: node.id }, orderBy: { createdAt: 'asc' } });
      const latest = revisions[revisions.length - 1].data as {
        itemType: string;
        spec: { logic: { vi: string }; required: boolean; min: string | null; max: string | null };
      };
      expect(latest.itemType).toBe('Datepicker');
      expect(latest.spec.logic.vi).toBe('new'); // POST-update value, not the pre-update 'old'
      expect(latest.spec.required).toBe(true);
      expect(latest.spec.min).toBe('0');
      expect(latest.spec.max).toBe('10');
    });

    it('runs two concurrent fan-outs over overlapping screens without deadlocking', async () => {
      const { project, actor } = await setup();
      const screen1 = await createTestScreen(project.id);
      const screen2 = await createTestScreen(project.id);
      const sharedA = await createTestSharedSpec(project.id, { logic: loc('a-old') });
      const sharedB = await createTestSharedSpec(project.id, { logic: loc('b-old') });
      // A's consumers: screen1 then screen2. B's consumers: screen2 then screen1 (opposite
      // Node-creation order) -- if lock order followed consumer-discovery order instead of a
      // sorted screenId order, these two updates would lock in opposite order and deadlock.
      const nodeA1 = await createTestNode(screen1.id);
      const nodeA2 = await createTestNode(screen2.id);
      const nodeB1 = await createTestNode(screen2.id);
      const nodeB2 = await createTestNode(screen1.id);
      await linkSpecToSharedCore(actor, nodeA1.id, sharedA.id);
      await linkSpecToSharedCore(actor, nodeA2.id, sharedA.id);
      await linkSpecToSharedCore(actor, nodeB1.id, sharedB.id);
      await linkSpecToSharedCore(actor, nodeB2.id, sharedB.id);

      const [resultA, resultB] = await Promise.all([
        updateSharedSpecCore(actor, sharedA.id, { logic: loc('a-new') }),
        updateSharedSpecCore(actor, sharedB.id, { logic: loc('b-new') }),
      ]);

      expect(resultA.success).toBe(true);
      expect(resultB.success).toBe(true);
    });

    // expectedSharedSpecVersion (Phase 7, MCP write tools) -- a separate optimistic-lock axis
    // from expectedFingerprint (see the option's own doc comment). The UI action never passes
    // one; these tests exercise the core directly the way an MCP tool would.
    it('accepts the update when expectedSharedSpecVersion matches the current SharedSpec.updatedAt', async () => {
      const { project, actor } = await setup();
      const shared = await createTestSharedSpec(project.id, { logic: loc('old') });

      const result = await updateSharedSpecCore(actor, shared.id, { logic: loc('new') }, { expectedSharedSpecVersion: shared.updatedAt.toISOString() });
      expect(result.success).toBe(true);
    });

    it('rejects the update when expectedSharedSpecVersion is stale -- no field changes', async () => {
      const { project, actor } = await setup();
      const shared = await createTestSharedSpec(project.id, { logic: loc('old') });
      // Advance the real version first (updatedAt changes), then try to update using the
      // ORIGINAL (now-stale) version.
      await updateSharedSpecCore(actor, shared.id, { name: 'renamed once' });
      const staleVersion = shared.updatedAt.toISOString();

      const result = await updateSharedSpecCore(actor, shared.id, { logic: loc('new') }, { expectedSharedSpecVersion: staleVersion });
      expect(result.success).toBe(false);

      const after = await prisma.sharedSpec.findUniqueOrThrow({ where: { id: shared.id } });
      expect((after.logic as { vi: string }).vi).toBe('old'); // rejected before the write
    });

    it('rejects an unknown sharedSpecId when expectedSharedSpecVersion is passed', async () => {
      const { actor } = await setup();
      const result = await updateSharedSpecCore(actor, 'nonexistent-id', { logic: loc('new') }, { expectedSharedSpecVersion: new Date().toISOString() });
      expect(result.success).toBe(false);
    });
  });

  describe('unlinkSpecCore', () => {
    it('keeps Spec.logic unchanged, nulls sharedSpecId, and writes no SpecRevision', async () => {
      const { project, actor } = await setup();
      const screen = await createTestScreen(project.id);
      const node = await createTestNode(screen.id);
      const shared = await createTestSharedSpec(project.id, { logic: loc('shared text') });
      await linkSpecToSharedCore(actor, node.id, shared.id);
      const revisionsBefore = await prisma.specRevision.count({ where: { nodeId: node.id } });

      const result = await unlinkSpecCore(actor, node.id);
      expect(result.success).toBe(true);

      const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
      expect(spec.sharedSpecId).toBeNull();
      expect((spec.logic as { vi: string }).vi).toBe('shared text');
      const revisionsAfter = await prisma.specRevision.count({ where: { nodeId: node.id } });
      expect(revisionsAfter).toBe(revisionsBefore);
    });

    it('rejects unlinking on an approved screen', async () => {
      const { project, actor } = await setup();
      const screen = await createTestScreen(project.id);
      const node = await createTestNode(screen.id);
      const shared = await createTestSharedSpec(project.id);
      await linkSpecToSharedCore(actor, node.id, shared.id);
      await prisma.screen.update({ where: { id: screen.id }, data: { status: 'approved' } });

      const result = await unlinkSpecCore(actor, node.id);
      expect(result.success).toBe(false);

      const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
      expect(spec.sharedSpecId).toBe(shared.id);
    });
  });

  describe('deleteSharedSpecCore', () => {
    it('rejects deleting while a consumer remains linked, naming the count', async () => {
      const { project, actor } = await setup();
      const screen = await createTestScreen(project.id);
      const node = await createTestNode(screen.id);
      const shared = await createTestSharedSpec(project.id);
      await linkSpecToSharedCore(actor, node.id, shared.id);

      const result = await deleteSharedSpecCore(actor, shared.id);
      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toMatch(/1/);

      const stillThere = await prisma.sharedSpec.findUnique({ where: { id: shared.id } });
      expect(stillThere).not.toBeNull();
    });

    it('deletes once every consumer has been unlinked', async () => {
      const { project, actor } = await setup();
      const screen = await createTestScreen(project.id);
      const node = await createTestNode(screen.id);
      const shared = await createTestSharedSpec(project.id);
      await linkSpecToSharedCore(actor, node.id, shared.id);
      await unlinkSpecCore(actor, node.id);

      const result = await deleteSharedSpecCore(actor, shared.id);
      expect(result.success).toBe(true);

      const gone = await prisma.sharedSpec.findUnique({ where: { id: shared.id } });
      expect(gone).toBeNull();
    });
  });

  describe('listSharedSpecsCore', () => {
    it('lists a project\'s shared specs ordered by code, never another project\'s', async () => {
      const { project, actor } = await setup();
      const otherProject = await createTestProject();
      await createSharedSpecCore(actor, { projectId: project.id, name: 'B rule', logic: loc('b') });
      await createSharedSpecCore(actor, { projectId: project.id, name: 'A rule', logic: loc('a') });
      await createSharedSpecCore(actor, { projectId: otherProject.id, name: 'Other', logic: loc('x') });

      const result = await listSharedSpecsCore(project.id);
      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.sharedSpecs.map((s) => s.code)).toEqual(['CS-01', 'CS-02']);
      expect(result.data.sharedSpecs.every((s) => s.name !== 'Other')).toBe(true);
    });

    // Same string-column trap as the listSharedSpecsWithUsageCore case below: a SQL ORDER BY on
    // `code` puts CS-100 BEFORE CS-99, which the picker and MCP's list_shared_specs both surface.
    // Seeded directly -- reaching 100 through the real create path would mean 100 round trips.
    it('orders CS-100 after CS-99, not before it', async () => {
      const { project } = await setup();
      for (const code of ['CS-09', 'CS-99', 'CS-100']) {
        await prisma.sharedSpec.create({
          data: { projectId: project.id, code, name: code, logic: loc('x') as unknown as object },
        });
      }

      const result = await listSharedSpecsCore(project.id);
      expect(result.success && result.data.sharedSpecs.map((s) => s.code)).toEqual(['CS-09', 'CS-99', 'CS-100']);
    });

    it('returns an empty list for a project with none', async () => {
      const { project } = await setup();
      const result = await listSharedSpecsCore(project.id);
      expect(result.success).toBe(true);
      if (result.success) expect(result.data.sharedSpecs).toHaveLength(0);
    });
  });

  // The management screen's list query (2026-09-03 shared-spec management screen). Separate
  // from listSharedSpecsCore rather than replacing it: the editor's picker and MCP's
  // list_shared_specs both depend on that one's shape, and neither needs usage counts.
  describe('listSharedSpecsWithUsageCore', () => {
    it('counts consumer items, distinct screens, and approved screens per shared spec', async () => {
      const { project } = await setup();
      const draftScreen = await createTestScreen(project.id, { status: 'draft' });
      const approvedScreen = await createTestScreen(project.id, { status: 'approved' });
      const shared = await createTestSharedSpec(project.id, { name: 'Timezone rule', logic: loc('rule') });

      // Two consumers on ONE draft screen plus one on an approved screen: 3 items, 2 screens,
      // 1 approved. The two-on-one-screen case is the whole reason screenCount cannot be
      // derived from itemCount.
      for (const screen of [draftScreen, draftScreen, approvedScreen]) {
        const node = await createTestNode(screen.id);
        await createTestSpec(node.id, { logic: loc('rule') });
        await withSharedSpecCoreBypass(() => prisma.spec.update({ where: { nodeId: node.id }, data: { sharedSpecId: shared.id } }));
      }

      const result = await listSharedSpecsWithUsageCore(project.id);
      expect(result.success).toBe(true);
      if (!result.success) return;
      const row = result.data.sharedSpecs.find((r) => r.id === shared.id);
      expect(row).toBeDefined();
      expect(row?.itemCount).toBe(3);
      expect(row?.screenCount).toBe(2);
      expect(row?.approvedScreenCount).toBe(1);
      expect(row?.name).toBe('Timezone rule');
    });

    it('reports all three counts as zero for a shared spec nobody uses', async () => {
      const { project } = await setup();
      const shared = await createTestSharedSpec(project.id, { name: 'Unused rule' });

      const result = await listSharedSpecsWithUsageCore(project.id);
      expect(result.success).toBe(true);
      if (!result.success) return;
      const row = result.data.sharedSpecs.find((r) => r.id === shared.id);
      expect(row).toMatchObject({ itemCount: 0, screenCount: 0, approvedScreenCount: 0 });
    });

    it('never counts another project\'s consumers, and never lists another project\'s shared specs', async () => {
      const { project } = await setup();
      const other = await createTestProject();
      const otherScreen = await createTestScreen(other.id);
      const otherShared = await createTestSharedSpec(other.id);
      const otherNode = await createTestNode(otherScreen.id);
      await createTestSpec(otherNode.id, { logic: loc('x') });
      await withSharedSpecCoreBypass(() => prisma.spec.update({ where: { nodeId: otherNode.id }, data: { sharedSpecId: otherShared.id } }));
      const mine = await createTestSharedSpec(project.id);

      const result = await listSharedSpecsWithUsageCore(project.id);
      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.sharedSpecs.map((r) => r.id)).toEqual([mine.id]);
      expect(result.data.sharedSpecs[0]).toMatchObject({ itemCount: 0, screenCount: 0 });
    });

    it('orders by code ascending, matching the picker', async () => {
      const { project, actor } = await setup();
      await createSharedSpecCore(actor, { projectId: project.id, name: 'First', logic: loc('a') });
      await createSharedSpecCore(actor, { projectId: project.id, name: 'Second', logic: loc('b') });

      const result = await listSharedSpecsWithUsageCore(project.id);
      expect(result.success && result.data.sharedSpecs.map((r) => r.code)).toEqual(['CS-01', 'CS-02']);
    });

    // `code` is a string column, so a SQL ORDER BY puts CS-100 BEFORE CS-99 -- the exact trap
    // nextSharedSpecCode avoids when reading the ceiling, and it applies just as much when
    // presenting the list. Seeded directly: reaching 100 through the real create path would
    // mean 100 round trips for one ordering assertion.
    it('orders CS-100 after CS-99, not before it', async () => {
      const { project } = await setup();
      for (const code of ['CS-09', 'CS-99', 'CS-100']) {
        await prisma.sharedSpec.create({
          data: { projectId: project.id, code, name: code, logic: loc('x') as unknown as object },
        });
      }

      const result = await listSharedSpecsWithUsageCore(project.id);
      expect(result.success && result.data.sharedSpecs.map((r) => r.code)).toEqual(['CS-09', 'CS-99', 'CS-100']);
    });

    it('returns an empty list for a project with no shared specs', async () => {
      const { project } = await setup();
      const result = await listSharedSpecsWithUsageCore(project.id);
      expect(result.success && result.data.sharedSpecs).toEqual([]);
    });
  });

  describe('getSharedSpecConsumersCore', () => {
    it('counts nodes and lists distinct screens, including a screen\'s current status', async () => {
      const { project, actor } = await setup();
      const screenA = await createTestScreen(project.id, { status: 'draft' });
      const screenB = await createTestScreen(project.id, { status: 'approved', name: 'Checkout Review' });
      const nodeA1 = await createTestNode(screenA.id);
      const nodeA2 = await createTestNode(screenA.id);
      const nodeB1 = await createTestNode(screenB.id);
      const shared = await createTestSharedSpec(project.id);
      await linkSpecToSharedCore(actor, nodeA1.id, shared.id);
      await linkSpecToSharedCore(actor, nodeA2.id, shared.id);
      await withSharedSpecCoreBypass(() =>
        prisma.spec.create({ data: { nodeId: nodeB1.id, logic: loc('shared text'), sharedSpecId: shared.id } }),
      );

      const result = await getSharedSpecConsumersCore(shared.id);
      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.nodeCount).toBe(3);
      expect(result.data.screens).toHaveLength(2);
      const draftScreen = result.data.screens.find((s) => s.id === screenA.id);
      const approvedScreen = result.data.screens.find((s) => s.id === screenB.id);
      // Per-screen nodeCount, not just a total -- this is what lets the "unlink all" preview
      // say how many nodes will unlink vs. how many are stuck behind an approved screen.
      expect(draftScreen).toMatchObject({ status: 'draft', nodeCount: 2 });
      expect(approvedScreen).toMatchObject({ name: 'Checkout Review', status: 'approved', nodeCount: 1 });
    });

    it('returns zero consumers for a fresh SharedSpec', async () => {
      const { project } = await setup();
      const shared = await createTestSharedSpec(project.id);
      const result = await getSharedSpecConsumersCore(shared.id);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.nodeCount).toBe(0);
        expect(result.data.screens).toHaveLength(0);
      }
    });
  });

  describe('unlinkAllConsumersCore', () => {
    it('unlinks every consumer on draft screens, keeping text, and reports zero blocked', async () => {
      const { project, actor } = await setup();
      const screen = await createTestScreen(project.id);
      const node1 = await createTestNode(screen.id);
      const node2 = await createTestNode(screen.id);
      const shared = await createTestSharedSpec(project.id, { logic: loc('shared text') });
      await linkSpecToSharedCore(actor, node1.id, shared.id);
      await linkSpecToSharedCore(actor, node2.id, shared.id);

      const result = await unlinkAllConsumersCore(actor, shared.id);
      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.unlinkedNodeIds.sort()).toEqual([node1.id, node2.id].sort());
      expect(result.data.blockedScreens).toHaveLength(0);

      for (const nodeId of [node1.id, node2.id]) {
        const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId } });
        expect(spec.sharedSpecId).toBeNull();
        expect((spec.logic as { vi: string }).vi).toBe('shared text');
      }
      const consumersAfter = await getSharedSpecConsumersCore(shared.id);
      expect(consumersAfter.success && consumersAfter.data.nodeCount).toBe(0);
    });

    it('unlinks draft consumers but names the approved screen it could not touch', async () => {
      const { project, actor } = await setup();
      const draftScreen = await createTestScreen(project.id, { status: 'draft' });
      const approvedScreen = await createTestScreen(project.id, { status: 'approved', name: 'Locked Screen' });
      const draftNode = await createTestNode(draftScreen.id);
      const approvedNode = await createTestNode(approvedScreen.id);
      const shared = await createTestSharedSpec(project.id, { logic: loc('shared text') });
      await linkSpecToSharedCore(actor, draftNode.id, shared.id);
      await withSharedSpecCoreBypass(() =>
        prisma.spec.create({ data: { nodeId: approvedNode.id, logic: loc('shared text'), sharedSpecId: shared.id } }),
      );

      const result = await unlinkAllConsumersCore(actor, shared.id);
      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.unlinkedNodeIds).toEqual([draftNode.id]);
      expect(result.data.blockedScreens).toEqual([{ id: approvedScreen.id, name: 'Locked Screen' }]);

      const approvedSpec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: approvedNode.id } });
      expect(approvedSpec.sharedSpecId).toBe(shared.id); // untouched
    });

    it('is a no-op success when there are no consumers', async () => {
      const { project, actor } = await setup();
      const shared = await createTestSharedSpec(project.id);
      const result = await unlinkAllConsumersCore(actor, shared.id);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.unlinkedNodeIds).toHaveLength(0);
        expect(result.data.blockedScreens).toHaveLength(0);
      }
    });
  });

  // Phase 6 (duplicate-detection panel): both bulk actions fan out over MULTIPLE not-yet-linked
  // nodes in one transaction -- the "no partial state" requirement (a group half-linked when a
  // later node's screen turns out approved) is exactly what these two cover.
  describe('createSharedSpecFromGroupCore', () => {
    it('creates a SharedSpec and links every node in the group, one revision each', async () => {
      const { project, actor } = await setup();
      const screenA = await createTestScreen(project.id);
      const screenB = await createTestScreen(project.id);
      const nodeA = await createTestNode(screenA.id);
      const nodeB = await createTestNode(screenB.id);
      await createTestSpec(nodeA.id, { logic: loc('dup rule') });
      await createTestSpec(nodeB.id, { logic: loc('dup rule') });

      const result = await createSharedSpecFromGroupCore(actor, project.id, 'Dup rule', loc('dup rule'), [nodeA.id, nodeB.id]);
      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.sharedSpec.code).toBe('CS-01');
      expect(result.data.linkedNodeIds.sort()).toEqual([nodeA.id, nodeB.id].sort());

      for (const nodeId of [nodeA.id, nodeB.id]) {
        const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId } });
        expect(spec.sharedSpecId).toBe(result.data.sharedSpec.id);
        const revisions = await prisma.specRevision.findMany({ where: { nodeId } });
        expect(revisions).toHaveLength(1);
      }
    });

    it('rejects the whole batch when any node\'s screen is approved -- no node gets linked, no SharedSpec created', async () => {
      const { project, actor } = await setup();
      const draftScreen = await createTestScreen(project.id, { status: 'draft' });
      const approvedScreen = await createTestScreen(project.id, { status: 'approved' });
      const draftNode = await createTestNode(draftScreen.id);
      const approvedNode = await createTestNode(approvedScreen.id);
      await createTestSpec(draftNode.id, { logic: loc('dup rule') });
      await createTestSpec(approvedNode.id, { logic: loc('dup rule') });

      const result = await createSharedSpecFromGroupCore(actor, project.id, 'Dup rule', loc('dup rule'), [draftNode.id, approvedNode.id]);
      expect(result.success).toBe(false);

      const draftSpec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: draftNode.id } });
      expect(draftSpec.sharedSpecId).toBeNull();
      const created = await prisma.sharedSpec.findMany({ where: { projectId: project.id } });
      expect(created).toHaveLength(0);
    });

    it('succeeds when the group\'s logic is only PARTIALLY translated -- real duplicate groups routinely are', async () => {
      // Regression guard: find-duplicates.ts groups by isEmptyLoc (blank in ALL 3 languages),
      // not full-language completeness -- a group like this one (en behind on translation) is
      // exactly what it surfaces from real data. Requiring createSharedSpecCore's stricter
      // "all 3 present" bar here would make every such group ungroupable from this panel, which
      // has no per-language text editor to fix it with -- only a name field.
      const { project, actor } = await setup();
      const screen = await createTestScreen(project.id);
      const nodeA = await createTestNode(screen.id);
      const nodeB = await createTestNode(screen.id);
      const partialLogic = { vi: 'quy tắc', en: '', ja: 'ルール' };
      await createTestSpec(nodeA.id, { logic: partialLogic });
      await createTestSpec(nodeB.id, { logic: partialLogic });

      const result = await createSharedSpecFromGroupCore(actor, project.id, 'Partial rule', partialLogic, [nodeA.id, nodeB.id]);
      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.linkedNodeIds.sort()).toEqual([nodeA.id, nodeB.id].sort());
    });

    it('rejects when the given logic is empty in all 3 languages', async () => {
      const { project, actor } = await setup();
      const screen = await createTestScreen(project.id);
      const node = await createTestNode(screen.id);
      await createTestSpec(node.id, { logic: { vi: '', en: '', ja: '' } });

      const result = await createSharedSpecFromGroupCore(actor, project.id, 'Empty rule', { vi: '', en: '', ja: '' }, [node.id]);
      expect(result.success).toBe(false);
    });

    it('rejects a node that belongs to a different project', async () => {
      const { project, actor } = await setup();
      const otherProject = await createTestProject();
      const otherScreen = await createTestScreen(otherProject.id);
      const ownScreen = await createTestScreen(project.id);
      const ownNode = await createTestNode(ownScreen.id);
      const otherNode = await createTestNode(otherScreen.id);
      await createTestSpec(ownNode.id, { logic: loc('x') });
      await createTestSpec(otherNode.id, { logic: loc('x') });

      const result = await createSharedSpecFromGroupCore(actor, project.id, 'Rule', loc('x'), [ownNode.id, otherNode.id]);
      expect(result.success).toBe(false);
      const created = await prisma.sharedSpec.findMany({ where: { projectId: project.id } });
      expect(created).toHaveLength(0);
    });
  });

  describe('linkManyToSharedCore', () => {
    it('links every node to the existing SharedSpec, copying its current logic, one revision each', async () => {
      const { project, actor } = await setup();
      const screenA = await createTestScreen(project.id);
      const screenB = await createTestScreen(project.id);
      const nodeA = await createTestNode(screenA.id);
      const nodeB = await createTestNode(screenB.id);
      const shared = await createTestSharedSpec(project.id, { logic: loc('shared text') });

      const result = await linkManyToSharedCore(actor, project.id, shared.id, [nodeA.id, nodeB.id]);
      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.linkedNodeIds.sort()).toEqual([nodeA.id, nodeB.id].sort());

      for (const nodeId of [nodeA.id, nodeB.id]) {
        const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId } });
        expect(spec.sharedSpecId).toBe(shared.id);
        expect((spec.logic as { vi: string }).vi).toBe('shared text');
        const revisions = await prisma.specRevision.findMany({ where: { nodeId } });
        expect(revisions).toHaveLength(1);
      }
    });

    it('rejects the whole batch when any node\'s screen is approved -- no node gets linked', async () => {
      const { project, actor } = await setup();
      const draftScreen = await createTestScreen(project.id, { status: 'draft' });
      const approvedScreen = await createTestScreen(project.id, { status: 'approved' });
      const draftNode = await createTestNode(draftScreen.id);
      const approvedNode = await createTestNode(approvedScreen.id);
      const shared = await createTestSharedSpec(project.id, { logic: loc('shared text') });

      const result = await linkManyToSharedCore(actor, project.id, shared.id, [draftNode.id, approvedNode.id]);
      expect(result.success).toBe(false);

      const draftSpec = await prisma.spec.findUnique({ where: { nodeId: draftNode.id } });
      expect(draftSpec).toBeNull(); // never even created
    });

    it('rejects linking to a SharedSpec from a different project', async () => {
      const { project, actor } = await setup();
      const otherProject = await createTestProject();
      const screen = await createTestScreen(project.id);
      const node = await createTestNode(screen.id);
      const shared = await createTestSharedSpec(otherProject.id);

      const result = await linkManyToSharedCore(actor, project.id, shared.id, [node.id]);
      expect(result.success).toBe(false);
    });

    it('links against the CURRENT SharedSpec.logic, not a value read before the call', async () => {
      const { project, actor } = await setup();
      const screen = await createTestScreen(project.id);
      const node = await createTestNode(screen.id);
      const shared = await createTestSharedSpec(project.id, { logic: loc('version A') });
      await updateSharedSpecCore(actor, shared.id, { logic: loc('version B') });

      const result = await linkManyToSharedCore(actor, project.id, shared.id, [node.id]);
      expect(result.success).toBe(true);

      const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
      expect((spec.logic as { vi: string }).vi).toBe('version B');
    });

    it('runs two concurrent bulk-links over overlapping screens without deadlocking', async () => {
      const { project, actor } = await setup();
      const screen1 = await createTestScreen(project.id);
      const screen2 = await createTestScreen(project.id);
      const sharedA = await createTestSharedSpec(project.id, { logic: loc('a') });
      const sharedB = await createTestSharedSpec(project.id, { logic: loc('b') });
      const nodeA1 = await createTestNode(screen1.id);
      const nodeA2 = await createTestNode(screen2.id);
      const nodeB1 = await createTestNode(screen2.id);
      const nodeB2 = await createTestNode(screen1.id);

      const [resultA, resultB] = await Promise.all([
        linkManyToSharedCore(actor, project.id, sharedA.id, [nodeA1.id, nodeA2.id]),
        linkManyToSharedCore(actor, project.id, sharedB.id, [nodeB1.id, nodeB2.id]),
      ]);

      expect(resultA.success).toBe(true);
      expect(resultB.success).toBe(true);
    });
  });
});

describe('a language the project no longer configures', () => {
  beforeEach(resetUnitTestDb);

  it('survives an update to the shared spec', async () => {
    // The dialog happens to seed its state from the full stored map, so this holds through the
    // UI by accident. MCP does not go through the dialog at all, and a component is the wrong
    // place for the thing standing between a project and its own content.
    const { actor, project } = await setup();
    const projectId = project.id;
    const created = await createSharedSpecCore(actor, {
      projectId,
      name: 'CS rule',
      logic: { vi: 'Bấm để gửi', ja: '押して送信' },
    });
    expect(created.success).toBe(true);
    const sharedSpecId = created.success ? created.data.sharedSpec.id : '';

    const updated = await updateSharedSpecCore(actor, sharedSpecId, { logic: { vi: 'Bấm để gửi lại' } });
    expect(updated.success).toBe(true);

    const row = await prisma.sharedSpec.findUniqueOrThrow({ where: { id: sharedSpecId } });
    expect(row.logic).toEqual({ vi: 'Bấm để gửi lại', ja: '押して送信' });
  });
});

describe('linking over a translation the shared spec does not have', () => {
  beforeEach(resetUnitTestDb);

  it('leaves the overwritten text readable in the history', async () => {
    // The picker warns that linking deletes the difference AND that the old content stays in
    // the history. The first half is enforced by the fan-out; this is the second half, which is
    // the part that makes the warning honest rather than just alarming.
    const { actor, project } = await setup();
    const screen = await createTestScreen(project.id);
    const node = await createTestNode(screen.id, { itemName: { vi: 'Nút gửi' } });
    const { saveSpecDetailCore } = await import('@/lib/spec-write/spec-detail-core');
    const written = await saveSpecDetailCore(actor, node.id, {
      spec: { required: false, logic: { vi: 'Bấm để gửi', ja: '押して送信' } },
    });
    expect(written.success).toBe(true);

    const created = await createSharedSpecCore(actor, { projectId: project.id, name: 'CS rule', logic: { vi: 'Quy tắc chung' } });
    const sharedSpecId = created.success ? created.data.sharedSpec.id : '';
    const linked = await linkSpecToSharedCore(actor, node.id, sharedSpecId);
    expect(linked.success).toBe(true);

    const live = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
    expect(live.logic).toEqual({ vi: 'Quy tắc chung' });

    const revisions = await prisma.specRevision.findMany({ where: { nodeId: node.id }, orderBy: { createdAt: 'asc' } });
    const everRecorded = revisions.map((r) => (r.data as { spec?: { logic?: Record<string, string> } }).spec?.logic?.ja);
    expect(everRecorded).toContain('押して送信');
  });
});
