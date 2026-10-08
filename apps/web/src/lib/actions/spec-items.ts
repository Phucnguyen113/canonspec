'use server';

import { revalidatePath } from 'next/cache';
import { authorize, tryAuthorize } from '@/lib/project-access';
import { prisma, type PrismaTx } from '@/lib/prisma';
import { assertScreenEditable } from '@/lib/screen-editable';
import { NODE_STATUSES, toNodeDTO, type NodeDTO, type NodeStatus } from '@/lib/node-dto';
import { Prisma } from '@/generated/prisma/client';
import type { BBoxPercent, ItemType, Loc, SpecRevisionSnapshot, SpecScope, LocMap } from '@screen-spec/shared';
import {
  EMPTY_SPEC_SNAPSHOT,
  MAX_SCOPE_BATCH,
  createSpecItemCore,
  deleteSpecItemCore,
  reAnchorSpecItemCore,
  setSpecScopeCore,
  unanchorSpecItemCore,
} from '@/lib/spec-write/spec-items-core';
import { BusinessError, assertNodeAnchorable, classifySpecWriteError } from '@/lib/spec-write/errors';
import { withUsage } from '@/lib/usage/with-usage';

type ActionResult<T> = { success: true; data: T } | { success: false; error: string };

export type CreateSpecItemInput = {
  itemName: LocMap;
  itemType: ItemType;
  bbox?: BBoxPercent;
  designId?: string;
  figmaNodeId?: string;
  zOrder?: number;
  // FigmaSnapshot.poolVersion captured client-side when the board loaded the candidate
  // pool -- required whenever `bbox` anchors to a Figma-imported design, so a create that
  // reads a candidate from a pool a resync has since replaced is rejected instead of
  // anchoring to a bbox reconcileDesign already moved on from (see design-resync.ts).
  poolVersion?: string;
  // 'screen' creates a business-logic item with no anchor; rejected by the core if combined
  // with a bbox/designId. Omitted means 'node'.
  specScope?: SpecScope;
};

// The click-to-create/drag-bbox/add-without-anchor paths in the authoring board (Phase 2)
// all funnel through this single action -- called directly with a plain object (not a
// <form> FormData submission like the older curate actions in nodes.ts), since the picker
// already has structured data (candidate fields, drawn bbox) in hand. Delegates to
// spec-write/spec-items-core.ts (2026-08-27-mcp-write-tools, phase 2).
export const createSpecItem = withUsage('createSpecItem', async (screenId: string, input: CreateSpecItemInput): Promise<ActionResult<NodeDTO>> => {
  const auth = await tryAuthorize({ screenId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  const actor = auth.user;
  const result = await createSpecItemCore(actor, screenId, input);
  if (!result.success) return result;
  revalidatePath('/', 'layout');
  return { success: true, data: result.data.node };
});

export const deleteSpecItem = withUsage('deleteSpecItem', async (nodeId: string): Promise<ActionResult<{ id: string }>> => {
  const auth = await tryAuthorize({ nodeId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  const actor = auth.user;
  const result = await deleteSpecItemCore(actor, nodeId);
  if (!result.success) return result;
  revalidatePath('/', 'layout');
  return { success: true, data: { id: result.data.id } };
});

// Promotes an Excel auto-match (anchorStatus 'suggested') to 'confirmed' after a human
// spot-checks it against the design image -- the only path (besides re-anchoring) that
// lets an imported item's bbox reach buildBundle, which only ever includes 'confirmed'
// nodes (see build-bundle.ts). Stays here, NOT extracted to spec-write/: MCP never calls
// this (agent anchors always land 'suggested', never 'confirmed' -- plan Decision 5), so
// there is no second caller to extract a shared core FOR.
export const confirmAnchor = withUsage('confirmAnchor', async (nodeId: string): Promise<ActionResult<NodeDTO>> => {
  try {
    await authorize({ nodeId }, ['editor']);

    const node = await prisma.node.findUniqueOrThrow({ where: { id: nodeId } });
    if (node.anchorStatus !== 'suggested') {
      return { success: false, error: 'Only a suggested anchor can be confirmed.' };
    }
    if (node.bbox == null || node.designId == null) {
      return { success: false, error: 'This item has no anchor to confirm.' };
    }
    const updated = await prisma.$transaction(async (tx) => {
      await assertScreenEditable(tx, node.screenId);
      // Re-read INSIDE the lock, like the three cores do, and apply the same shared guard
      // rather than a second copy of the rule. Checking the pre-transaction read instead
      // would leave a window: a concurrent setSpecScope committing between the two could
      // land anchorStatus 'confirmed' on a now-screen-scoped node -- exactly the state this
      // guard exists to make unreachable.
      const current = await tx.node.findUniqueOrThrow({ where: { id: nodeId } });
      assertNodeAnchorable(current);
      return tx.node.update({ where: { id: nodeId }, data: { anchorStatus: 'confirmed' } });
    });
    revalidatePath('/', 'layout');
    return { success: true, data: toNodeDTO(updated) };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Failed to confirm anchor' };
  }
});

// ---- bulk board controls ----------------------------------------------------------------------
// The board lets an author select many rows at once (the same checkbox set the scope conversion
// uses), so confirming a screenful of agent-suggested anchors is one action rather than one click
// per row. These stay here beside `confirmAnchor` for its stated reason: MCP never calls them, so
// there is no second caller to extract a shared core FOR. Agent anchors always land 'suggested'
// (spec-items-core.ts, reAnchorSpecItemCore), which is what makes a human confirm step exist at all
// -- doing it in bulk does not move that step to the machine, it just stops making the human pay
// per row.

// Bounded for the reason setSpecScopeCore states: the batch runs inside one interactive
// transaction holding the Screen row lock, and past Prisma's 5s default the failure surfaces as a
// generic P2028 "write conflict" that says nothing about the real problem.
function dedupeBulkSelection(nodeIds: string[]): string[] {
  if (nodeIds.length === 0) throw new BusinessError('Select at least one item to change.');
  const uniqueIds = [...new Set(nodeIds)];
  if (uniqueIds.length > MAX_SCOPE_BATCH) {
    throw new BusinessError(`Too many items at once -- change at most ${MAX_SCOPE_BATCH} in one go.`);
  }
  return uniqueIds;
}

// Reads the batch INSIDE the caller's transaction, after the Screen lock -- the same discipline
// `confirmAnchor` follows for one row. Checking rows read before the transaction would leave a
// window for a concurrent `setSpecScope` to commit in between, and the guards below would then be
// judging a row state that no longer exists.
async function loadBulkTargets(tx: PrismaTx, screenId: string, uniqueIds: string[]) {
  await assertScreenEditable(tx, screenId);
  const rows = await tx.node.findMany({ where: { id: { in: uniqueIds }, screenId } });
  if (rows.length !== uniqueIds.length) {
    // Reject the batch rather than acting on the ids that did resolve -- a partial success on a
    // bulk control is indistinguishable from a full one in the UI.
    throw new BusinessError('Some of those items are not on this screen. Reload the page and try again.');
  }
  return rows;
}

/**
 * Promotes many 'suggested' anchors to 'confirmed' in one pass -- the bulk counterpart to
 * `confirmAnchor`, and the only path besides re-anchoring that lets an agent-created or
 * Excel-matched bbox reach buildBundle (which includes 'confirmed' nodes only).
 *
 * Two different treatments on purpose. A screen-scoped item in the batch REJECTS the whole batch:
 * it has nothing on the design to point at, so its presence means the selection contains something
 * that should not have been selectable, which is worth surfacing. A row that is merely already
 * 'confirmed' (or unanchored, or 'stale') is SKIPPED: a selection carrying rows that need no work
 * is ordinary, not an error.
 */
export const bulkConfirmAnchors = withUsage('bulkConfirmAnchors', async (screenId: string, nodeIds: string[]): Promise<ActionResult<NodeDTO[]>> => {
  try {
    await authorize({ screenId }, ['editor']);
    const uniqueIds = dedupeBulkSelection(nodeIds);

    const updated = await prisma.$transaction(async (tx) => {
      const rows = await loadBulkTargets(tx, screenId, uniqueIds);
      for (const row of rows) assertNodeAnchorable(row);

      const toPromote = rows.filter((row) => row.anchorStatus === 'suggested' && row.bbox != null && row.designId != null);
      if (toPromote.length === 0) return [];

      const promotedIds = toPromote.map((row) => row.id);
      await tx.node.updateMany({ where: { id: { in: promotedIds } }, data: { anchorStatus: 'confirmed' } });
      // No SpecRevision: confirming an anchor changes how far anchoring has got, not the item's
      // spec content, and the single-row `confirmAnchor` writes none either. Stamping one here
      // would make the history panel disagree with itself depending on which control was used.
      return tx.node.findMany({ where: { id: { in: promotedIds } } });
    });

    revalidatePath('/', 'layout');
    return { success: true, data: updated.map(toNodeDTO) };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'bulkConfirmAnchors') };
  }
});

/**
 * Sets `status` across a selection in one pass -- the bulk counterpart to the status field on the
 * spec detail form.
 *
 * What this gate means differs by scope, and the difference is the point. For a design item
 * `status` is workflow metadata: buildBundle decides what a customer sees from `anchorStatus`
 * alone, so moving a design item to 'approved' publishes nothing by itself. For a business-logic
 * item there is no anchor to confirm, so `status` off 'draft' IS the publish gate -- which is why
 * `assertMayPublishScope` refuses to let a machine move one. That guard reads `machineWrite`, and a
 * Server Action is a person: it stays deliberately inert here, so an author can publish a business
 * rule the agent that drafted it could not.
 *
 * Rows already at the target status are skipped rather than rewritten. The selection is shared
 * across the board's bulk controls, so without that filter a press would stamp a SpecRevision on
 * every already-correct row -- history full of entries recording no change.
 */
export const bulkSetSpecItemStatus = withUsage('bulkSetSpecItemStatus', async (
  screenId: string,
  nodeIds: string[],
  status: NodeStatus,
): Promise<ActionResult<NodeDTO[]>> => {
  try {
    const { user: actor } = await authorize({ screenId }, ['editor']);
    // Re-validated at runtime rather than trusted from the parameter type: a Server Action's
    // TypeScript signature is not an enforcement boundary (same posture as specScope's).
    if (!NODE_STATUSES.includes(status)) {
      return { success: false, error: `Invalid status: "${status}"` };
    }
    const uniqueIds = dedupeBulkSelection(nodeIds);

    const updated = await prisma.$transaction(async (tx) => {
      const rows = await loadBulkTargets(tx, screenId, uniqueIds);

      const toUpdate = rows.filter((row) => row.status !== status);
      if (toUpdate.length === 0) return [];

      const changedIds = toUpdate.map((row) => row.id);
      await tx.node.updateMany({ where: { id: { in: changedIds } }, data: { status } });

      const updatedRows = await tx.node.findMany({ where: { id: { in: changedIds } } });
      const specs = await tx.spec.findMany({ where: { nodeId: { in: changedIds } } });
      const specByNodeId = new Map(specs.map((spec) => [spec.nodeId, spec]));

      // One revision per changed node, snapshotting the POST-update row -- the convention
      // setSpecScopeCore states ("what this save produced"). status is the only field this
      // changes, so a pre-update snapshot would be byte-identical to its predecessor and the
      // history panel would render "no changes".
      await tx.specRevision.createMany({
        data: updatedRows.map((row) => {
          const spec = specByNodeId.get(row.id);
          const snapshot: SpecRevisionSnapshot = {
            itemName: row.itemName as unknown as Loc,
            itemType: row.itemType,
            sectionId: row.sectionId,
            status: row.status,
            specScope: row.specScope,
            spec: spec
              ? {
                  required: spec.required,
                  min: spec.min,
                  max: spec.max,
                  default: spec.default,
                  formatPlaceholder: spec.formatPlaceholder,
                  logic: spec.logic as unknown as Loc,
                }
              : EMPTY_SPEC_SNAPSHOT,
          };
          return { nodeId: row.id, actorId: actor.id, data: snapshot as unknown as Prisma.InputJsonValue };
        }),
      });

      return updatedRows;
    });

    revalidatePath('/', 'layout');
    return { success: true, data: updated.map(toNodeDTO) };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'bulkSetSpecItemStatus') };
  }
});

export type ReAnchorInput = {
  bbox: BBoxPercent;
  designId: string;
  figmaNodeId?: string;
  // See CreateSpecItemInput.poolVersion -- re-anchoring always anchors, so this is required
  // whenever the target design has a Figma snapshot (checked inside the core, not in the
  // type, since a manual-upload design has none to version).
  poolVersion?: string;
};

// Re-points an existing item (typically a 'suggested' auto-match the reviewer judged
// wrong, or a 'stale' one whose Figma node disappeared) at a different candidate via the
// same click-to-create picker the board already uses -- always lands on 'confirmed', since
// a human just chose it (source: 'ui'). Doesn't check the item's current anchorStatus, so
// it works unchanged for 'stale' items too.
export const reAnchorSpecItem = withUsage('reAnchorSpecItem', async (nodeId: string, input: ReAnchorInput): Promise<ActionResult<NodeDTO>> => {
  const auth = await tryAuthorize({ nodeId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  const actor = auth.user;
  const result = await reAnchorSpecItemCore(actor, nodeId, input, 'ui');
  if (!result.success) return result;
  revalidatePath('/', 'layout');
  return { success: true, data: result.data.node };
});

// Detaches an item from its visual anchor entirely (Phase 7 P1's counterpart to re-anchor,
// mainly for a 'stale' item the user decides not to re-point) -- nulls all 3 of
// bbox/designId/figmaNodeId, not just bbox+designId like deleteDesign's bulk unanchor.
// figmaNodeId must go too: leaving it would make pick-targets.ts's dedupe treat the (now
// live-again) candidate as already claimed by an item that no longer has a real anchor.
export const unanchorSpecItem = withUsage('unanchorSpecItem', async (nodeId: string): Promise<ActionResult<NodeDTO>> => {
  const auth = await tryAuthorize({ nodeId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  const actor = auth.user;
  const result = await unanchorSpecItemCore(actor, nodeId);
  if (!result.success) return result;
  revalidatePath('/', 'layout');
  return { success: true, data: result.data.node };
});

// Reclassifies items between 'node' scope (a spec about something drawn on the design) and
// 'screen' scope (a business rule that anchors to nothing). Takes a list because the board
// exposes it as a bulk control -- splitting a screen's whole unanchored backlog in one action
// is the point, not an optimization. See setSpecScopeCore for the conversion semantics and
// why the batch is screen-scoped.
export const setSpecScope = withUsage('setSpecScope', async (
  screenId: string,
  nodeIds: string[],
  scope: SpecScope,
): Promise<ActionResult<NodeDTO[]>> => {
  const auth = await tryAuthorize({ screenId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  const actor = auth.user;
  const result = await setSpecScopeCore(actor, screenId, nodeIds, scope);
  if (!result.success) return result;
  revalidatePath('/', 'layout');
  return { success: true, data: result.data.nodes };
});
