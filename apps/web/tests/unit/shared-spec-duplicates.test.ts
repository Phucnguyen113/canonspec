// find-duplicates.ts (Phase 6, 2026-08-29-shared-spec-reuse). Read-only: this module never
// writes anything -- it only surfaces candidates for the panel's bulk-link actions (tested
// separately in spec-write/shared-spec-core.test.ts).
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma, withSharedSpecCoreBypass } from '@/lib/prisma';
import { findDuplicateSpecs } from '@/lib/shared-spec/find-duplicates';
import {
  createTestNode,
  createTestProject,
  createTestScreen,
  createTestSharedSpec,
  createTestSpec,
  loc,
} from './support/fixtures';
import { resetUnitTestDb } from './support/reset-db';

async function setup() {
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  return { project, screen };
}

describe('findDuplicateSpecs', () => {
  beforeEach(resetUnitTestDb);

  describe('content groups', () => {
    it('groups specs whose logic is identical after normalization, whitespace and all', async () => {
      const { project, screen } = await setup();
      const nodeA = await createTestNode(screen.id);
      const nodeB = await createTestNode(screen.id);
      await createTestSpec(nodeA.id, { logic: loc('Must be a valid  email') });
      await createTestSpec(nodeB.id, { logic: { vi: ' Must be a valid email ', en: ' Must be a valid email ', ja: ' Must be a valid email ' } });

      const result = await findDuplicateSpecs(project.id);
      expect(result.contentGroups).toHaveLength(1);
      expect(result.contentGroups[0].members.map((m) => m.nodeId).sort()).toEqual([nodeA.id, nodeB.id].sort());
    });

    // Without the badge a group of two items on one screen reads "Screen A, Screen A" -- the
    // panel's chips have to say which item each one is, and link to it.
    it('carries each member’s badge number so the panel can name and link the item', async () => {
      const { project, screen } = await setup();
      const nodeA = await createTestNode(screen.id, { badgeNumber: 4 });
      const nodeB = await createTestNode(screen.id, { badgeNumber: 11 });
      await createTestSpec(nodeA.id, { logic: loc('Close the popup') });
      await createTestSpec(nodeB.id, { logic: loc('Close the popup') });

      const result = await findDuplicateSpecs(project.id);
      const badges = Object.fromEntries(result.contentGroups[0].members.map((m) => [m.nodeId, m.badgeNumber]));
      expect(badges).toEqual({ [nodeA.id]: 4, [nodeB.id]: 11 });
    });

    it('does not group a spec with only one member', async () => {
      const { project, screen } = await setup();
      const node = await createTestNode(screen.id);
      await createTestSpec(node.id, { logic: loc('unique rule') });

      const result = await findDuplicateSpecs(project.id);
      expect(result.contentGroups).toHaveLength(0);
    });

    it('excludes specs already linked to a SharedSpec', async () => {
      const { project, screen } = await setup();
      const nodeA = await createTestNode(screen.id);
      const nodeB = await createTestNode(screen.id);
      await createTestSpec(nodeA.id, { logic: loc('dup rule') });
      const shared = await createTestSharedSpec(project.id, { logic: loc('dup rule') });
      await createTestSpec(nodeB.id, { logic: loc('dup rule') });
      await withSharedSpecCoreBypass(() => prisma.spec.update({ where: { nodeId: nodeB.id }, data: { sharedSpecId: shared.id } }));

      const result = await findDuplicateSpecs(project.id);
      // nodeB is linked -- with it excluded, only one unlinked member remains, so no group at all.
      expect(result.contentGroups).toHaveLength(0);
    });

    it('excludes a group whose logic is empty in all 3 languages', async () => {
      const { project, screen } = await setup();
      const nodeA = await createTestNode(screen.id);
      const nodeB = await createTestNode(screen.id);
      await createTestSpec(nodeA.id, { logic: { vi: '', en: '  ', ja: '' } });
      await createTestSpec(nodeB.id, { logic: { vi: '', en: '', ja: '\n' } });

      const result = await findDuplicateSpecs(project.id);
      expect(result.contentGroups).toHaveLength(0);
    });

    it('never groups across projects', async () => {
      const { project, screen } = await setup();
      const otherProject = await createTestProject();
      const otherScreen = await createTestScreen(otherProject.id);
      const nodeA = await createTestNode(screen.id);
      const nodeB = await createTestNode(otherScreen.id);
      await createTestSpec(nodeA.id, { logic: loc('same text') });
      await createTestSpec(nodeB.id, { logic: loc('same text') });

      const result = await findDuplicateSpecs(project.id);
      expect(result.contentGroups).toHaveLength(0);
    });

    it('includes a specScope "screen" item in a mixed group alongside a normal node', async () => {
      const { project, screen } = await setup();
      const normalNode = await createTestNode(screen.id);
      const businessNode = await createTestNode(screen.id, { specScope: 'screen' });
      await createTestSpec(normalNode.id, { logic: loc('shared business rule') });
      await createTestSpec(businessNode.id, { logic: loc('shared business rule') });

      const result = await findDuplicateSpecs(project.id);
      expect(result.contentGroups).toHaveLength(1);
      expect(result.contentGroups[0].members.map((m) => m.nodeId).sort()).toEqual([normalNode.id, businessNode.id].sort());
    });

    it('sorts groups by size descending', async () => {
      const { project, screen } = await setup();
      const [a1, a2, a3, b1, b2] = await Promise.all([
        createTestNode(screen.id),
        createTestNode(screen.id),
        createTestNode(screen.id),
        createTestNode(screen.id),
        createTestNode(screen.id),
      ]);
      await createTestSpec(b1.id, { logic: loc('pair rule') });
      await createTestSpec(b2.id, { logic: loc('pair rule') });
      await createTestSpec(a1.id, { logic: loc('trio rule') });
      await createTestSpec(a2.id, { logic: loc('trio rule') });
      await createTestSpec(a3.id, { logic: loc('trio rule') });

      const result = await findDuplicateSpecs(project.id);
      expect(result.contentGroups.map((g) => g.members.length)).toEqual([3, 2]);
    });
  });

  describe('figmaComponentId suggestions', () => {
    it('suggests linking the unlinked siblings once one sibling is already linked', async () => {
      const { project, screen } = await setup();
      const linkedNode = await createTestNode(screen.id, { figmaComponentId: 'comp-1' });
      const unlinkedNode = await createTestNode(screen.id, { figmaComponentId: 'comp-1' });
      const shared = await createTestSharedSpec(project.id, { code: 'CS-03', name: 'Comp rule', logic: loc('comp rule text') });
      await createTestSpec(linkedNode.id, { logic: loc('comp rule text') });
      await withSharedSpecCoreBypass(() => prisma.spec.update({ where: { nodeId: linkedNode.id }, data: { sharedSpecId: shared.id } }));
      await createTestSpec(unlinkedNode.id, { logic: loc('something else entirely') });

      const result = await findDuplicateSpecs(project.id);
      expect(result.componentSuggestions).toHaveLength(1);
      expect(result.componentSuggestions[0]).toMatchObject({
        figmaComponentId: 'comp-1',
        sharedSpec: { id: shared.id, code: 'CS-03', name: 'Comp rule' },
      });
      expect(result.componentSuggestions[0].candidateNodes.map((n) => n.nodeId)).toEqual([unlinkedNode.id]);
    });

    it('does not suggest a component with no linked node at all', async () => {
      const { screen, project } = await setup();
      const nodeA = await createTestNode(screen.id, { figmaComponentId: 'comp-2' });
      const nodeB = await createTestNode(screen.id, { figmaComponentId: 'comp-2' });
      await createTestSpec(nodeA.id, { logic: loc('a') });
      await createTestSpec(nodeB.id, { logic: loc('a') });

      const result = await findDuplicateSpecs(project.id);
      expect(result.componentSuggestions).toHaveLength(0);
    });

    it('omits a component suggestion once every sibling is already linked', async () => {
      const { project, screen } = await setup();
      const nodeA = await createTestNode(screen.id, { figmaComponentId: 'comp-3' });
      const nodeB = await createTestNode(screen.id, { figmaComponentId: 'comp-3' });
      const shared = await createTestSharedSpec(project.id);
      for (const node of [nodeA, nodeB]) {
        await createTestSpec(node.id, { logic: loc('x') });
        await withSharedSpecCoreBypass(() => prisma.spec.update({ where: { nodeId: node.id }, data: { sharedSpecId: shared.id } }));
      }

      const result = await findDuplicateSpecs(project.id);
      expect(result.componentSuggestions).toHaveLength(0);
    });
  });
});

describe('groups the promote button can actually act on', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('leaves out a group with no text in the primary language', async () => {
    // createSharedSpecFromGroupCore refuses content that is not written in the primary
    // language, and the group card has no per-language editor -- so listing such a group would
    // put a button on screen whose only outcome is an error the user cannot act on.
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const jaOnly = { ja: '押して送信' };
    for (let i = 0; i < 2; i++) {
      const node = await createTestNode(screen.id, { badgeNumber: i + 1 });
      await prisma.spec.create({ data: { nodeId: node.id, logic: jaOnly } });
    }

    const result = await findDuplicateSpecs(project.id);
    expect(result.contentGroups).toEqual([]);
  });

  it('still groups content written in the primary language but not yet translated', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const viOnly = { vi: 'Bấm để gửi' };
    for (let i = 0; i < 2; i++) {
      const node = await createTestNode(screen.id, { badgeNumber: i + 1 });
      await prisma.spec.create({ data: { nodeId: node.id, logic: viOnly } });
    }

    const result = await findDuplicateSpecs(project.id);
    expect(result.contentGroups).toHaveLength(1);
    expect(result.contentGroups[0].members).toHaveLength(2);
  });
});

describe('translation progress does not split a group', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('groups two items with the same primary text but different translations', async () => {
    // The commonest shape real project data takes, and the one the old three-language key
    // refused to group -- with nothing on screen to explain why the obvious duplicate was
    // not offered.
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const ahead = await createTestNode(screen.id, { badgeNumber: 1 });
    const behind = await createTestNode(screen.id, { badgeNumber: 2 });
    await prisma.spec.create({ data: { nodeId: ahead.id, logic: { vi: 'Bấm để gửi', ja: '押して送信' } } });
    await prisma.spec.create({ data: { nodeId: behind.id, logic: { vi: 'Bấm để gửi' } } });

    const result = await findDuplicateSpecs(project.id);

    expect(result.contentGroups).toHaveLength(1);
    expect(result.contentGroups[0].members).toHaveLength(2);
  });

  it('still keeps apart items whose primary text differs', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const a = await createTestNode(screen.id, { badgeNumber: 1 });
    const b = await createTestNode(screen.id, { badgeNumber: 2 });
    await prisma.spec.create({ data: { nodeId: a.id, logic: { vi: 'Bấm để gửi', ja: '同じ' } } });
    await prisma.spec.create({ data: { nodeId: b.id, logic: { vi: 'Bấm để huỷ', ja: '同じ' } } });

    const result = await findDuplicateSpecs(project.id);
    expect(result.contentGroups).toEqual([]);
  });
});
