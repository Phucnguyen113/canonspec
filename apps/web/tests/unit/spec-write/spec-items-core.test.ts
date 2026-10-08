// Source-derived contract tests for spec-items-core.ts (2026-08-27-mcp-write-tools, phase 2),
// written against lib/actions/spec-items.ts's pre-extraction behavior.
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import {
  createSpecItemCore,
  deleteSpecItemCore,
  reAnchorSpecItemCore,
  unanchorSpecItemCore,
} from '@/lib/spec-write/spec-items-core';
import { NOT_FOUND_ERROR } from '@/lib/spec-write/errors';
import { screenFingerprint } from '@/lib/agent-spec/build-input';
import {
  actorFor,
  createTestDesign,
  createTestFigmaSnapshot,
  createTestNode,
  createTestProject,
  createTestScreen,
  createTestUser,
  loc,
} from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

async function setup(overrides: { screenStatus?: string } = {}) {
  const user = await createTestUser({ role: 'editor' });
  const project = await createTestProject();
  const screen = await createTestScreen(project.id, { status: overrides.screenStatus });
  return { user, project, screen, actor: actorFor(user) };
}

describe('createSpecItemCore', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('creates an unanchored item, assigns the next badge, and writes an empty-spec baseline revision', async () => {
    const { screen, actor } = await setup();
    await createTestNode(screen.id, { badgeNumber: 1 }); // pre-existing item to prove badge increments

    const result = await createSpecItemCore(actor, screen.id, { itemName: loc('New Item'), itemType: 'Text' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.node.badgeNumber).toBe(2);
    expect(result.data.node.anchorStatus).toBe('none');
    expect(result.data.node.include).toBe(true);

    const revisions = await prisma.specRevision.findMany({ where: { nodeId: result.data.node.id } });
    expect(revisions).toHaveLength(1);
    expect(revisions[0].actorId).toBe(actor.id);
    expect((revisions[0].data as { spec: { required: boolean } }).spec.required).toBe(false);
  });

  it('accepts a name in the primary language alone, with every translation still blank', async () => {
    const { screen, actor } = await setup();
    const result = await createSpecItemCore(actor, screen.id, { itemName: { vi: 'Nút gửi' }, itemType: 'Text' });
    expect(result.success).toBe(true);
  });

  it('rejects a name that has translations but nothing in the primary language', async () => {
    // The inverse of the case above, and the one the old rule could not tell apart from it.
    const { screen, actor } = await setup();
    const result = await createSpecItemCore(actor, screen.id, { itemName: { en: 'Submit', ja: '送信' }, itemType: 'Text' });
    expect(result).toEqual({ success: false, error: 'Name is required in Tiếng Việt' });
  });

  it('names the project\'s own primary language when it is not Vietnamese', async () => {
    const { screen, actor } = await setup();
    const { prisma } = await import('@/lib/prisma');
    const screenRow = await prisma.screen.findUniqueOrThrow({ where: { id: screen.id }, select: { projectId: true } });
    await prisma.project.update({ where: { id: screenRow.projectId }, data: { languages: ['ja', 'vi'], primaryLanguage: 'ja' } });

    const rejected = await createSpecItemCore(actor, screen.id, { itemName: { vi: 'Nút gửi' }, itemType: 'Text' });
    expect(rejected).toEqual({ success: false, error: 'Name is required in 日本語' });
    const accepted = await createSpecItemCore(actor, screen.id, { itemName: { ja: '送信' }, itemType: 'Text' });
    expect(accepted.success).toBe(true);
  });

  it('rejects an invalid item type with the exact message', async () => {
    const { screen, actor } = await setup();

    // @ts-expect-error -- deliberately invalid at the type level too
    const badType = await createSpecItemCore(actor, screen.id, { itemName: loc('x'), itemType: 'NotAType' });
    expect(badType).toEqual({ success: false, error: 'Invalid item type: "NotAType"' });
  });

  it('rejects bbox without designId, and creating an anchored item sets anchorStatus confirmed', async () => {
    const { screen, actor } = await setup();
    const noDesign = await createSpecItemCore(actor, screen.id, { itemName: loc('x'), itemType: 'Text', bbox: { x: 0, y: 0, w: 1, h: 1 } });
    expect(noDesign).toEqual({ success: false, error: 'A design must be specified when anchoring an item to a bbox.' });

    const design = await createTestDesign(screen.id);
    const anchored = await createSpecItemCore(actor, screen.id, {
      itemName: loc('x'),
      itemType: 'Text',
      bbox: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
      designId: design.id,
    });
    expect(anchored.success).toBe(true);
    if (anchored.success) {
      expect(anchored.data.node.anchorStatus).toBe('confirmed');
      expect(anchored.data.node.designId).toBe(design.id);
    }
  });

  it('rejects a designId belonging to a different screen', async () => {
    const { screen, actor } = await setup();
    const otherProject = await createTestProject();
    const otherScreen = await createTestScreen(otherProject.id);
    const foreignDesign = await createTestDesign(otherScreen.id);

    const result = await createSpecItemCore(actor, screen.id, {
      itemName: loc('x'),
      itemType: 'Text',
      bbox: { x: 0, y: 0, w: 1, h: 1 },
      designId: foreignDesign.id,
    });
    expect(result).toEqual({ success: false, error: 'That design does not belong to this screen.' });
  });

  it('enforces the poolVersion contract for a Figma-snapshotted design', async () => {
    const { screen, actor } = await setup();
    const design = await createTestDesign(screen.id);
    const snapshot = await createTestFigmaSnapshot(design.id);

    const missing = await createSpecItemCore(actor, screen.id, {
      itemName: loc('x'),
      itemType: 'Text',
      bbox: { x: 0, y: 0, w: 1, h: 1 },
      designId: design.id,
    });
    expect(missing).toEqual({ success: false, error: 'Missing pool version for the anchored design. Reload the page and try again.' });

    const stale = await createSpecItemCore(actor, screen.id, {
      itemName: loc('x'),
      itemType: 'Text',
      bbox: { x: 0, y: 0, w: 1, h: 1 },
      designId: design.id,
      poolVersion: new Date('2020-01-01').toISOString(),
    });
    expect(stale).toEqual({ success: false, error: 'This design was resynced from Figma since you loaded the page. Reload before anchoring.' });

    const fresh = await createSpecItemCore(actor, screen.id, {
      itemName: loc('x'),
      itemType: 'Text',
      bbox: { x: 0, y: 0, w: 1, h: 1 },
      designId: design.id,
      poolVersion: snapshot.poolVersion.toISOString(),
    });
    expect(fresh.success).toBe(true);
  });

  it('a duplicate (designId, figmaNodeId) create is rejected via the DB unique constraint', async () => {
    const { screen, actor } = await setup();
    const design = await createTestDesign(screen.id);

    const first = await createSpecItemCore(actor, screen.id, {
      itemName: loc('a'),
      itemType: 'Text',
      bbox: { x: 0, y: 0, w: 1, h: 1 },
      designId: design.id,
      figmaNodeId: 'figma-1',
    });
    expect(first.success).toBe(true);

    const second = await createSpecItemCore(actor, screen.id, {
      itemName: loc('b'),
      itemType: 'Text',
      bbox: { x: 0.5, y: 0.5, w: 0.1, h: 0.1 },
      designId: design.id,
      figmaNodeId: 'figma-1',
    });
    expect(second).toEqual({ success: false, error: 'This Figma candidate is already anchored to another spec item.' });
  });

  it('returns the screen-locked error for an approved screen', async () => {
    const { screen, actor } = await setup({ screenStatus: 'approved' });
    const result = await createSpecItemCore(actor, screen.id, { itemName: loc('x'), itemType: 'Text' });
    expect(result).toEqual({ success: false, error: 'This screen is approved -- reopen it to make changes.' });
  });

  it('expectedFingerprint chains: create returns newFingerprint matching a fresh read; a stale one is rejected', async () => {
    const { screen, actor } = await setup();
    const before = (await screenFingerprint(screen.id))!;

    const stale = await createSpecItemCore(actor, screen.id, { itemName: loc('x'), itemType: 'Text' }, { expectedFingerprint: '0000000000000000' });
    expect(stale).toEqual({ success: false, error: 'stale_fingerprint' });

    const result = await createSpecItemCore(actor, screen.id, { itemName: loc('x'), itemType: 'Text' }, { expectedFingerprint: before });
    expect(result.success).toBe(true);
    if (!result.success) return;
    const after = await screenFingerprint(screen.id);
    expect(result.data.newFingerprint).toBe(after);
    expect(result.data.newFingerprint).not.toBe(before);
  });
});

describe('deleteSpecItemCore', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('deletes the node and cascades its Spec/SpecRevision rows', async () => {
    const { screen, actor } = await setup();
    const node = await createTestNode(screen.id);
    const result = await deleteSpecItemCore(actor, node.id);
    expect(result).toEqual({ success: true, data: { id: node.id } });
    expect(await prisma.node.findUnique({ where: { id: node.id } })).toBeNull();
  });

  it('returns the screen-locked error and deletes nothing for an approved screen', async () => {
    const { screen, actor } = await setup({ screenStatus: 'approved' });
    const node = await createTestNode(screen.id);
    const result = await deleteSpecItemCore(actor, node.id);
    expect(result).toEqual({ success: false, error: 'This screen is approved -- reopen it to make changes.' });
    expect(await prisma.node.findUnique({ where: { id: node.id } })).not.toBeNull();
  });

  it('requireIncluded rejects a delete against an include=false node; omitted (UI mode) allows it', async () => {
    const { screen, actor } = await setup();
    const excluded = await createTestNode(screen.id, { include: false });
    const rejected = await deleteSpecItemCore(actor, excluded.id, { requireIncluded: true });
    expect(rejected).toEqual({ success: false, error: 'that item is excluded from the spec and cannot be written through the agent API' });

    const allowed = await deleteSpecItemCore(actor, excluded.id);
    expect(allowed.success).toBe(true);
  });

  it('deleteSpecItemCore on an unknown id reports not-found, not an internal error', async () => {
    const editor = await createTestUser({ role: 'editor' });
    const result = await deleteSpecItemCore(actorFor(editor), 'cmt0000000000000000000000');
    expect(result).toEqual({ success: false, error: NOT_FOUND_ERROR });
  });
});

describe('reAnchorSpecItemCore', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it("source 'ui' lands anchorStatus confirmed; source 'agent' lands suggested", async () => {
    const { screen, actor } = await setup();
    const design = await createTestDesign(screen.id);
    const node = await createTestNode(screen.id, { anchorStatus: 'suggested' });

    const uiResult = await reAnchorSpecItemCore(actor, node.id, { bbox: { x: 0.1, y: 0.1, w: 0.1, h: 0.1 }, designId: design.id }, 'ui');
    expect(uiResult.success).toBe(true);
    if (uiResult.success) expect(uiResult.data.node.anchorStatus).toBe('confirmed');

    const agentResult = await reAnchorSpecItemCore(actor, node.id, { bbox: { x: 0.2, y: 0.2, w: 0.1, h: 0.1 }, designId: design.id }, 'agent');
    expect(agentResult.success).toBe(true);
    if (agentResult.success) expect(agentResult.data.node.anchorStatus).toBe('suggested');
  });

  // The Figma-link guard (2026-08-30-mcp-authoring-gaps, phase 2). It is an OPT-IN, exactly
  // like requireIncluded: for the UI, re-anchoring without a figmaNodeId is a person
  // deliberately converting an anchor to hand-drawn, and must keep working.
  it('leaves the UI path free to drop a Figma link, as it always has', async () => {
    const { screen, actor } = await setup();
    const design = await createTestDesign(screen.id);
    const node = await createTestNode(screen.id, { anchorStatus: 'confirmed', designId: design.id, figmaNodeId: '1:100' });

    const result = await reAnchorSpecItemCore(actor, node.id, { bbox: { x: 0.1, y: 0.1, w: 0.1, h: 0.1 }, designId: design.id }, 'ui');

    expect(result.success).toBe(true);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: node.id } })).figmaNodeId).toBeNull();
  });

  it('rejects a link-dropping re-anchor when requireExplicitFigmaLink is on, changing nothing', async () => {
    const { screen, actor } = await setup();
    const design = await createTestDesign(screen.id);
    const node = await createTestNode(screen.id, { anchorStatus: 'suggested', designId: design.id, figmaNodeId: '1:100', bbox: { x: 0.1, y: 0.1, w: 0.1, h: 0.1 } });

    const result = await reAnchorSpecItemCore(
      actor,
      node.id,
      { bbox: { x: 0.9, y: 0.9, w: 0.1, h: 0.1 }, designId: design.id },
      'agent',
      { requireExplicitFigmaLink: true },
    );

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain('1:100');
      expect(result.error).toContain('unanchor_spec_item');
    }
    // Rejected means rejected -- the bbox move that was asked for must not land either.
    const after = await prisma.node.findUniqueOrThrow({ where: { id: node.id } });
    expect(after.figmaNodeId).toBe('1:100');
    expect(after.bbox).toStrictEqual({ x: 0.1, y: 0.1, w: 0.1, h: 0.1 });
  });

  it('allows the same re-anchor when the caller names a figmaNodeId', async () => {
    const { screen, actor } = await setup();
    const design = await createTestDesign(screen.id);
    const node = await createTestNode(screen.id, { anchorStatus: 'suggested', designId: design.id, figmaNodeId: '1:100' });

    const kept = await reAnchorSpecItemCore(
      actor,
      node.id,
      { bbox: { x: 0.2, y: 0.2, w: 0.1, h: 0.1 }, designId: design.id, figmaNodeId: '1:100' },
      'agent',
      { requireExplicitFigmaLink: true },
    );
    expect(kept.success).toBe(true);

    const moved = await reAnchorSpecItemCore(
      actor,
      node.id,
      { bbox: { x: 0.3, y: 0.3, w: 0.1, h: 0.1 }, designId: design.id, figmaNodeId: '1:200' },
      'agent',
      { requireExplicitFigmaLink: true },
    );
    expect(moved.success).toBe(true);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: node.id } })).figmaNodeId).toBe('1:200');
  });

  it('is a no-op for an item that has no Figma link to lose', async () => {
    const { screen, actor } = await setup();
    const design = await createTestDesign(screen.id);
    const node = await createTestNode(screen.id, { anchorStatus: 'none' });

    const result = await reAnchorSpecItemCore(
      actor,
      node.id,
      { bbox: { x: 0.1, y: 0.1, w: 0.1, h: 0.1 }, designId: design.id },
      'agent',
      { requireExplicitFigmaLink: true },
    );

    expect(result.success).toBe(true);
  });

  it('rejects a design from a different screen', async () => {
    const { screen, actor } = await setup();
    const node = await createTestNode(screen.id);
    const otherProject = await createTestProject();
    const otherScreen = await createTestScreen(otherProject.id);
    const foreignDesign = await createTestDesign(otherScreen.id);

    const result = await reAnchorSpecItemCore(actor, node.id, { bbox: { x: 0, y: 0, w: 1, h: 1 }, designId: foreignDesign.id }, 'ui');
    expect(result).toEqual({ success: false, error: 'That design does not belong to this screen.' });
  });

  it('requireIncluded rejects re-anchoring an include=false node', async () => {
    const { screen, actor } = await setup();
    const design = await createTestDesign(screen.id);
    const excluded = await createTestNode(screen.id, { include: false });

    const result = await reAnchorSpecItemCore(
      actor,
      excluded.id,
      { bbox: { x: 0, y: 0, w: 1, h: 1 }, designId: design.id },
      'agent',
      { requireIncluded: true },
    );
    expect(result).toEqual({ success: false, error: 'that item is excluded from the spec and cannot be written through the agent API' });
  });

  it('expectedFingerprint gates re-anchoring the same as every other core', async () => {
    const { screen, actor } = await setup();
    const design = await createTestDesign(screen.id);
    const node = await createTestNode(screen.id);
    const before = (await screenFingerprint(screen.id))!;

    const stale = await reAnchorSpecItemCore(actor, node.id, { bbox: { x: 0, y: 0, w: 1, h: 1 }, designId: design.id }, 'agent', {
      expectedFingerprint: '0000000000000000',
    });
    expect(stale).toEqual({ success: false, error: 'stale_fingerprint' });

    const result = await reAnchorSpecItemCore(actor, node.id, { bbox: { x: 0, y: 0, w: 1, h: 1 }, designId: design.id }, 'agent', {
      expectedFingerprint: before,
    });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.newFingerprint).not.toBe(before);
  });

  it('enforces the poolVersion contract for a Figma-snapshotted design', async () => {
    const { screen, actor } = await setup();
    const design = await createTestDesign(screen.id);
    const snapshot = await createTestFigmaSnapshot(design.id);
    const node = await createTestNode(screen.id);

    const missing = await reAnchorSpecItemCore(actor, node.id, { bbox: { x: 0, y: 0, w: 1, h: 1 }, designId: design.id }, 'agent');
    expect(missing).toEqual({ success: false, error: 'Missing pool version for the anchored design. Reload the page and try again.' });

    const stale = await reAnchorSpecItemCore(
      actor,
      node.id,
      { bbox: { x: 0, y: 0, w: 1, h: 1 }, designId: design.id, poolVersion: new Date('2020-01-01').toISOString() },
      'agent',
    );
    expect(stale).toEqual({ success: false, error: 'This design was resynced from Figma since you loaded the page. Reload before anchoring.' });

    const fresh = await reAnchorSpecItemCore(
      actor,
      node.id,
      { bbox: { x: 0, y: 0, w: 1, h: 1 }, designId: design.id, poolVersion: snapshot.poolVersion.toISOString() },
      'agent',
    );
    expect(fresh.success).toBe(true);
    if (fresh.success) expect(fresh.data.node.anchorStatus).toBe('suggested');
  });
});

describe('unanchorSpecItemCore', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('nulls bbox/designId/figmaNodeId and sets anchorStatus to none', async () => {
    const { screen, actor } = await setup();
    const design = await createTestDesign(screen.id);
    const node = await createTestNode(screen.id, { designId: design.id, bbox: { x: 0.1, y: 0.1, w: 0.1, h: 0.1 }, anchorStatus: 'confirmed' });

    const result = await unanchorSpecItemCore(actor, node.id);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.node.bbox).toBeNull();
    expect(result.data.node.designId).toBeNull();
    expect(result.data.node.anchorStatus).toBe('none');
  });

  it('requireIncluded rejects unanchoring an include=false node; omitted (UI mode) allows it', async () => {
    const { screen, actor } = await setup();
    const excluded = await createTestNode(screen.id, { include: false, anchorStatus: 'suggested' });

    const rejected = await unanchorSpecItemCore(actor, excluded.id, { requireIncluded: true });
    expect(rejected).toEqual({ success: false, error: 'that item is excluded from the spec and cannot be written through the agent API' });

    const allowed = await unanchorSpecItemCore(actor, excluded.id);
    expect(allowed.success).toBe(true);
  });
});
