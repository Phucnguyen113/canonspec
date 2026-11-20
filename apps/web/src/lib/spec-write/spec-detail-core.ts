// Extracted from lib/actions/spec-detail.ts's saveSpecDetail (2026-08-27-mcp-write-tools,
// phase 2). Locking/tx shape unchanged from the action; the one real behavior addition is
// PATCH semantics -- every field optional, merged against the CURRENT Node+Spec rows inside
// the locked transaction (never a stale pre-lock read), so a partial agent write can't clobber
// fields it never read. The UI wrapper (spec-detail.ts) always supplies every field, so its
// observable behavior is unchanged: a "full patch" merges to the same result a full overwrite
// always produced.
import 'server-only';
import { prisma, type PrismaTx } from '@/lib/prisma';
import { resolveOpenChangeRequestId } from '@/lib/change-request/members';
import { Prisma } from '@/generated/prisma/client';
import type { SessionUser } from '@/lib/auth-guard';
import { assertScreenEditable } from '@/lib/screen-editable';
import { NODE_STATUSES, toNodeDTO, toSpecDetailDTO, type NodeDTO, type NodeStatus, type SpecDetailDTO } from '@/lib/node-dto';
import { ITEM_TYPES, findPlainRuleCodes, locHasText, mergeLoc, specLanguageLabel, type ItemType, type Loc, type SpecRevisionSnapshot, type LocMap, type PlainRuleCodeHit } from '@canonspec/shared';
import { primaryLanguageFor } from '@/lib/spec-write/project-language';
import type { ActionResult } from './action-result';
import { assertMayPublishScope, assertNodeIncluded, BusinessError, classifySpecWriteError, SharedSpecEditBlockedError, SpecConflictError } from './errors';
import { runFingerprintGatedMutation } from './fingerprint-gate';
import { publishScreenChange } from '@/lib/realtime/publish-screen';
import { viaOf } from '@/lib/realtime/publish';
import { versionContextOf, withScreenVersions } from '@/lib/screen-versions/record';

export interface SaveSpecDetailSpecPatch {
  required?: boolean;
  /** `undefined` (key absent) = leave unchanged; `null` or a string = set (trimmed to `null`
   * if blank) -- same absent/null-vs-value convention as `SaveSpecDetailPatch.sectionId`.
   * Callers that always fully specify a spec (the UI wrapper, restoreRevision) must send
   * `null` for a field the form left blank, never omit the key -- omitting it means "don't
   * touch", not "clear", under PATCH semantics. */
  min?: string | null;
  max?: string | null;
  default?: string | null;
  formatPlaceholder?: string | null;
  logic?: LocMap;
}

export interface SaveSpecDetailPatch {
  itemName?: LocMap;
  itemType?: ItemType;
  /** `undefined` = leave unchanged; `null` = explicitly clear the section. */
  sectionId?: string | null;
  status?: NodeStatus;
  /** `undefined` = don't touch the Spec row at all; `{}` (or any patch with the same net
   * effect as no fields) is rejected as a no-op alongside an otherwise-empty top-level patch. */
  spec?: SaveSpecDetailSpecPatch;
}

export interface SaveSpecDetailCoreOptions {
  /** Screen-level hash from get_screen_spec -- checked inside the tx, under the lock.
   * `undefined` (every UI call) skips the fingerprint gate entirely, at zero query cost. */
  expectedFingerprint?: string;
  /** MCP-only: reject a write against an `include=false` node (see errors.ts). */
  requireIncluded?: boolean;
  /** True for the agent API. Blocks a machine from publishing a business-logic item by writing
   * its `status` -- see assertMayPublishScope in errors.ts for why that is a gate at all. */
  machineWrite?: boolean;
  /** `Node.contentVersion` the caller last saw (the UI form). Checked inside the tx after the
   * screen lock; a mismatch throws SpecConflictError (`SPEC_CONFLICT`) before anything is
   * written. `undefined` (MCP, restore, link-codes) skips the check. */
  expectedContentVersion?: number;
  /** Overrides how realtime events attribute this write (see viaOf). linkPlainRuleCodesCore
   * passes `'ui'` although it sets `expectedFingerprint` internally. */
  via?: 'ui' | 'agent';
  /** 2026-08-29-shared-spec-reuse, phase 3: a patch with `spec.logic` on a node linked to a
   * SharedSpec is rejected (SharedSpecEditBlockedError) unless this is `true` -- in which case
   * the link is cleared in the SAME upsert that writes the new logic, atomically. Only
   * `restoreSpecRevision` (lib/actions/spec-revisions.ts) sets this: restoring an old revision
   * means "this node goes back to its own content", which is a real conflict with "this
   * node's content follows a shared spec" -- unlinking is the correct semantics, and it must
   * not be a separate pre-step (that would be check-then-act: a save that fails validation
   * after an earlier, separate unlink would leave the node unlinked with nothing restored). No
   * other caller should ever set this -- it exists to serve exactly one call site. */
  unlinkSharedSpec?: boolean;
  /** Why this write happened, stored on the screen version it lands in (MCP's `reason`). */
  versionReason?: string | null;
}

export interface SaveSpecDetailCoreData {
  node: NodeDTO;
  /** `null` when this patch never touched `spec` and the node has no Spec row yet -- see the
   * PATCH × missing-Spec-row policy below. */
  spec: SpecDetailDTO | null;
  newFingerprint?: string;
  /** Hand-typed `BR-n` codes in the saved logic (any language, merged by code). Empty when the
   * node has no logic of its own (no Spec, or it follows a SharedSpec). Never rewritten here. */
  plainRuleCodes: PlainRuleCodeHit[];
}

/** Hand-typed rule codes in a node's current logic, matched against the rules of its screen.
 * A code that matches the node itself is dropped (no self-reference). */
export async function scanPlainRuleCodes(nodeId: string): Promise<PlainRuleCodeHit[]> {
  const node = await prisma.node.findUnique({ where: { id: nodeId }, select: { screenId: true, spec: { select: { logic: true, sharedSpecId: true } } } });
  if (!node?.spec || node.spec.sharedSpecId) return [];
  const rules = await prisma.node.findMany({
    where: { screenId: node.screenId, specScope: 'screen', ruleNumber: { not: null } },
    select: { id: true, ruleNumber: true, itemName: true },
  });
  const refs = rules.map((r) => ({ id: r.id, ruleNumber: r.ruleNumber as number, name: r.itemName as unknown as LocMap }));
  const merged = new Map<string, PlainRuleCodeHit>();
  for (const text of Object.values(node.spec.logic as unknown as LocMap)) {
    if (!text) continue;
    for (const hit of findPlainRuleCodes(text, refs)) {
      // A rule naming its own code is not a reference to convert: a self-ref only loops back.
      if (hit.match?.id === nodeId) continue;
      if (!merged.has(hit.code)) merged.set(hit.code, hit);
    }
  }
  return [...merged.values()];
}

function trimOrNull(value?: string | null): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function isNoOpPatch(patch: SaveSpecDetailPatch): boolean {
  const touchesNode = patch.itemName !== undefined || patch.itemType !== undefined || patch.sectionId !== undefined || patch.status !== undefined;
  if (touchesNode) return false;
  if (patch.spec === undefined) return true;
  return Object.keys(patch.spec).length === 0;
}

function isContentPatch(patch: SaveSpecDetailPatch): boolean {
  return patch.itemName !== undefined || patch.itemType !== undefined || patch.sectionId !== undefined || (patch.spec !== undefined && Object.keys(patch.spec).length > 0);
}

export interface SaveSpecDetailTxData {
  node: NodeDTO;
  spec: SpecDetailDTO | null;
}

/** Body of saveSpecDetailCore's transaction, from the `currentNode` read through revision and
 * publish. The caller owns the transaction, the screen lock and the fingerprint gate. */
export async function applySpecDetailPatchInTx(
  tx: PrismaTx,
  actor: SessionUser,
  nodeId: string,
  patch: SaveSpecDetailPatch,
  options: { requireIncluded?: boolean; machineWrite?: boolean; unlinkSharedSpec?: boolean; via: 'ui' | 'agent' },
): Promise<SaveSpecDetailTxData> {
  const currentNode = await tx.node.findUniqueOrThrow({ where: { id: nodeId } });
  assertNodeIncluded(currentNode, options.requireIncluded);

  // Cross-screen sectionId guard -- the DB FK doesn't enforce that a Node's Section
  // belongs to the same Screen (schema.prisma's Node comment).
  const sectionId = patch.sectionId !== undefined ? patch.sectionId : currentNode.sectionId;
  if (sectionId) {
    const section = await tx.section.findUnique({ where: { id: sectionId } });
    if (!section || section.screenId !== currentNode.screenId) {
      throw new BusinessError('That section does not belong to this screen.');
    }
  }

  // Merged, not replaced: the form only submits the languages it rendered, so a project
  // that dropped a language would lose that text on the next edit of any item.
  const itemName = patch.itemName
    ? mergeLoc(currentNode.itemName as unknown as LocMap, patch.itemName)
    : (currentNode.itemName as unknown as LocMap);
  const itemType = patch.itemType ?? currentNode.itemType;
  assertMayPublishScope(currentNode, patch.status, options.machineWrite);
  const status = patch.status ?? currentNode.status;

  const updatedNode = await tx.node.update({
    where: { id: nodeId },
    // Content = name/type/section/spec; a status-only patch is not a content write.
    data: { itemName, itemType, sectionId, status, ...(isContentPatch(patch) ? { contentVersion: { increment: 1 } } : {}) },
  });

  const currentSpec = await tx.spec.findUnique({ where: { nodeId }, include: { sharedSpec: true } });

  let updatedSpecRow: Awaited<ReturnType<typeof tx.spec.upsert>> | null = null;
  if (patch.spec && Object.keys(patch.spec).length > 0) {
    const specPatch = patch.spec;
    const required = specPatch.required ?? currentSpec?.required;
    const logic = specPatch.logic
      ? mergeLoc(currentSpec?.logic as unknown as LocMap | undefined, specPatch.logic)
      : (currentSpec?.logic as unknown as LocMap | undefined);
    // PATCH x missing-Spec-row policy: a node with no Spec row yet needs a full
    // baseline on its first spec write -- merging a partial patch against a
    // fabricated empty row would silently create a half-specified item the caller
    // never intended.
    if (required === undefined || logic === undefined) {
      throw new BusinessError('this item has no spec yet -- the first spec write must include required and logic');
    }
    const min = specPatch.min !== undefined ? trimOrNull(specPatch.min) : (currentSpec?.min ?? null);
    const max = specPatch.max !== undefined ? trimOrNull(specPatch.max) : (currentSpec?.max ?? null);
    const defaultValue = specPatch.default !== undefined ? trimOrNull(specPatch.default) : (currentSpec?.default ?? null);
    const formatPlaceholder =
      specPatch.formatPlaceholder !== undefined ? trimOrNull(specPatch.formatPlaceholder) : (currentSpec?.formatPlaceholder ?? null);

    // shared-spec-reuse guard (phase 3): a patch that actually TOUCHES logic on a
    // linked node either unlinks atomically (opt-in below) or is rejected outright -- a
    // patch that never touches logic (specPatch.logic === undefined) is unaffected, so
    // e.g. flipping `required` on a linked node keeps working exactly as before.
    const clearsLink = Boolean(currentSpec?.sharedSpecId) && specPatch.logic !== undefined;
    if (clearsLink && !options.unlinkSharedSpec) {
      throw new SharedSpecEditBlockedError();
    }

    updatedSpecRow = await tx.spec.upsert({
      where: { nodeId },
      create: { nodeId, required, min, max, default: defaultValue, formatPlaceholder, logic: logic as unknown as Prisma.InputJsonValue },
      update: {
        required,
        min,
        max,
        default: defaultValue,
        formatPlaceholder,
        // Only include `logic` in the WRITE when the patch actually asked to change it
        // (phase 4): omitting it here is a no-op for the DB value either way (Prisma
        // just leaves the column as-is, same value `logic` already resolved to above),
        // but it's what lets lib/prisma.ts's structural guard tell "no change requested"
        // apart from "actually rewriting" -- rewriting the same value unconditionally
        // would look identical, from the guard's point of view, to silently dropping the
        // link's content in sync, on a currently-linked row.
        ...(specPatch.logic !== undefined ? { logic: logic as unknown as Prisma.InputJsonValue } : {}),
        ...(clearsLink ? { sharedSpecId: null } : {}),
      },
      include: { sharedSpec: true },
    });
  }

  // Revision snapshot reflects "what this save produced", i.e. the full merged
  // result -- not just the patched fields. Skipped only when there is truly nothing
  // spec-shaped to snapshot (a node-only patch on a node with no Spec row yet); every
  // UI call always supplies spec, so this branch never fires for the UI path.
  const revisionSpecRow = updatedSpecRow ?? currentSpec;
  if (revisionSpecRow) {
    const revisionSnapshot: SpecRevisionSnapshot = {
      itemName,
      itemType: itemType as ItemType,
      sectionId,
      status: status as NodeStatus,
      // Not patchable here -- carried through so this snapshot stays comparable with the
      // ones setSpecScopeCore writes; omitting it would make the next diff report a
      // phantom scope change (diffLevel unions both snapshots' key sets).
      specScope: currentNode.specScope,
      spec: {
        required: revisionSpecRow.required,
        min: revisionSpecRow.min,
        max: revisionSpecRow.max,
        default: revisionSpecRow.default,
        formatPlaceholder: revisionSpecRow.formatPlaceholder,
        logic: revisionSpecRow.logic as unknown as Loc,
      },
    };
    const changeRequestId = await resolveOpenChangeRequestId(tx, { kind: 'screen', targetId: currentNode.screenId });
    await tx.specRevision.create({
      data: { nodeId, actorId: actor.id, changeRequestId, data: revisionSnapshot as unknown as Prisma.InputJsonValue },
    });
  }

  await publishScreenChange(tx, currentNode.screenId, 'node.updated', { userId: actor.id, via: options.via }, [nodeId]);

  return { node: toNodeDTO(updatedNode), spec: updatedSpecRow ? toSpecDetailDTO(updatedSpecRow) : (currentSpec ? toSpecDetailDTO(currentSpec) : null) };
}

export async function saveSpecDetailCore(
  actor: SessionUser,
  nodeId: string,
  patch: SaveSpecDetailPatch,
  options: SaveSpecDetailCoreOptions = {},
): Promise<ActionResult<SaveSpecDetailCoreData>> {
  try {
    if (isNoOpPatch(patch)) {
      return { success: false, error: 'patch contains no fields to update' };
    }
    if (patch.itemName) {
      // Checked against the MERGED result, not the patch: a patch naming only Japanese is a
      // legitimate edit on an item whose Vietnamese is already written, and demanding the
      // primary language in every patch would make a caller re-send content it is not touching.
      const primaryLanguage = await primaryLanguageFor(prisma, { nodeId });
      const existing = await prisma.node.findUniqueOrThrow({ where: { id: nodeId }, select: { itemName: true } });
      if (!locHasText(mergeLoc(existing.itemName as unknown as LocMap, patch.itemName), primaryLanguage)) {
        return { success: false, error: `Name is required in ${specLanguageLabel(primaryLanguage)}` };
      }
    }
    if (patch.itemType !== undefined && !ITEM_TYPES.includes(patch.itemType)) {
      return { success: false, error: `Invalid item type: "${patch.itemType}"` };
    }
    if (patch.status !== undefined && !NODE_STATUSES.includes(patch.status)) {
      return { success: false, error: `Invalid status: "${patch.status}"` };
    }

    // Pre-tx lookup only to learn screenId for the lock call below -- the authoritative read
    // used for merging happens AFTER the lock, inside the tx (see currentNode below).
    const existingNode = await prisma.node.findUniqueOrThrow({ where: { id: nodeId } });

    const { data, newFingerprint } = await prisma.$transaction(async (tx) => {
      await assertScreenEditable(tx, existingNode.screenId);

      // Checked before the fingerprint gate (as ever): a stale fingerprint on an excluded or
      // conflicting node reports the node problem first. The InTx body re-reads under the same lock.
      const lockedNode = await tx.node.findUniqueOrThrow({ where: { id: nodeId } });
      assertNodeIncluded(lockedNode, options.requireIncluded);
      if (options.expectedContentVersion !== undefined && options.expectedContentVersion !== lockedNode.contentVersion) {
        throw new SpecConflictError();
      }

      // Outside the gate, so the gate's fingerprint and snapshot stay as they are.
      return withScreenVersions(tx, [existingNode.screenId], versionContextOf(actor.id, options), () =>
        runFingerprintGatedMutation(tx, existingNode.screenId, options.expectedFingerprint, () =>
          applySpecDetailPatchInTx(tx, actor, nodeId, patch, {
            requireIncluded: options.requireIncluded,
            machineWrite: options.machineWrite,
            unlinkSharedSpec: options.unlinkSharedSpec,
            via: viaOf(options),
          }),
        ),
      );
    });

    // Advisory and read-only: the write above is already committed, so a failing scan must never
    // turn it into an error (the UI would show a failure, MCP's fingerprint already moved).
    let plainRuleCodes: PlainRuleCodeHit[] = [];
    try {
      plainRuleCodes = await scanPlainRuleCodes(nodeId);
    } catch (scanErr) {
      console.error('[spec-write:saveSpecDetailCore] plain rule code scan failed', scanErr);
    }
    return { success: true, data: { ...data, newFingerprint, plainRuleCodes } };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'saveSpecDetailCore') };
  }
}
