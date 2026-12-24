// Plain (non-"use server") mapping helpers shared between the curate Server Action
// (lib/actions/nodes.ts) and the curate page's initial server-rendered data. Kept out of
// the actions file because a file-level 'use server' directive treats every export as a
// Server Function, which must be async -- these are synchronous data mappers.
import type { BBoxPercent, LocMap } from '@canonspec/shared';

// Node.status is a plain String column (no DB enum, same posture as Node.itemType/
// ITEM_TYPES) -- not part of the frozen SpecBundle contract, so this list lives here
// rather than in packages/shared.
//
// Not the publish gate for a design item, despite reading like one. build-bundle.ts selects
// design items by `anchorStatus === 'confirmed'` and never looks at `status`; completeness.ts
// (the board badge and the dashboard rollup) does not read it either. It IS the publish gate for
// a screen-scoped item, which has no anchor to confirm -- hence assertMayPublishScope. Do not
// confuse these values with anchorStatus's ('none' | 'suggested' | 'confirmed' | 'stale');
// 'suggested' is never a `status`.
export const NODE_STATUSES = ['draft', 'review', 'approved'] as const;
export type NodeStatus = (typeof NODE_STATUSES)[number];

export interface NodeDTO {
  id: string;
  bbox: BBoxPercent | null;
  // Which design this item's bbox is anchored on; null iff bbox is null (see schema.prisma
  // Node model comment for the invariant).
  designId: string | null;
  zOrder: number;
  badgeNumber: number;
  // Per-screen business-rule number (BR-n); null for a node that never was a rule.
  ruleNumber: number | null;
  // The ID written in an imported spec; shown instead of the generated code.
  externalKey: string | null;
  itemType: string;
  itemName: LocMap;
  include: boolean;
  status: string;
  sectionId: string | null;
  figmaName: string | null;
  textContent: string | null;
  nestedInId: string | null;
  figmaComponentId: string | null;
  // Links this item back to the Figma candidate it was created from; null for hand-drawn/
  // manual items. Used client-side to dedupe an already-claimed candidate against its item
  // (phase-04 nested-selection picker), not otherwise consumed by the curate board.
  figmaNodeId: string | null;
  // Representative Node this collapsed repeat folds into (null = representative/normal).
  // The curate board derives each group's member list (and thus its count) from this
  // field client-side, so no denormalized count travels in the DTO.
  collapsedIntoId: string | null;
  // none = no visual anchor; suggested = auto-matched (Excel import), unconfirmed;
  // confirmed = click-created or user-confirmed anchor. Drives the board's Ready/Needs
  // review/Unanchored grouping.
  anchorStatus: string;
  // 'node' | 'screen' -- whether this item needs a visual anchor at all, as opposed to
  // anchorStatus's "how far has anchoring got?". Carried to the client ahead of the board
  // work that consumes it: the board must group and tag on this field rather than on
  // anchorStatus, which is 'none' for a screen-scoped item by construction and always will
  // be -- tagging off anchorStatus alone marks finished business rules as outstanding work.
  specScope: string;
  // Optimistic-concurrency token for spec content: bumped on every content write, echoed back by
  // the editor as `expectedContentVersion` (SPEC_CONFLICT on mismatch).
  contentVersion: number;
  // Who confirmed the anchor: 'agent' rows are flagged on the board until a human acknowledges
  // them; anchorReviewNote is the reviewing agent's free-text note (kept after acknowledgement).
  anchorConfirmedVia: 'human' | 'agent' | null;
  anchorReviewNote: string | null;
}

export interface SectionDTO {
  id: string;
  code: string;
  name: LocMap;
  order: number;
}

// Spec.logic is a required (non-nullable) Json column -- always an object here, never
// undefined, unlike the optional string fields which map their SQL NULL straight through.
// Still true post-shared-spec-reuse: `sharedSpec` is only a link, `logic` is always the
// already-resolved text (fan-out on write, never resolve-on-read -- see shared-spec-core.ts).
export interface SpecDetailDTO {
  required: boolean;
  min: string | null;
  max: string | null;
  default: string | null;
  formatPlaceholder: string | null;
  logic: LocMap;
  // null = this node's logic is its own. Present = linked to that SharedSpec -- `code`/`name`
  // are carried here (not just the id) so the editor can render "CS-01 · Timezone rule"
  // without a second round trip. Every core that returns a SpecDetailDTO for a linked row
  // must include this relation in its query, or the UI silently forgets a node is linked
  // until a full reload (see spec-detail-core.ts/shared-spec-core.ts's own `include`s).
  sharedSpec: { id: string; code: string; name: string } | null;
}

export function toNodeDTO(node: {
  id: string;
  bbox: unknown;
  designId: string | null;
  zOrder: number;
  badgeNumber: number;
  ruleNumber: number | null;
  externalKey?: string | null;
  itemType: string;
  itemName: unknown;
  include: boolean;
  status: string;
  sectionId: string | null;
  figmaName: string | null;
  textContent: string | null;
  nestedInId: string | null;
  figmaComponentId: string | null;
  collapsedIntoId: string | null;
  figmaNodeId: string | null;
  anchorStatus: string;
  specScope: string;
  contentVersion: number;
  anchorConfirmedVia: string | null;
  anchorReviewNote: string | null;
}): NodeDTO {
  return {
    id: node.id,
    bbox: node.bbox as BBoxPercent | null,
    designId: node.designId,
    zOrder: node.zOrder,
    badgeNumber: node.badgeNumber,
    ruleNumber: node.ruleNumber,
    externalKey: node.externalKey ?? null,
    itemType: node.itemType,
    itemName: node.itemName as LocMap,
    include: node.include,
    status: node.status,
    sectionId: node.sectionId,
    figmaName: node.figmaName,
    textContent: node.textContent,
    nestedInId: node.nestedInId,
    figmaComponentId: node.figmaComponentId,
    collapsedIntoId: node.collapsedIntoId,
    figmaNodeId: node.figmaNodeId,
    anchorStatus: node.anchorStatus,
    specScope: node.specScope,
    contentVersion: node.contentVersion,
    anchorConfirmedVia: node.anchorConfirmedVia === 'agent' ? 'agent' : node.anchorConfirmedVia === 'human' ? 'human' : null,
    anchorReviewNote: node.anchorReviewNote,
  };
}

export function toSectionDTO(section: { id: string; code: string; name: unknown; order: number }): SectionDTO {
  return { id: section.id, code: section.code, name: section.name as unknown as LocMap, order: section.order };
}

export function toSpecDetailDTO(spec: {
  required: boolean;
  min: string | null;
  max: string | null;
  default: string | null;
  formatPlaceholder: string | null;
  logic: unknown;
  // Optional: only present when the caller's Prisma query actually joined the relation
  // (`include: { sharedSpec: true }` or equivalent). Absent is NOT the same as "unlinked" --
  // it means the caller didn't ask, so this maps to `null` either way; callers that DO know
  // the row is linked must include the relation to get an accurate DTO.
  sharedSpec?: { id: string; code: string; name: string } | null;
}): SpecDetailDTO {
  return {
    required: spec.required,
    min: spec.min,
    max: spec.max,
    default: spec.default,
    formatPlaceholder: spec.formatPlaceholder,
    logic: spec.logic as LocMap,
    sharedSpec: spec.sharedSpec ? { id: spec.sharedSpec.id, code: spec.sharedSpec.code, name: spec.sharedSpec.name } : null,
  };
}
