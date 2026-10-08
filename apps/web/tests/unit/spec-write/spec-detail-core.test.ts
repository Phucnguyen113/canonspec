// Source-derived contract tests for spec-detail-core.ts (2026-08-27-mcp-write-tools, phase 2),
// written against lib/actions/spec-detail.ts's pre-extraction behavior (every explicit
// validation message verbatim) plus the new PATCH-merge/fingerprint-gate/include-guard
// behavior this extraction adds.
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { saveSpecDetailCore } from '@/lib/spec-write/spec-detail-core';
import { linkSpecToSharedCore } from '@/lib/spec-write/shared-spec-core';
import { NOT_FOUND_ERROR } from '@/lib/spec-write/errors';
import { screenFingerprint } from '@/lib/agent-spec/build-input';
import {
  actorFor,
  createTestNode,
  createTestProject,
  createTestScreen,
  createTestSection,
  createTestSharedSpec,
  createTestSpec,
  createTestUser,
  loc,
} from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

async function setup(overrides: { screenStatus?: string; nodeInclude?: boolean } = {}) {
  const user = await createTestUser({ role: 'editor' });
  const project = await createTestProject();
  const screen = await createTestScreen(project.id, { status: overrides.screenStatus });
  const node = await createTestNode(screen.id, { include: overrides.nodeInclude });
  return { user, project, screen, node, actor: actorFor(user) };
}

describe('saveSpecDetailCore', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('full patch updates Node+Spec and writes a SpecRevision attributed to the actor', async () => {
    const { screen, node, actor } = await setup();

    const result = await saveSpecDetailCore(actor, node.id, {
      itemName: loc('Renamed'),
      itemType: 'Textbox',
      sectionId: null,
      status: 'review',
      spec: { required: true, min: '0', max: '10', default: '5', formatPlaceholder: 'x', logic: loc('do it') },
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.node.itemName).toEqual(loc('Renamed'));
    expect(result.data.node.status).toBe('review');
    expect(result.data.spec).toMatchObject({ required: true, min: '0', max: '10', default: '5', formatPlaceholder: 'x' });

    const revisions = await prisma.specRevision.findMany({ where: { nodeId: node.id } });
    expect(revisions).toHaveLength(1);
    expect(revisions[0].actorId).toBe(actor.id);
    expect((revisions[0].data as { status: string }).status).toBe('review');

    const stillDraft = await prisma.screen.findUniqueOrThrow({ where: { id: screen.id } });
    expect(stillDraft.status).toBe('draft'); // status write never touches Screen.status
  });

  it('accepts a name in the primary language alone', async () => {
    const { node, actor } = await setup();
    expect((await saveSpecDetailCore(actor, node.id, { itemName: { vi: 'Nút gửi' } })).success).toBe(true);
  });

  it('accepts a patch naming only a translation, because the merged result still has the primary', async () => {
    // Checked against the merge, not the patch. Checking the patch alone would force every
    // caller to re-send content it is not touching -- which is what merge-patch removes.
    const { node, actor } = await setup();
    await saveSpecDetailCore(actor, node.id, { itemName: { vi: 'Nút gửi' } });

    expect((await saveSpecDetailCore(actor, node.id, { itemName: { ja: '送信' } })).success).toBe(true);
    const after = await prisma.node.findUniqueOrThrow({ where: { id: node.id } });
    expect(after.itemName).toMatchObject({ vi: 'Nút gửi', ja: '送信' });
  });

  it('rejects a patch that leaves the merged name with nothing in the primary language', async () => {
    const { screen, actor } = await setup();
    const untitled = await createTestNode(screen.id, { itemName: {}, badgeNumber: 77 });

    expect(await saveSpecDetailCore(actor, untitled.id, { itemName: { en: 'Submit' } })).toEqual({
      success: false,
      error: 'Name is required in Tiếng Việt',
    });
  });

  it('rejects an invalid item type with the exact validation message', async () => {
    const { node, actor } = await setup();
    // @ts-expect-error -- deliberately invalid at the type level too, proving the runtime check
    const result = await saveSpecDetailCore(actor, node.id, { itemType: 'NotAType' });
    expect(result).toEqual({ success: false, error: 'Invalid item type: "NotAType"' });
  });

  it('rejects an invalid status with the exact validation message', async () => {
    const { node, actor } = await setup();
    // @ts-expect-error -- deliberately invalid at the type level too, proving the runtime check
    const result = await saveSpecDetailCore(actor, node.id, { status: 'not-a-status' });
    expect(result).toEqual({ success: false, error: 'Invalid status: "not-a-status"' });
  });

  it('rejects a sectionId from a different screen', async () => {
    const { node, actor } = await setup();
    const otherProject = await createTestProject();
    const otherScreen = await createTestScreen(otherProject.id);
    const foreignSection = await createTestSection(otherScreen.id);

    const result = await saveSpecDetailCore(actor, node.id, { sectionId: foreignSection.id });
    expect(result).toEqual({ success: false, error: 'That section does not belong to this screen.' });
  });

  it('accepts a sectionId from the same screen', async () => {
    const { screen, node, actor } = await setup();
    const section = await createTestSection(screen.id);
    const result = await saveSpecDetailCore(actor, node.id, { sectionId: section.id });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.node.sectionId).toBe(section.id);
  });

  it('returns the screen-locked error for an approved screen, and writes nothing', async () => {
    const { node, actor } = await setup({ screenStatus: 'approved' });
    const result = await saveSpecDetailCore(actor, node.id, { status: 'review' });
    expect(result).toEqual({ success: false, error: 'This screen is approved -- reopen it to make changes.' });

    const unchanged = await prisma.node.findUniqueOrThrow({ where: { id: node.id } });
    expect(unchanged.status).toBe('draft');
  });

  it('PATCH semantics: patching only status leaves itemName/itemType/spec untouched', async () => {
    const { node, actor } = await setup({});
    await createTestSpec(node.id, { required: true, logic: loc('original logic') });

    const result = await saveSpecDetailCore(actor, node.id, { status: 'review' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.node.itemName).toEqual(loc('Item')); // fixture default, untouched
    expect(result.data.node.itemType).toBe('Text');
    expect(result.data.spec).toMatchObject({ required: true, logic: loc('original logic') });
  });

  it('node-only patch on a node with no Spec row yet succeeds with spec:null and writes no revision', async () => {
    const { node, actor } = await setup();
    const result = await saveSpecDetailCore(actor, node.id, { status: 'review' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.spec).toBeNull();

    const revisions = await prisma.specRevision.findMany({ where: { nodeId: node.id } });
    expect(revisions).toHaveLength(0);
  });

  it('a partial first spec patch (missing logic) on a spec-less node is rejected as a business error', async () => {
    const { node, actor } = await setup();
    const result = await saveSpecDetailCore(actor, node.id, { spec: { required: true } });
    expect(result).toEqual({ success: false, error: 'this item has no spec yet -- the first spec write must include required and logic' });

    const spec = await prisma.spec.findUnique({ where: { nodeId: node.id } });
    expect(spec).toBeNull();
  });

  it('a full first spec patch (required + logic) on a spec-less node creates the Spec row and a revision', async () => {
    const { node, actor } = await setup();
    const result = await saveSpecDetailCore(actor, node.id, { spec: { required: false, logic: loc('first logic') } });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.spec).toMatchObject({ required: false, logic: loc('first logic') });

    const revisions = await prisma.specRevision.findMany({ where: { nodeId: node.id } });
    expect(revisions).toHaveLength(1);
  });

  it('rejects an empty top-level patch and a spec:{} patch as no-ops, writing nothing', async () => {
    const { node, actor } = await setup();

    const empty = await saveSpecDetailCore(actor, node.id, {});
    expect(empty).toEqual({ success: false, error: 'patch contains no fields to update' });

    const emptySpec = await saveSpecDetailCore(actor, node.id, { spec: {} });
    expect(emptySpec).toEqual({ success: false, error: 'patch contains no fields to update' });

    const revisions = await prisma.specRevision.findMany({ where: { nodeId: node.id } });
    expect(revisions).toHaveLength(0);
  });

  it('requireIncluded rejects a write against an include=false node; omitted (UI mode) allows it', async () => {
    const { node, actor } = await setup({ nodeInclude: false });

    const mcpModeResult = await saveSpecDetailCore(actor, node.id, { status: 'review' }, { requireIncluded: true });
    expect(mcpModeResult).toEqual({ success: false, error: 'that item is excluded from the spec and cannot be written through the agent API' });

    const uiModeResult = await saveSpecDetailCore(actor, node.id, { status: 'review' });
    expect(uiModeResult.success).toBe(true);
  });

  it('expectedFingerprint: a matching fingerprint succeeds and returns the new one; a stale one is rejected', async () => {
    const { screen, node, actor } = await setup();
    const before = await screenFingerprint(screen.id);
    expect(before).not.toBeNull();

    const staleAttempt = await saveSpecDetailCore(actor, node.id, { status: 'review' }, { expectedFingerprint: '0000000000000000' });
    expect(staleAttempt).toEqual({ success: false, error: 'stale_fingerprint' });

    const matched = await saveSpecDetailCore(actor, node.id, { status: 'review' }, { expectedFingerprint: before! });
    expect(matched.success).toBe(true);
    if (!matched.success) return;
    expect(matched.data.newFingerprint).toBeDefined();
    expect(matched.data.newFingerprint).not.toBe(before);

    const after = await screenFingerprint(screen.id);
    expect(matched.data.newFingerprint).toBe(after);
  });

  it('omitting expectedFingerprint never returns newFingerprint (UI callers pay zero fingerprint cost)', async () => {
    const { node, actor } = await setup();
    const result = await saveSpecDetailCore(actor, node.id, { status: 'review' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.newFingerprint).toBeUndefined();
  });

  it('restoreRevision path: a full patch (every field present, blanks as explicit null -- what the fixed wrapper always sends) overwrites current values rather than merging with them', async () => {
    // spec-revisions.ts's restoreSpecRevision calls the UI wrapper saveSpecDetail with every
    // field populated from an old SpecRevision snapshot; the wrapper converts a blank
    // optional field to explicit `null` (never omits the key -- see spec-detail.ts) before
    // calling this core. This is that exact shape, exercised directly against the core (the
    // wrapper itself can't run outside a real Next request context -- see this file's
    // header). Proves restoring an OLDER revision actually overwrites today's differing
    // values, not merge-preserves them.
    const { node, actor } = await setup();
    await createTestSpec(node.id, { required: true, min: '5', logic: loc('current logic') });
    await saveSpecDetailCore(actor, node.id, { itemName: loc('Current Name'), itemType: 'Button', sectionId: null, status: 'approved' });

    const restored = await saveSpecDetailCore(actor, node.id, {
      itemName: loc('Old Name'),
      itemType: 'Text',
      sectionId: null,
      status: 'draft',
      spec: { required: false, min: null, max: null, default: null, formatPlaceholder: null, logic: loc('old logic') },
    });
    expect(restored.success).toBe(true);
    if (!restored.success) return;
    expect(restored.data.node.itemName).toEqual(loc('Old Name'));
    expect(restored.data.node.itemType).toBe('Text');
    expect(restored.data.node.status).toBe('draft');
    expect(restored.data.spec).toMatchObject({ required: false, min: null, logic: loc('old logic') });
  });

  it('spec patch: an explicit null on min/max/default/formatPlaceholder clears it; omitting the key leaves it untouched', async () => {
    const { node, actor } = await setup();
    await createTestSpec(node.id, { required: true, min: '5', max: '10', logic: loc('x') });

    const cleared = await saveSpecDetailCore(actor, node.id, { spec: { min: null } });
    expect(cleared.success).toBe(true);
    if (cleared.success) expect(cleared.data.spec).toMatchObject({ min: null, max: '10' }); // max untouched (key omitted)
  });

  it('classifies an unknown nodeId as "not found" without leaking Prisma internals', async () => {
    const { actor } = await setup();
    const result = await saveSpecDetailCore(actor, 'does-not-exist', { status: 'review' });
    expect(result).toEqual({ success: false, error: NOT_FOUND_ERROR });
  });

  // shared-spec-reuse (2026-08-29), phase 3: node linked to a SharedSpec must reject any
  // patch that overwrites its logic, unless the caller explicitly opts into unlinking.
  describe('shared-spec guard', () => {
    async function linkNode(nodeId: string, actor: ReturnType<typeof actorFor>, projectId: string, logic = loc('shared text')) {
      const shared = await createTestSharedSpec(projectId, { logic });
      const result = await linkSpecToSharedCore(actor, nodeId, shared.id);
      if (!result.success) throw new Error('setup failed: could not link');
      return shared;
    }

    it('rejects a patch with logic on a linked node, leaving Spec.logic unchanged', async () => {
      const { project, node, actor } = await setup();
      await linkNode(node.id, actor, project.id, loc('shared text'));

      const result = await saveSpecDetailCore(actor, node.id, {
        spec: { required: true, logic: loc('overwrite attempt') },
      });
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toMatch(/shared/i);

      const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
      expect((spec.logic as { vi: string }).vi).toBe('shared text');
      expect(spec.sharedSpecId).not.toBeNull();
    });

    it('a failing unlinkSharedSpec write rolls back completely -- no orphaned unlink', async () => {
      // Plan-mandated case (phase-03's #1 risk): the link-clearing upsert must not survive a
      // later failure in the SAME transaction. Forces the failure AFTER the upsert would have
      // run (a bogus actorId violates SpecRevision's FK to User, which is only written after
      // the spec upsert) -- not before it, which would prove nothing about atomicity.
      const { project, node, actor } = await setup();
      await linkNode(node.id, actor, project.id, loc('shared text'));
      const bogusActor = { id: 'does-not-exist-user', role: 'editor', githubLogin: null };

      const result = await saveSpecDetailCore(bogusActor, node.id, { spec: { required: true, logic: loc('should not stick') } }, { unlinkSharedSpec: true });
      expect(result.success).toBe(false);

      const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
      expect(spec.sharedSpecId).not.toBeNull(); // still linked -- no orphaned unlink
      expect((spec.logic as { vi: string }).vi).toBe('shared text'); // original text, not the failed write
    });

    it('still succeeds for a patch on a linked node that never touches logic', async () => {
      const { project, node, actor } = await setup();
      await linkNode(node.id, actor, project.id, loc('shared text'));

      const result = await saveSpecDetailCore(actor, node.id, { spec: { required: true, min: '3' } });
      expect(result.success).toBe(true);

      const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
      expect((spec.logic as { vi: string }).vi).toBe('shared text'); // untouched
      expect(spec.required).toBe(true);
      expect(spec.min).toBe('3');
      expect(spec.sharedSpecId).not.toBeNull(); // still linked -- this patch never asked to unlink
    });

    it('succeeds and unlinks atomically when the patch has logic AND unlinkSharedSpec: true', async () => {
      const { project, node, actor } = await setup();
      await linkNode(node.id, actor, project.id, loc('shared text'));

      const result = await saveSpecDetailCore(actor, node.id, { spec: { required: true, logic: loc('own text now') } }, { unlinkSharedSpec: true });
      expect(result.success).toBe(true);

      const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
      expect(spec.sharedSpecId).toBeNull();
      expect((spec.logic as { vi: string }).vi).toBe('own text now');
    });

    it('a specScope "screen" (business-logic) node linked to a shared spec is guarded identically', async () => {
      const { screen, actor, project } = await setup();
      const screenNode = await createTestNode(screen.id, { specScope: 'screen' });
      await linkNode(screenNode.id, actor, project.id, loc('shared rule'));

      const blocked = await saveSpecDetailCore(actor, screenNode.id, { spec: { required: true, logic: loc('nope') } });
      expect(blocked.success).toBe(false);

      const allowed = await saveSpecDetailCore(actor, screenNode.id, { spec: { required: true } });
      expect(allowed.success).toBe(true);
    });
  });
});

describe('languages the project no longer configures', () => {
  it('keeps text in a dropped language when the item is edited', async () => {
    // The editor only renders fields for configured languages, so its submission is silent
    // about the rest. Replacing rather than merging would delete that text on any edit -- and
    // it would only surface if someone re-added the language expecting it back.
    const { project, screen, actor } = await setup();
    await prisma.project.update({ where: { id: project.id }, data: { languages: ['vi'], primaryLanguage: 'vi' } });
    const node = await createTestNode(screen.id, { itemName: { vi: 'Nút gửi', ja: '送信' }, badgeNumber: 99 });
    await prisma.spec.create({ data: { nodeId: node.id, logic: { vi: 'Bấm để gửi', ja: '押して送信' } } });

    const result = await saveSpecDetailCore(actor, node.id, {
      itemName: { vi: 'Nút gửi lại' },
      spec: { required: false, logic: { vi: 'Bấm để gửi lại' } },
    });
    expect(result.success).toBe(true);

    const after = await prisma.node.findUniqueOrThrow({ where: { id: node.id }, include: { spec: true } });
    expect(after.itemName).toEqual({ vi: 'Nút gửi lại', ja: '送信' });
    expect(after.spec?.logic).toEqual({ vi: 'Bấm để gửi lại', ja: '押して送信' });
  });
});
