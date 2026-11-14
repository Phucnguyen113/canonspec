'use server';

import { revalidatePath } from 'next/cache';
import { authorize, tryAuthorize } from '@/lib/project-access';
import type { NodeDTO, NodeStatus } from '@/lib/node-dto';
import type { BBoxPercent, ItemType, SpecScope, LocMap } from '@screen-spec/shared';
import {
  acknowledgeAgentAnchorsCore,
  bulkConfirmAnchorsCore,
  bulkSetSpecItemStatusCore,
  confirmAnchorCore,
  createSpecItemCore,
  deleteSpecItemCore,
  reAnchorSpecItemCore,
  setSpecScopeCore,
  unanchorSpecItemCore,
} from '@/lib/spec-write/spec-items-core';
import { classifySpecWriteError } from '@/lib/spec-write/errors';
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
// nodes (see build-bundle.ts). MCP never calls this (agent anchors land 'suggested'; an agent
// confirms only via confirm_anchors, marked 'agent'); the core is split out only so the write
// and its realtime event are testable without a session.
export const confirmAnchor = withUsage('confirmAnchor', async (nodeId: string): Promise<ActionResult<NodeDTO>> => {
  try {
    const { user: actor } = await authorize({ nodeId }, ['editor']);
    const result = await confirmAnchorCore(actor, nodeId);
    if (!result.success) return result;
    revalidatePath('/', 'layout');
    return result;
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Failed to confirm anchor' };
  }
});

// ---- bulk board controls ----------------------------------------------------------------------
// The board lets an author select many rows at once (the same checkbox set the scope conversion
// uses), so confirming a screenful of agent-suggested anchors is one action rather than one click
// per row. These stay here beside `confirmAnchor` for its stated reason: MCP never calls them, so
// there is no second caller to extract a shared core FOR. Agent anchors land 'suggested'
// (spec-items-core.ts, reAnchorSpecItemCore); an agent can confirm them only through
// confirm_anchors, where they carry an 'agent' label. This bulk path is the human one -- it just
// stops making the human pay per row.

/**
 * Promotes many 'suggested' anchors to 'confirmed' in one pass -- see bulkConfirmAnchorsCore.
 * UI-only (MCP never calls it), so it stays an action over a core rather than an MCP-shared one.
 */
export const bulkConfirmAnchors = withUsage('bulkConfirmAnchors', async (screenId: string, nodeIds: string[]): Promise<ActionResult<NodeDTO[]>> => {
  try {
    const { user: actor } = await authorize({ screenId }, ['editor']);
    const result = await bulkConfirmAnchorsCore(actor, screenId, nodeIds);
    if (!result.success) return result;
    revalidatePath('/', 'layout');
    return result;
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'bulkConfirmAnchors') };
  }
});

/**
 * Marks agent-confirmed anchors as checked by a person (anchorConfirmedVia 'agent' -> 'human'),
 * keeping the reviewer's note. Editor-only: a reviewer role must not clear the flag that exists
 * to make a human look.
 */
export const acknowledgeAgentAnchors = withUsage('acknowledgeAgentAnchors', async (screenId: string, nodeIds: string[]): Promise<ActionResult<NodeDTO[]>> => {
  try {
    const { user: actor } = await authorize({ screenId }, ['editor']);
    const result = await acknowledgeAgentAnchorsCore(actor, screenId, nodeIds);
    if (!result.success) return result;
    revalidatePath('/', 'layout');
    return result;
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'acknowledgeAgentAnchors') };
  }
});

/** Sets `status` across a selection in one pass -- see bulkSetSpecItemStatusCore. */
export const bulkSetSpecItemStatus = withUsage('bulkSetSpecItemStatus', async (
  screenId: string,
  nodeIds: string[],
  status: NodeStatus,
): Promise<ActionResult<NodeDTO[]>> => {
  try {
    const { user: actor } = await authorize({ screenId }, ['editor']);
    const result = await bulkSetSpecItemStatusCore(actor, screenId, nodeIds, status);
    if (!result.success) return result;
    revalidatePath('/', 'layout');
    return result;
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
