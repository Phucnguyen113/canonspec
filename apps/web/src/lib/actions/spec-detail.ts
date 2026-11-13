'use server';

import { revalidatePath } from 'next/cache';
import { tryAuthorize } from '@/lib/project-access';
import { saveSpecDetailCore } from '@/lib/spec-write/spec-detail-core';
import { linkPlainRuleCodesCore } from '@/lib/spec-write/link-rule-codes-core';
import type { NodeDTO, NodeStatus, SpecDetailDTO } from '@/lib/node-dto';
import type { ItemType, LocMap, PlainRuleCodeHit } from '@screen-spec/shared';
import { withUsage } from '@/lib/usage/with-usage';

type ActionResult<T> = { success: true; data: T } | { success: false; error: string };

export type SaveSpecDetailInput = {
  itemName: LocMap;
  itemType: ItemType;
  sectionId: string | null;
  status: NodeStatus;
  spec: {
    required: boolean;
    min?: string;
    max?: string;
    default?: string;
    formatPlaceholder?: string;
    // Omit entirely (not an empty Loc) to leave a linked node's logic untouched -- the ONLY
    // way a save on a linked node succeeds without the shared-spec guard rejecting it (see
    // spec-detail-core.ts's `unlinkSharedSpec` doc comment). The board's own caller omits this
    // key exactly when the form's logic fields weren't rendered with a `name` at all (see
    // authoring-board.tsx's handleSaveDetail).
    logic?: LocMap;
  };
};

// Editor inline (parent-plan Phase 4): the one save action for a spec item's full detail --
// Node's own fields (itemName/itemType/sectionId/status) and its Spec (required/min/max/
// default/formatPlaceholder/logic) come from a single form, so they're written in one
// transaction rather than two separate actions that could leave the pair inconsistent if
// only one succeeded. Delegates to spec-write/spec-detail-core.ts (2026-08-27-mcp-write-tools,
// phase 2) -- this wrapper always supplies every field, so it exercises the core's PATCH-merge
// machinery in "full overwrite" mode, same net effect as before extraction. Per-project gating
// (`tryAuthorize` for the project editor role) stays here per the plan's per-core authz table --
// the core itself checks none.
export const saveSpecDetail = withUsage('saveSpecDetail', async (
  nodeId: string,
  input: SaveSpecDetailInput,
  // Both forwarded straight to the core's options of the same name (see spec-detail-core.ts).
  // `unlinkSharedSpec` (2026-08-29-shared-spec-reuse, phase 3): only restoreSpecRevision
  // (lib/actions/spec-revisions.ts) sets it; the board's inline save never does.
  // `expectedContentVersion`: the board's inline save always sends the version its form opened
  // at, so a save over someone else's newer write fails with SPEC_CONFLICT instead of overwriting.
  options: { unlinkSharedSpec?: boolean; expectedContentVersion?: number } = {},
): Promise<ActionResult<{ node: NodeDTO; spec: SpecDetailDTO; plainRuleCodes: PlainRuleCodeHit[] }>> => {
  const auth = await tryAuthorize({ nodeId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  const actor = auth.user;

  const result = await saveSpecDetailCore(
    actor,
    nodeId,
    {
      itemName: input.itemName,
      itemType: input.itemType,
      sectionId: input.sectionId,
      status: input.status,
      spec: {
        required: input.spec.required,
        // Explicit `null` (never `undefined`) for a blank optional field -- this wrapper
        // always supplies a full spec, so a blank form field means "clear it", not "leave the
        // Spec row's current value alone" (which is what an omitted/undefined key means under
        // the core's PATCH semantics; see SaveSpecDetailSpecPatch's own doc comment).
        min: input.spec.min ?? null,
        max: input.spec.max ?? null,
        default: input.spec.default ?? null,
        formatPlaceholder: input.spec.formatPlaceholder ?? null,
        ...(input.spec.logic !== undefined ? { logic: input.spec.logic } : {}),
      },
    },
    { unlinkSharedSpec: options.unlinkSharedSpec, expectedContentVersion: options.expectedContentVersion },
  );
  if (!result.success) return result;
  // Always non-null: this wrapper always supplies `spec` in the patch, so the core always
  // upserts a Spec row and returns it. A null here would be a core bug, not a valid outcome
  // of this call shape.
  if (!result.data.spec) return { success: false, error: 'unexpected' };

  revalidatePath('/', 'layout');
  return { success: true, data: { node: result.data.node, spec: result.data.spec, plainRuleCodes: result.data.plainRuleCodes } };
});

// Author-triggered only (the editor's "convert to references" button) -- hand-typed codes are
// never rewritten implicitly. Goes through saveSpecDetailCore, so a revision is written and an
// approved screen is refused exactly like a normal save.
export const linkPlainRuleCodes = withUsage('linkPlainRuleCodes', async (
  nodeId: string,
): Promise<ActionResult<{ node: NodeDTO; spec: SpecDetailDTO; plainRuleCodes: PlainRuleCodeHit[] }>> => {
  const auth = await tryAuthorize({ nodeId }, ['editor']);
  if (!auth.ok) return { success: false, error: auth.error };
  const result = await linkPlainRuleCodesCore(auth.user, nodeId);
  if (!result.success) return result;
  if (!result.data.spec) return { success: false, error: 'unexpected' };
  revalidatePath('/', 'layout');
  return { success: true, data: { node: result.data.node, spec: result.data.spec, plainRuleCodes: result.data.plainRuleCodes } };
});
