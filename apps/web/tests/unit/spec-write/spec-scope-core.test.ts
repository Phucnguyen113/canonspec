// setSpecScopeCore + the four anchor-path guards. The conversion is a bulk, destructive-
// looking write exposed as a one-click board control, so most of what is pinned here is
// what it must NOT touch: itemName, itemType, figmaNodeId, badgeNumber, Spec, comments.
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import {
  createSpecItemCore,
  reAnchorSpecItemCore,
  setSpecScopeCore,
  unanchorSpecItemCore,
} from '@/lib/spec-write/spec-items-core';
import {
  actorFor,
  createTestDesign,
  createTestNode,
  createTestProject,
  createTestScreen,
  createTestUser,
  loc,
} from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

async function setup(overrides: { screenStatus?: string; role?: string } = {}) {
  const user = await createTestUser({ role: overrides.role ?? 'editor' });
  const project = await createTestProject();
  const screen = await createTestScreen(project.id, { status: overrides.screenStatus });
  return { user, project, screen, actor: actorFor(user) };
}

const BBOX = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 };

describe('setSpecScopeCore', () => {
  beforeEach(resetUnitTestDb);

  it("clears bbox/designId and resets anchorStatus, but keeps badgeNumber, figmaNodeId and itemType", async () => {
    const { screen, actor } = await setup();
    const design = await createTestDesign(screen.id);
    const node = await createTestNode(screen.id, {
      designId: design.id,
      bbox: BBOX,
      anchorStatus: 'confirmed',
      badgeNumber: 26,
      itemType: 'Datepicker',
    });
    await prisma.node.update({ where: { id: node.id }, data: { figmaNodeId: '1:23' } });

    const result = await setSpecScopeCore(actor, screen.id, [node.id], 'screen');
    expect(result.success).toBe(true);

    const after = await prisma.node.findUniqueOrThrow({ where: { id: node.id } });
    expect(after.specScope).toBe('screen');
    expect(after.bbox).toBeNull();
    expect(after.designId).toBeNull();
    expect(after.anchorStatus).toBe('none');
    // Kept deliberately: SpecRevisionSnapshot carries no anchor fields, so figmaNodeId is the
    // only thing that makes the reverse conversion re-anchorable. Safe because every consumer
    // of Node.figmaNodeId either filters by designId or nulls it on a designId mismatch.
    expect(after.figmaNodeId).toBe('1:23');
    expect(after.itemType).toBe('Datepicker');
    expect(after.badgeNumber).toBe(26);
  });

  // Status is the publish gate for a business-logic item (build-bundle.ts), and a design item
  // can legitimately sit at 'review' while unanchored without ever having been exported --
  // so converting must not be the thing that publishes it.
  it('resets status to draft so conversion never silently publishes', async () => {
    const { screen, actor } = await setup();
    const node = await createTestNode(screen.id, { status: 'approved' });

    await setSpecScopeCore(actor, screen.id, [node.id], 'screen');

    const after = await prisma.node.findUniqueOrThrow({ where: { id: node.id } });
    expect(after.status).toBe('draft');
  });

  it('leaves status alone when converting back to a design item', async () => {
    const { screen, actor } = await setup();
    const node = await createTestNode(screen.id, { specScope: 'screen', status: 'review' });

    await setSpecScopeCore(actor, screen.id, [node.id], 'node');

    const after = await prisma.node.findUniqueOrThrow({ where: { id: node.id } });
    expect(after.status).toBe('review');
  });

  it('leaves authored content and its spec untouched', async () => {
    const { screen, actor } = await setup();
    const node = await createTestNode(screen.id, { itemName: loc('Múi giờ') });
    await prisma.spec.create({ data: { nodeId: node.id, required: true, logic: loc('rule') as unknown as object } });

    await setSpecScopeCore(actor, screen.id, [node.id], 'screen');

    const after = await prisma.node.findUniqueOrThrow({ where: { id: node.id }, include: { spec: true } });
    expect((after.itemName as { vi: string }).vi).toBe('Múi giờ');
    expect(after.spec?.required).toBe(true);
  });

  it('writes one SpecRevision per converted node so the change is diffable and attributable', async () => {
    const { screen, actor } = await setup();
    const a = await createTestNode(screen.id, { badgeNumber: 1 });
    const b = await createTestNode(screen.id, { badgeNumber: 2 });

    await setSpecScopeCore(actor, screen.id, [a.id, b.id], 'screen');

    for (const id of [a.id, b.id]) {
      const revisions = await prisma.specRevision.findMany({ where: { nodeId: id } });
      expect(revisions).toHaveLength(1);
      expect(revisions[0].actorId).toBe(actor.id);
    }
  });

  it('converts every id in the batch', async () => {
    const { screen, actor } = await setup();
    const nodes = await Promise.all([1, 2, 3].map((n) => createTestNode(screen.id, { badgeNumber: n })));

    const result = await setSpecScopeCore(actor, screen.id, nodes.map((n) => n.id), 'screen');
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.nodes).toHaveLength(3);

    const after = await prisma.node.findMany({ where: { screenId: screen.id } });
    expect(after.every((n) => n.specScope === 'screen')).toBe(true);
  });

  it('reverses cleanly: screen -> node restores an unanchored but re-anchorable item', async () => {
    const { screen, actor } = await setup();
    const node = await createTestNode(screen.id, { itemType: 'Button', badgeNumber: 7 });
    await prisma.node.update({ where: { id: node.id }, data: { figmaNodeId: '1:99', specScope: 'screen' } });

    await setSpecScopeCore(actor, screen.id, [node.id], 'node');

    const after = await prisma.node.findUniqueOrThrow({ where: { id: node.id } });
    expect(after.specScope).toBe('node');
    expect(after.itemType).toBe('Button');
    expect(after.badgeNumber).toBe(7);
    expect(after.figmaNodeId).toBe('1:99');
  });

  // A Server Action is a plain HTTP endpoint and nodeIds is fully client-controlled -- there
  // is no project ACL in this app, so without the screenId scoping an editor could address a
  // node on any other project's screen, including an approved (locked) one.
  it('rejects the whole batch when an id belongs to a different screen', async () => {
    const { screen, actor, project } = await setup();
    const other = await createTestScreen(project.id, { screenId: 'OTHER' });
    const mine = await createTestNode(screen.id);
    const theirs = await createTestNode(other.id);

    const result = await setSpecScopeCore(actor, screen.id, [mine.id, theirs.id], 'screen');
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/not on this screen/);

    // Nothing committed -- not even the id that WAS in scope.
    const afterMine = await prisma.node.findUniqueOrThrow({ where: { id: mine.id } });
    const afterTheirs = await prisma.node.findUniqueOrThrow({ where: { id: theirs.id } });
    expect(afterMine.specScope).toBe('node');
    expect(afterTheirs.specScope).toBe('node');
  });

  it('rejects an unknown node id without partially committing', async () => {
    const { screen, actor } = await setup();
    const node = await createTestNode(screen.id);

    const result = await setSpecScopeCore(actor, screen.id, [node.id, 'does-not-exist'], 'screen');
    expect(result.success).toBe(false);
    const after = await prisma.node.findUniqueOrThrow({ where: { id: node.id } });
    expect(after.specScope).toBe('node');
  });

  it('is rejected on an approved (locked) screen', async () => {
    const { screen, actor } = await setup({ screenStatus: 'approved' });
    const node = await createTestNode(screen.id);

    const result = await setSpecScopeCore(actor, screen.id, [node.id], 'screen');
    expect(result.success).toBe(false);
    const after = await prisma.node.findUniqueOrThrow({ where: { id: node.id } });
    expect(after.specScope).toBe('node');
  });

  // The core re-validates because the action's TypeScript signature is not an enforcement
  // boundary. An unvalidated value would match none of the board's three group predicates and
  // the item would vanish from the UI while still sitting in the completeness denominator.
  it.each(['Screen', 'screen ', '', 'anything'])('rejects an invalid scope %o and writes nothing', async (scope) => {
    const { screen, actor } = await setup();
    const node = await createTestNode(screen.id);

    const result = await setSpecScopeCore(actor, screen.id, [node.id], scope as 'node' | 'screen');
    expect(result.success).toBe(false);
    const after = await prisma.node.findUniqueOrThrow({ where: { id: node.id } });
    expect(after.specScope).toBe('node');
  });

  it('rejects an empty id list rather than committing a no-op', async () => {
    const { screen, actor } = await setup();
    const result = await setSpecScopeCore(actor, screen.id, [], 'screen');
    expect(result.success).toBe(false);
  });
});

describe('anchor paths reject a screen-scoped item', () => {
  beforeEach(resetUnitTestDb);

  async function screenScopedNode() {
    const ctx = await setup();
    const design = await createTestDesign(ctx.screen.id);
    const node = await createTestNode(ctx.screen.id, { specScope: 'screen' });
    return { ...ctx, design, node };
  }

  it('reAnchorSpecItemCore rejects it and leaves the row untouched', async () => {
    const { actor, node, design } = await screenScopedNode();
    const before = await prisma.node.findUniqueOrThrow({ where: { id: node.id } });

    const result = await reAnchorSpecItemCore(actor, node.id, { bbox: BBOX, designId: design.id }, 'ui');
    expect(result.success).toBe(false);
    // Assert the SCOPE guard fired, not some incidental failure (a missing snapshot, a
    // design mismatch) that would make this test pass for the wrong reason.
    if (!result.success) expect(result.error).toMatch(/business-logic item/);

    const after = await prisma.node.findUniqueOrThrow({ where: { id: node.id } });
    expect(after).toEqual(before);
  });

  it('unanchorSpecItemCore rejects it', async () => {
    const { actor, node } = await screenScopedNode();
    const result = await unanchorSpecItemCore(actor, node.id);
    expect(result.success).toBe(false);
    // Its own message, not the anchorable guard's: "change the scope back so you can anchor" is
    // backwards advice for a request to remove an anchor.
    if (!result.success) expect(result.error).toMatch(/no anchor to remove/);
  });

  // createSpecItemCore sets anchorStatus from `bbox` alone with no knowledge of scope, and
  // the board's create form always posts the drawn bbox -- so "drag a box, then pick scope
  // Logic in the modal" is reachable in one interaction and would produce an item that lands
  // in BOTH bundle.nodes and bundle.logic: a hotspot on a rule with no visual location.
  it('createSpecItemCore rejects scope screen combined with a bbox', async () => {
    const { screen, actor } = await setup();
    const design = await createTestDesign(screen.id);

    const result = await createSpecItemCore(actor, screen.id, {
      itemName: loc('Rule'),
      itemType: 'Other',
      bbox: BBOX,
      designId: design.id,
      specScope: 'screen',
    });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/cannot be anchored/);
    expect(await prisma.node.count({ where: { screenId: screen.id } })).toBe(0);
  });

  it('createSpecItemCore accepts scope screen without a bbox', async () => {
    const { screen, actor } = await setup();
    const result = await createSpecItemCore(actor, screen.id, {
      itemName: loc('Rule'),
      itemType: 'Other',
      specScope: 'screen',
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.node.specScope).toBe('screen');
    expect(result.data.node.anchorStatus).toBe('none');
  });
});
