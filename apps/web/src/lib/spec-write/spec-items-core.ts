// Extracted from lib/actions/spec-items.ts (2026-08-27-mcp-write-tools, phase 2) --
// createSpecItem/deleteSpecItem/reAnchorSpecItem/unanchorSpecItem. `confirmAnchor` stays in
// the action file's concern; its core lives at the bottom of this file. Agent anchors land
// 'suggested'; an agent confirms only through confirm_anchors (confirmAnchorsByAgentCore).
import 'server-only';
import { prisma, type PrismaTx } from '@/lib/prisma';
import { resolveOpenChangeRequestId } from '@/lib/change-request/members';
import { Prisma } from '@/generated/prisma/client';
import type { SessionUser } from '@/lib/auth-guard';
import { assertScreenEditable } from '@/lib/screen-editable';
import { primaryLanguageFor } from '@/lib/spec-write/project-language';
import { nextRuleNumber } from '@/lib/spec-write/rule-number';
import { NODE_STATUSES, toNodeDTO, type NodeDTO, type NodeStatus } from '@/lib/node-dto';
import { ITEM_TYPES, SPEC_SCOPES, locHasText, specLanguageLabel, type BBoxPercent, type ItemType, type Loc, type SpecRevisionSnapshot, type SpecScope, type LocMap } from '@canonspec/shared';
import type { ActionResult } from './action-result';
import {
  assertFigmaLinkNotDroppedSilently,
  assertNodeAnchorable,
  assertNodeIncluded,
  ExcludedNodeError,
  BusinessError,
  classifySpecWriteError,
} from './errors';
import { runFingerprintGatedMutation } from './fingerprint-gate';
import { publishScreenChange } from '@/lib/realtime/publish-screen';
import { viaOf } from '@/lib/realtime/publish';
import { versionContextOf, withScreenVersions } from '@/lib/screen-versions/record';

// No Spec row exists yet at create time (this file never creates one -- that's
// saveSpecDetailCore's job) -- the mốc-0 revision snapshots the empty defaults a fresh item's
// spec panel actually shows, so the first real save's diff has a meaningful baseline.
// Exported for the board's bulk status action (lib/actions/spec-items.ts), which snapshots
// spec-less nodes the same way -- a second copy of these defaults would drift from this one.
export const EMPTY_SPEC_SNAPSHOT: SpecRevisionSnapshot['spec'] = {
  required: false,
  min: null,
  max: null,
  default: null,
  formatPlaceholder: null,
  logic: {},
};

// Matches the densest real screen (75 items) with headroom; see setSpecScopeCore.
// Exported because the board's bulk anchor-confirm and status actions (lib/actions/spec-items.ts)
// hold the same Screen row lock for the same reason and must not drift to a second number.
export const MAX_SCOPE_BATCH = 200;

interface CoreOptions {
  expectedFingerprint?: string;
  requireIncluded?: boolean;
  /** Overrides how realtime events attribute the write (see viaOf in realtime/publish.ts). */
  via?: 'ui' | 'agent';
  /** MCP-only opt-in, read by reAnchorSpecItemCore alone -- see assertFigmaLinkNotDroppedSilently. */
  requireExplicitFigmaLink?: boolean;
  /** Why this write happened, stored on the screen version it lands in (MCP's `reason`). Read by
   * the content cores only; anchor-only cores record no version. */
  versionReason?: string | null;
}

// ---- createSpecItemCore ---------------------------------------------------------------------

export type CreateSpecItemInput = {
  itemName: LocMap;
  itemType: ItemType;
  bbox?: BBoxPercent;
  designId?: string;
  figmaNodeId?: string;
  zOrder?: number;
  poolVersion?: string;
  // Defaults to 'node'. 'screen' creates a business-logic item, which by definition has no
  // anchor -- combining it with a bbox is rejected below rather than silently ignored.
  specScope?: SpecScope;
};

export interface CreateSpecItemCoreData {
  node: NodeDTO;
  newFingerprint?: string;
}

/** What createSpecItemCore resolves (validation, design/candidate lookups) before its transaction. */
export interface PreparedSpecItemCreate {
  itemName: LocMap;
  itemType: ItemType;
  specScope: SpecScope;
  figmaNodeId: string | null;
  figmaName: string | null;
  textContent: string | null;
  figmaComponentId: string | null;
  /** Present iff the item is anchored to a design (confirmed, human-anchored). */
  anchor?: { bbox: Prisma.InputJsonValue; designId: string };
  zOrder: number;
}

/** Body of createSpecItemCore's transaction. The caller owns the transaction, the screen lock and
 * the fingerprint gate; input is already validated. */
export async function createSpecItemInTx(
  tx: PrismaTx,
  actor: SessionUser,
  screenId: string,
  input: PreparedSpecItemCreate,
  via: 'ui' | 'agent',
): Promise<NodeDTO> {
  const { itemName, itemType, specScope, anchor } = input;
  const maxBadge = await tx.node.aggregate({ where: { screenId }, _max: { badgeNumber: true } });
  const badgeNumber = (maxBadge._max.badgeNumber ?? 0) + 1;

  const ruleNumber = specScope === 'screen' ? await nextRuleNumber(tx, screenId) : null;

  const created = await tx.node.create({
    data: {
      screenId,
      figmaNodeId: input.figmaNodeId,
      figmaName: input.figmaName,
      textContent: input.textContent,
      figmaComponentId: input.figmaComponentId,
      ...(anchor ?? {}),
      zOrder: input.zOrder,
      badgeNumber,
      itemName,
      itemType,
      include: true,
      anchorStatus: anchor ? 'confirmed' : 'none',
      // A click-created anchor is a person's. The agent path never creates one confirmed.
      anchorConfirmedVia: anchor ? 'human' : null,
      anchorReviewNote: null,
      specScope,
      ruleNumber,
    },
  });

  const baseline: SpecRevisionSnapshot = {
    itemName,
    itemType,
    sectionId: null, // sectionId isn't settable at create time -- only saveSpecDetailCore assigns one
    status: 'draft',
    specScope,
    spec: EMPTY_SPEC_SNAPSHOT,
  };
  const changeRequestId = await resolveOpenChangeRequestId(tx, { kind: 'screen', targetId: screenId });
  await tx.specRevision.create({
    data: { nodeId: created.id, actorId: actor.id, changeRequestId, data: baseline as unknown as Prisma.InputJsonValue },
  });

  await publishScreenChange(tx, screenId, 'node.created', { userId: actor.id, via }, [created.id]);

  return toNodeDTO(created);
}

export async function createSpecItemCore(
  actor: SessionUser,
  screenId: string,
  input: CreateSpecItemInput,
  options: CoreOptions = {},
): Promise<ActionResult<CreateSpecItemCoreData>> {
  try {
    const { itemName, itemType, bbox, designId, figmaNodeId, zOrder, poolVersion } = input;
    const specScope: SpecScope = input.specScope ?? 'node';
    const primaryLanguage = await primaryLanguageFor(prisma, { screenId });
    if (!locHasText(itemName, primaryLanguage)) {
      return { success: false, error: `Name is required in ${specLanguageLabel(primaryLanguage)}` };
    }
    if (!ITEM_TYPES.includes(itemType)) {
      return { success: false, error: `Invalid item type: "${itemType}"` };
    }
    if (!SPEC_SCOPES.includes(specScope)) {
      return { success: false, error: `Invalid spec scope: "${specScope}"` };
    }
    if (bbox && !designId) {
      return { success: false, error: 'A design must be specified when anchoring an item to a bbox.' };
    }
    // anchorStatus is derived from `bbox` alone below, with no knowledge of scope, and the
    // board's create form always posts the drawn bbox -- so without this a single interaction
    // ("drag a box, then pick scope Logic in the modal") mints an item that lands in BOTH
    // bundle.nodes and bundle.logic: an image hotspot on a rule that has no visual location.
    if (specScope === 'screen' && (bbox || designId || figmaNodeId)) {
      return { success: false, error: 'A business-logic item cannot be anchored to the design.' };
    }

    const screen = await prisma.screen.findUniqueOrThrow({ where: { id: screenId } });
    let design = null;
    let snapshot = null;
    if (designId) {
      design = await prisma.design.findUnique({ where: { id: designId } });
      if (!design || design.screenId !== screen.id) {
        return { success: false, error: 'That design does not belong to this screen.' };
      }
      snapshot = await prisma.figmaSnapshot.findUnique({ where: { designId: design.id } });
    }

    if (bbox && snapshot) {
      if (!poolVersion) {
        return { success: false, error: 'Missing pool version for the anchored design. Reload the page and try again.' };
      }
      if (new Date(poolVersion).getTime() !== snapshot.poolVersion.getTime()) {
        return { success: false, error: 'This design was resynced from Figma since you loaded the page. Reload before anchoring.' };
      }
    }

    let figmaName: string | null = null;
    let textContent: string | null = null;
    let figmaComponentId: string | null = null;
    let candidateZOrder: number | undefined;
    if (figmaNodeId && snapshot) {
      const candidate = await prisma.figmaCandidate.findUnique({
        where: { snapshotId_figmaNodeId: { snapshotId: snapshot.id, figmaNodeId } },
      });
      if (candidate) {
        figmaName = candidate.figmaName;
        textContent = candidate.textContent;
        figmaComponentId = candidate.figmaComponentId;
        candidateZOrder = candidate.zOrder;
      }
    }

    let anchor: { bbox: Prisma.InputJsonValue; designId: string } | undefined;
    if (bbox) {
      if (!design) {
        return { success: false, error: 'A design must be specified when anchoring an item to a bbox.' };
      }
      anchor = { bbox: bbox as unknown as Prisma.InputJsonValue, designId: design.id };
    }

    const prepared: PreparedSpecItemCreate = {
      itemName,
      itemType,
      specScope,
      figmaNodeId: figmaNodeId ?? null,
      figmaName,
      textContent,
      figmaComponentId,
      anchor,
      zOrder: zOrder ?? candidateZOrder ?? 0,
    };
    const { data, newFingerprint } = await prisma.$transaction(async (tx) => {
      await assertScreenEditable(tx, screen.id);

      return withScreenVersions(tx, [screen.id], versionContextOf(actor.id, options), () =>
        runFingerprintGatedMutation(tx, screen.id, options.expectedFingerprint, () =>
          createSpecItemInTx(tx, actor, screen.id, prepared, viaOf(options)),
        ),
      );
    });

    return { success: true, data: { node: data, newFingerprint } };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      // Node keeps @@unique([designId, figmaNodeId]) post-pivot as "a candidate anchors at
      // most one spec item" (schema.prisma comment) -- a second create against the same
      // figmaNodeId on the same design hits this at the DB level.
      if (err.code === 'P2002') {
        return { success: false, error: 'This Figma candidate is already anchored to another spec item.' };
      }
      // The design was validated above but can be deleted (deleteDesign) in the window
      // between that check and this insert -- the FK on Node.designId then rejects the
      // write instead of silently anchoring to a design that no longer exists.
      if (err.code === 'P2003') {
        return { success: false, error: 'That design was deleted while creating this item. Please try again.' };
      }
    }
    return { success: false, error: classifySpecWriteError(err, 'createSpecItemCore') };
  }
}

// ---- deleteSpecItemCore ---------------------------------------------------------------------

export interface DeleteSpecItemCoreData {
  id: string;
  newFingerprint?: string;
}

export async function deleteSpecItemCore(
  actor: SessionUser,
  nodeId: string,
  options: CoreOptions = {},
): Promise<ActionResult<DeleteSpecItemCoreData>> {
  try {
    const existingNode = await prisma.node.findUniqueOrThrow({ where: { id: nodeId }, select: { screenId: true } });

    const { data, newFingerprint } = await prisma.$transaction(async (tx) => {
      await assertScreenEditable(tx, existingNode.screenId);
      const currentNode = await tx.node.findUniqueOrThrow({ where: { id: nodeId } });
      assertNodeIncluded(currentNode, options.requireIncluded);

      return withScreenVersions(tx, [currentNode.screenId], versionContextOf(actor.id, options), () =>
        runFingerprintGatedMutation(tx, currentNode.screenId, options.expectedFingerprint, async () => {
          await tx.node.delete({ where: { id: nodeId } });
          await publishScreenChange(tx, currentNode.screenId, 'node.deleted', { userId: actor.id, via: viaOf(options) }, [nodeId]);
          return { id: nodeId };
        }),
      );
    });

    return { success: true, data: { ...data, newFingerprint } };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'deleteSpecItemCore') };
  }
}

// ---- reAnchorSpecItemCore ---------------------------------------------------------------------

export type ReAnchorInput = {
  bbox: BBoxPercent;
  designId: string;
  figmaNodeId?: string;
  poolVersion?: string;
};

/** 'ui' = click-to-create/re-anchor picker, a human just chose this -> 'confirmed' (today's
 * exact behavior). 'agent' = MCP's anchor_spec_item (phase 4) -> always 'suggested', same
 * confidence tier as an Excel auto-match; no MCP path can ever produce 'confirmed'. */
export type ReAnchorSource = 'ui' | 'agent';

export interface ReAnchorSpecItemCoreData {
  node: NodeDTO;
  newFingerprint?: string;
}

/** Writes a node's anchor. 'confirmed' records a human confirmation (`anchorConfirmedVia
 * 'human'`); 'suggested' clears the provenance. A figmaNodeId found among the snapshot's candidates also brings the
 * candidate's name, text, component id and z-order (and its bbox unless `bbox` is given: the
 * re-anchor picker's box wins). Runs inside the caller's transaction. */
export async function applyAnchorInTx(
  tx: PrismaTx,
  args: {
    nodeId: string;
    designId: string;
    snapshotId: string | null;
    figmaNodeId: string | null;
    anchorStatus: 'suggested' | 'confirmed';
    bbox?: BBoxPercent;
  },
) {
  const { nodeId, designId, snapshotId, figmaNodeId, anchorStatus } = args;
  const candidate =
    figmaNodeId && snapshotId
      ? await tx.figmaCandidate.findUnique({ where: { snapshotId_figmaNodeId: { snapshotId, figmaNodeId } } })
      : null;
  const bbox = args.bbox ?? (candidate?.bbox as unknown as BBoxPercent | undefined);
  if (!bbox) throw new Error('applyAnchorInTx: no bbox (pass one, or a figmaNodeId that has a candidate)');
  return tx.node.update({
    where: { id: nodeId },
    data: {
      designId,
      bbox: bbox as unknown as Prisma.InputJsonValue,
      ...(candidate ? { zOrder: candidate.zOrder } : {}),
      figmaNodeId: figmaNodeId ?? null,
      figmaName: candidate?.figmaName ?? null,
      textContent: candidate?.textContent ?? null,
      figmaComponentId: candidate?.figmaComponentId ?? null,
      anchorStatus,
      // Moving an anchor voids whoever vouched for the old one. 'confirmed' here only ever comes
      // from a person's click (re-anchor picker); agents and auto-anchor land 'suggested'.
      anchorConfirmedVia: anchorStatus === 'confirmed' ? 'human' : null,
      anchorReviewNote: null,
    },
  });
}

export async function reAnchorSpecItemCore(
  actor: SessionUser,
  nodeId: string,
  input: ReAnchorInput,
  source: ReAnchorSource,
  options: CoreOptions = {},
): Promise<ActionResult<ReAnchorSpecItemCoreData>> {
  try {
    const { bbox, designId, figmaNodeId, poolVersion } = input;
    const existingNode = await prisma.node.findUniqueOrThrow({ where: { id: nodeId } });
    const design = await prisma.design.findUnique({ where: { id: designId } });
    if (!design || design.screenId !== existingNode.screenId) {
      return { success: false, error: 'That design does not belong to this screen.' };
    }
    const snapshot = await prisma.figmaSnapshot.findUnique({ where: { designId } });

    if (snapshot) {
      if (!poolVersion) {
        return { success: false, error: 'Missing pool version for the anchored design. Reload the page and try again.' };
      }
      if (new Date(poolVersion).getTime() !== snapshot.poolVersion.getTime()) {
        return { success: false, error: 'This design was resynced from Figma since you loaded the page. Reload before anchoring.' };
      }
    }

    const { data, newFingerprint } = await prisma.$transaction(async (tx) => {
      await assertScreenEditable(tx, existingNode.screenId);
      const currentNode = await tx.node.findUniqueOrThrow({ where: { id: nodeId } });
      assertNodeIncluded(currentNode, options.requireIncluded);
      assertNodeAnchorable(currentNode);
      // Checked against the row read INSIDE the transaction, not a pre-read one: a link
      // created between the caller's read and this write is caught too, with no second query.
      assertFigmaLinkNotDroppedSilently(currentNode, figmaNodeId, options.requireExplicitFigmaLink);

      return runFingerprintGatedMutation(tx, currentNode.screenId, options.expectedFingerprint, async () => {
        const updated = await applyAnchorInTx(tx, {
          nodeId,
          designId,
          snapshotId: snapshot?.id ?? null,
          figmaNodeId: figmaNodeId ?? null,
          anchorStatus: source === 'agent' ? 'suggested' : 'confirmed',
          bbox,
        });
        await publishScreenChange(tx, currentNode.screenId, 'node.updated', { userId: actor.id, via: viaOf(options) }, [nodeId]);
        return toNodeDTO(updated);
      });
    });

    return { success: true, data: { node: data, newFingerprint } };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return { success: false, error: 'This Figma candidate is already anchored to another spec item.' };
    }
    return { success: false, error: classifySpecWriteError(err, 'reAnchorSpecItemCore') };
  }
}

// ---- unanchorSpecItemCore ---------------------------------------------------------------------

export interface UnanchorSpecItemCoreData {
  node: NodeDTO;
  newFingerprint?: string;
}

export async function unanchorSpecItemCore(
  actor: SessionUser,
  nodeId: string,
  options: CoreOptions = {},
): Promise<ActionResult<UnanchorSpecItemCoreData>> {
  try {
    const existingNode = await prisma.node.findUniqueOrThrow({ where: { id: nodeId }, select: { screenId: true } });

    const { data, newFingerprint } = await prisma.$transaction(async (tx) => {
      await assertScreenEditable(tx, existingNode.screenId);
      const currentNode = await tx.node.findUniqueOrThrow({ where: { id: nodeId } });
      assertNodeIncluded(currentNode, options.requireIncluded);
      // Not assertNodeAnchorable: its message tells the caller to change the scope back so they
      // can anchor, which is backwards advice for a request to REMOVE an anchor. A screen-scoped
      // item has none to remove, so this is a no-op the caller should know about, not an attempt
      // to do something forbidden.
      if (currentNode.specScope === 'screen') {
        throw new BusinessError('This is a business-logic item -- it has no anchor to remove.');
      }

      return runFingerprintGatedMutation(tx, currentNode.screenId, options.expectedFingerprint, async () => {
        const updated = await tx.node.update({
          where: { id: nodeId },
          data: { bbox: Prisma.DbNull, designId: null, figmaNodeId: null, anchorStatus: 'none', anchorConfirmedVia: null, anchorReviewNote: null },
        });
        await publishScreenChange(tx, currentNode.screenId, 'node.updated', { userId: actor.id, via: viaOf(options) }, [nodeId]);
        return toNodeDTO(updated);
      });
    });

    return { success: true, data: { node: data, newFingerprint } };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'unanchorSpecItemCore') };
  }
}

// ---- setSpecScopeCore -----------------------------------------------------------------------

export interface SetSpecScopeCoreData {
  nodes: NodeDTO[];
  newFingerprint?: string;
}

/**
 * Reclassifies one or many items between 'node' and 'screen' scope. Bulk by design: the first
 * real use is splitting a screen's whole unanchored backlog in one action, and a per-item loop
 * would leave a half-converted screen on any mid-way failure.
 *
 * `screenId` is an explicit parameter rather than being read from the first node: a Server
 * Action is a plain HTTP endpoint, `nodeIds` is fully client-controlled, and this app has no
 * project-level ACL -- so the ids are re-read scoped to the screen and the whole batch is
 * rejected if any id falls outside it. Scoping to one screen also means one
 * `assertScreenEditable` lock instead of N in array order, which two concurrent overlapping
 * batches could otherwise take in opposite orders and deadlock on.
 *
 * Converting node -> screen clears `bbox`/`designId` and resets `anchorStatus`, but keeps
 * `figmaNodeId`, `itemType` and `badgeNumber`. That is the deliberate difference from
 * `unanchorSpecItemCore`, which nulls `figmaNodeId` too:
 *   - `SpecRevisionSnapshot` (packages/shared/loc-diff.ts) carries no anchor fields, so a
 *     revision alone cannot restore an anchor -- `figmaNodeId` is the only thing that makes
 *     the reverse conversion re-anchorable rather than a manual hunt on the design. Best
 *     effort, not a reservation: the board's pick pool is bbox-filtered, so a converted item
 *     stops claiming its candidate and another item may take it meanwhile -- the reverse
 *     conversion then fails re-anchoring with the existing "already anchored to another spec
 *     item" message rather than corrupting anything.
 *   - Keeping it is safe because every consumer of `Node.figmaNodeId` either filters by
 *     `designId` (design-drift, design-resync/reconcile) or nulls the field on a `designId`
 *     mismatch (excel/import.ts), the board's pick pool is bbox-filtered before it ever
 *     reaches pick-targets' claim map, and `@@unique([designId, figmaNodeId])` never fires
 *     with a null `designId` (Postgres treats NULLs as distinct).
 * `itemType` is kept because nothing consumes it for a screen-scoped item, and forcing it to
 * 'Other' would destroy a curated value the reverse conversion could not restore.
 */
export async function setSpecScopeCore(
  actor: SessionUser,
  screenId: string,
  nodeIds: string[],
  scope: SpecScope,
  options: CoreOptions = {},
): Promise<ActionResult<SetSpecScopeCoreData>> {
  try {
    if (!SPEC_SCOPES.includes(scope)) {
      return { success: false, error: `Invalid spec scope: "${scope}"` };
    }
    if (nodeIds.length === 0) {
      return { success: false, error: 'Select at least one item to change.' };
    }
    const uniqueIds = [...new Set(nodeIds)];
    // Bounded because the whole batch runs inside one interactive transaction holding the
    // Screen row lock, against Prisma's 5s default timeout -- an unbounded list would surface
    // as the generic "write conflict -- retry" (P2028) or, past Postgres's bind-parameter
    // ceiling, as 'unexpected'. Neither tells the caller the real problem. The densest real
    // screen carries 75 items, so this never binds in practice.
    if (uniqueIds.length > MAX_SCOPE_BATCH) {
      return { success: false, error: `Too many items at once -- change at most ${MAX_SCOPE_BATCH} in one go.` };
    }

    const { data, newFingerprint } = await prisma.$transaction(async (tx) => {
      await assertScreenEditable(tx, screenId);

      const rows = await tx.node.findMany({ where: { id: { in: uniqueIds }, screenId } });
      if (rows.length !== uniqueIds.length) {
        // Reject the batch rather than converting the ids that did resolve -- a partial
        // success on a bulk control is indistinguishable from a full one in the UI.
        throw new BusinessError('Some of those items are not on this screen. Reload the page and try again.');
      }

      return withScreenVersions(tx, [screenId], versionContextOf(actor.id, options), () =>
        runFingerprintGatedMutation(tx, screenId, options.expectedFingerprint, async () => {
          for (const row of rows) assertNodeIncluded(row, options.requireIncluded);

          // Set-shaped where possible: every row in a given direction takes the identical patch,
          // so this is a handful of queries regardless of batch size instead of 2N+3 inside a
          // transaction that is holding the Screen lock. Only rows that have never held a BR
          // number are updated one by one (in badge order) to be allocated one; rows that
          // already hold one keep it, so node -> rule -> node -> rule round-trips restore it.
          await tx.node.updateMany({
            where: { id: { in: uniqueIds } },
            data:
              scope === 'screen'
                ? // status resets to 'draft' as well. For a design item, status is not what makes
                  // it customer-visible -- a confirmed anchor is -- so an unanchored item sitting
                  // at 'review' was never in an export. Business-logic items have no anchor, so
                  // status IS their publish gate (build-bundle.ts): converting without this reset
                  // would silently publish half-written text the moment its scope changed.
                  { specScope: scope, bbox: Prisma.DbNull, designId: null, anchorStatus: 'none', anchorConfirmedVia: null, anchorReviewNote: null, status: 'draft' }
                : { specScope: scope },
          });
          if (scope === 'screen') {
            const unnumbered = rows
              .filter((row) => row.ruleNumber == null)
              .sort((a, b) => a.badgeNumber - b.badgeNumber || a.id.localeCompare(b.id));
            if (unnumbered.length > 0) {
              let next = await nextRuleNumber(tx, screenId);
              for (const row of unnumbered) {
                await tx.node.update({ where: { id: row.id }, data: { ruleNumber: next++ } });
              }
            }
          }
          const updatedRows = await tx.node.findMany({ where: { id: { in: uniqueIds } } });
          const specs = await tx.spec.findMany({ where: { nodeId: { in: uniqueIds } } });
          const specByNodeId = new Map(specs.map((sp) => [sp.nodeId, sp]));

          // One revision per node, so the reclassification is attributable and shows up in the
          // item's history like every other content change. Snapshots the POST-update row, per
          // spec-detail-core's stated convention ("what this save produced") -- which is also
          // what makes the revision say anything at all: specScope is the only field a
          // conversion changes, so a pre-update snapshot would be byte-identical to its
          // predecessor and the history panel would render "no changes".
          const changeRequestId = await resolveOpenChangeRequestId(tx, { kind: 'screen', targetId: screenId });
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
              return { nodeId: row.id, actorId: actor.id, changeRequestId, data: snapshot as unknown as Prisma.InputJsonValue };
            }),
          });

          await publishScreenChange(tx, screenId, 'node.updated', { userId: actor.id, via: viaOf(options) }, uniqueIds);

          return updatedRows.map(toNodeDTO);
        }),
      );
    });

    return { success: true, data: { nodes: data, newFingerprint } };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'setSpecScopeCore') };
  }
}


// ---- board controls (confirm / bulk confirm / bulk status) ---------------------------------
// Extracted from lib/actions/spec-items.ts so the realtime event is published inside the same
// transaction and tests can call them without a session. Agent anchors land 'suggested'; an
// agent can confirm only through confirm_anchors (confirmAnchorsByAgentCore: draft screens, the
// project switch, a recorded review note, provenance 'agent'). These board controls are the
// human path, hence via 'ui'.

/** Promotes one 'suggested' anchor to 'confirmed' after a human spot-checks it. */
export async function confirmAnchorCore(actor: SessionUser, nodeId: string): Promise<ActionResult<NodeDTO>> {
  try {
    const node = await prisma.node.findUniqueOrThrow({ where: { id: nodeId } });
    if (node.anchorStatus !== 'suggested') {
      return { success: false, error: 'Only a suggested anchor can be confirmed.' };
    }
    if (node.bbox == null || node.designId == null) {
      return { success: false, error: 'This item has no anchor to confirm.' };
    }
    const updated = await prisma.$transaction(async (tx) => {
      await assertScreenEditable(tx, node.screenId);
      // Re-read INSIDE the lock and apply the shared guard rather than a second copy of the
      // rule: checking the pre-transaction read would leave a window where a concurrent
      // setSpecScope lands anchorStatus 'confirmed' on a now-screen-scoped node.
      const current = await tx.node.findUniqueOrThrow({ where: { id: nodeId } });
      assertNodeAnchorable(current);
      const row = await tx.node.update({ where: { id: nodeId }, data: { anchorStatus: 'confirmed', anchorConfirmedVia: 'human', anchorReviewNote: null } });
      await publishScreenChange(tx, node.screenId, 'node.updated', { userId: actor.id, via: 'ui' }, [nodeId]);
      return row;
    });
    return { success: true, data: toNodeDTO(updated) };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Failed to confirm anchor' };
  }
}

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
// `confirmAnchorCore` follows for one row. Checking rows read before the transaction would leave
// a window for a concurrent `setSpecScope` to commit in between.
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
 * Promotes many 'suggested' anchors to 'confirmed' in one pass.
 *
 * Two different treatments on purpose. A screen-scoped item in the batch REJECTS the whole batch:
 * it has nothing on the design to point at, so its presence means the selection contains something
 * that should not have been selectable. A row that is merely already 'confirmed' (or unanchored,
 * or 'stale') is SKIPPED: a selection carrying rows that need no work is ordinary, not an error.
 */
export async function bulkConfirmAnchorsCore(actor: SessionUser, screenId: string, nodeIds: string[]): Promise<ActionResult<NodeDTO[]>> {
  try {
    const uniqueIds = dedupeBulkSelection(nodeIds);

    const updated = await prisma.$transaction(async (tx) => {
      const rows = await loadBulkTargets(tx, screenId, uniqueIds);
      for (const row of rows) assertNodeAnchorable(row);

      const toPromote = rows.filter((row) => row.anchorStatus === 'suggested' && row.bbox != null && row.designId != null);
      if (toPromote.length === 0) return [];

      const promotedIds = toPromote.map((row) => row.id);
      await tx.node.updateMany({ where: { id: { in: promotedIds } }, data: { anchorStatus: 'confirmed', anchorConfirmedVia: 'human', anchorReviewNote: null } });
      // No SpecRevision: confirming an anchor changes how far anchoring has got, not the item's
      // spec content, and the single-row confirm writes none either.
      const promoted = await tx.node.findMany({ where: { id: { in: promotedIds } } });
      await publishScreenChange(tx, screenId, 'node.updated', { userId: actor.id, via: 'ui' }, promotedIds);
      return promoted;
    });

    return { success: true, data: updated.map(toNodeDTO) };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'bulkConfirmAnchors') };
  }
}

/**
 * An agent confirms suggested anchors after its own review, leaving a note a person reads later
 * (2026-11-14-agent-confirmed-anchors). Draft screens only, and only where the project allows it.
 *
 * Unlike bulkConfirmAnchorsCore this REJECTS the whole batch on any row that is not a confirmable
 * 'suggested' anchor: an agent that names a row is asserting it checked it, so a silent skip
 * would hide a wrong belief. The error lists every offending row as "<id>: <reason>".
 */
export async function confirmAnchorsByAgentCore(
  actor: SessionUser,
  screenId: string,
  nodeIds: string[],
  reviewNote: string,
  options: CoreOptions = {},
): Promise<ActionResult<{ nodes: NodeDTO[]; newFingerprint?: string }>> {
  try {
    const note = reviewNote.trim();
    if (note.length === 0) throw new BusinessError('A review note is required: say what you checked.');
    const uniqueIds = dedupeBulkSelection(nodeIds);

    const { data, newFingerprint } = await prisma.$transaction(async (tx) => {
      await assertScreenEditable(tx, screenId);
      const screen = await tx.screen.findUnique({
        where: { id: screenId },
        select: { status: true, project: { select: { allowAgentAnchorConfirm: true } } },
      });
      if (!screen) throw new BusinessError('Screen not found');
      if (screen.status !== 'draft') throw new BusinessError('Only a draft screen can have anchors confirmed by an agent.');
      if (!screen.project.allowAgentAnchorConfirm) throw new BusinessError('This project only lets people confirm anchors.');

      return runFingerprintGatedMutation(tx, screenId, options.expectedFingerprint, async () => {
        const rows = await tx.node.findMany({ where: { id: { in: uniqueIds }, screenId } });
        const byId = new Map(rows.map((row) => [row.id, row]));
        const problems: string[] = [];
        for (const id of uniqueIds) {
          const row = byId.get(id);
          if (!row) problems.push(`${id}: not on this screen`);
          else if (options.requireIncluded && !row.include) problems.push(`${id}: ${new ExcludedNodeError().message}`);
          else if (row.specScope === 'screen') problems.push(`${id}: business-logic item has no anchor`);
          else if (row.anchorStatus !== 'suggested') problems.push(`${id}: anchor is ${row.anchorStatus}, only a suggested anchor can be confirmed`);
          else if (row.bbox == null || row.designId == null) problems.push(`${id}: no anchor to confirm`);
        }
        if (problems.length > 0) throw new BusinessError(`Nothing was confirmed.\n${problems.join('\n')}`);

        await tx.node.updateMany({
          where: { id: { in: uniqueIds } },
          data: { anchorStatus: 'confirmed', anchorConfirmedVia: 'agent', anchorReviewNote: note },
        });
        const updated = await tx.node.findMany({ where: { id: { in: uniqueIds } } });
        await publishScreenChange(tx, screenId, 'nodes.bulk', { userId: actor.id, via: 'agent' }, uniqueIds);
        return updated;
      });
    });

    return { success: true, data: { nodes: data.map(toNodeDTO), newFingerprint } };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'confirmAnchorsByAgentCore') };
  }
}

/**
 * A person accepts agent-confirmed anchors: via 'agent' becomes 'human', the note is kept.
 * Rows that are not agent-confirmed are skipped (a selection carrying them is ordinary).
 */
export async function acknowledgeAgentAnchorsCore(actor: SessionUser, screenId: string, nodeIds: string[]): Promise<ActionResult<NodeDTO[]>> {
  try {
    const uniqueIds = dedupeBulkSelection(nodeIds);
    const updated = await prisma.$transaction(async (tx) => {
      await assertScreenEditable(tx, screenId);
      const rows = await tx.node.findMany({ where: { id: { in: uniqueIds }, screenId, anchorConfirmedVia: 'agent' }, select: { id: true } });
      if (rows.length === 0) return [];
      const ids = rows.map((row) => row.id);
      await tx.node.updateMany({ where: { id: { in: ids } }, data: { anchorConfirmedVia: 'human' } });
      const result = await tx.node.findMany({ where: { id: { in: ids } } });
      await publishScreenChange(tx, screenId, 'nodes.bulk', { userId: actor.id, via: 'ui' }, ids);
      return result;
    });
    return { success: true, data: updated.map(toNodeDTO) };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'acknowledgeAgentAnchorsCore') };
  }
}

/**
 * Sets `status` across a selection in one pass -- the bulk counterpart to the status field on the
 * spec detail form.
 *
 * What this gate means differs by scope. For a design item `status` is workflow metadata:
 * buildBundle decides what a customer sees from `anchorStatus` alone. For a business-logic item
 * there is no anchor to confirm, so `status` off 'draft' IS the publish gate -- which is why
 * `assertMayPublishScope` refuses to let a machine move one. That guard reads `machineWrite`, and
 * this is a person: it stays deliberately inert here.
 *
 * Rows already at the target status are skipped rather than rewritten, so a press does not stamp a
 * SpecRevision on every already-correct row.
 */
export async function bulkSetSpecItemStatusCore(
  actor: SessionUser,
  screenId: string,
  nodeIds: string[],
  status: NodeStatus,
  options: { versionReason?: string | null } = {},
): Promise<ActionResult<NodeDTO[]>> {
  try {
    // Re-validated at runtime rather than trusted from the parameter type: a Server Action's
    // TypeScript signature is not an enforcement boundary (same posture as specScope's).
    if (!NODE_STATUSES.includes(status)) {
      return { success: false, error: `Invalid status: "${status}"` };
    }
    const uniqueIds = dedupeBulkSelection(nodeIds);

    const updated = await prisma.$transaction(async (tx) => {
      const rows = await loadBulkTargets(tx, screenId, uniqueIds);

      // loadBulkTargets took the screen lock; the versions wrap the write itself.
      return withScreenVersions(tx, [screenId], versionContextOf(actor.id, options), async () => {
        const toUpdate = rows.filter((row) => row.status !== status);
        if (toUpdate.length === 0) return [];

        const changedIds = toUpdate.map((row) => row.id);
        await tx.node.updateMany({ where: { id: { in: changedIds } }, data: { status } });

        const updatedRows = await tx.node.findMany({ where: { id: { in: changedIds } } });
        const specs = await tx.spec.findMany({ where: { nodeId: { in: changedIds } } });
        const specByNodeId = new Map(specs.map((spec) => [spec.nodeId, spec]));

        // One revision per changed node, snapshotting the POST-update row -- the convention
        // setSpecScopeCore states ("what this save produced").
        const changeRequestId = await resolveOpenChangeRequestId(tx, { kind: 'screen', targetId: screenId });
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
            return { nodeId: row.id, actorId: actor.id, changeRequestId, data: snapshot as unknown as Prisma.InputJsonValue };
          }),
        });

        await publishScreenChange(tx, screenId, 'node.updated', { userId: actor.id, via: 'ui' }, changedIds);
        return updatedRows;
      });
    });

    return { success: true, data: updated.map(toNodeDTO) };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'bulkSetSpecItemStatus') };
  }
}
