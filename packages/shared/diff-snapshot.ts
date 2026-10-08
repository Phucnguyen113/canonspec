// Design drift detection: compare a design's saved Figma candidate pool against a freshly
// extracted one, then project the diff onto already-anchored Node rows -- the user needs to
// know "which spec item is affected", not a raw candidate-pool diff. Pure and network-free
// like match-items.ts/extract.ts: no Prisma, no I/O, unit-tested with hand-written fixtures.
import type { BBoxPercent } from './specbundle.schema';

export interface DriftPoolCandidate {
  figmaNodeId: string;
  bbox: BBoxPercent;
  textContent?: string | null;
  itemType: string;
  // Only used for newAreaCount (see below). Present on both DB (FigmaCandidate.nestedInFigmaId)
  // and extract.ts (ExtractedNode.nestedInFigmaId).
  nestedInFigmaId?: string | null;
}

export interface DriftAnchoredItem {
  nodeId: string;
  figmaNodeId: string | null; // null = hand-drawn bbox
  // Display only, never used to match -- the name in whatever language the caller chose to
  // show it in, which is the project's primary rather than a fixed English.
  itemLabel: string;
  bbox: BBoxPercent; // Node.bbox -- the hotspot actually rendered
  textContent: string | null; // Node.textContent, captured at import time
}

export interface DriftInput {
  oldCandidates: DriftPoolCandidate[];
  newCandidates: DriftPoolCandidate[];
  oldFrame: { width: number; height: number }; // Design.width/height (already-scaled px)
  newFrame: { width: number; height: number }; // Math.round(frameBBox.w * IMAGE_SCALE)
  anchoredItems: DriftAnchoredItem[];
}

export interface DriftFinding {
  nodeId: string;
  figmaNodeId: string | null;
  itemLabel: string;
  // Only set for `moved`: largest per-axis delta (fraction of frame, 0..1).
  maxDelta?: number;
  // Only set for `textChanged`.
  textBefore?: string | null;
  textAfter?: string | null;
}

export interface DriftReport {
  frameResized: boolean;
  willGoStale: DriftFinding[];
  textChanged: DriftFinding[];
  moved: DriftFinding[];
  manualNeedsReview: DriftFinding[];
  unchangedCount: number;
  newAreaCount: number;
  pool: { added: number; removed: number; total: number };
}

// 1% of frame, compared on all 4 axes (x/y/w/h), max taken. Figma's absoluteBoundingBox is a
// float divided down to bbox%, so exact equality would flag the entire pool as "moved" from
// float noise alone. Placeholder grounded in that float-error rationale, not an arbitrary
// number -- tune after the first real run in P3.
export const MOVE_THRESHOLD = 0.01;

function normalizeText(text?: string | null): string | null {
  return text ?? null;
}

function maxBBoxDelta(a: BBoxPercent, b: BBoxPercent): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.w - b.w), Math.abs(a.h - b.h));
}

export function diffSnapshot(input: DriftInput): DriftReport {
  const { oldCandidates, newCandidates, oldFrame, newFrame, anchoredItems } = input;

  const newById = new Map<string, DriftPoolCandidate>();
  for (const c of newCandidates) newById.set(c.figmaNodeId, c);
  const oldIds = new Set(oldCandidates.map((c) => c.figmaNodeId));

  const frameResized = oldFrame.width !== newFrame.width || oldFrame.height !== newFrame.height;

  const willGoStale: DriftFinding[] = [];
  const textChanged: DriftFinding[] = [];
  const moved: DriftFinding[] = [];
  const manualNeedsReview: DriftFinding[] = [];

  // Groups are mutually exclusive by construction: each branch below either pushes to exactly
  // one array or falls through to "unchanged" (counted by subtraction, never incremented
  // directly, so the invariant can't silently drift out of sync).
  for (const item of anchoredItems) {
    if (item.figmaNodeId === null) {
      if (frameResized) {
        manualNeedsReview.push({ nodeId: item.nodeId, figmaNodeId: null, itemLabel: item.itemLabel });
      }
      continue;
    }

    const current = newById.get(item.figmaNodeId);
    if (!current) {
      willGoStale.push({ nodeId: item.nodeId, figmaNodeId: item.figmaNodeId, itemLabel: item.itemLabel });
      continue;
    }

    const before = normalizeText(item.textContent);
    const after = normalizeText(current.textContent);
    if (before !== after) {
      textChanged.push({
        nodeId: item.nodeId,
        figmaNodeId: item.figmaNodeId,
        itemLabel: item.itemLabel,
        textBefore: before,
        textAfter: after,
      });
      continue;
    }

    const delta = maxBBoxDelta(item.bbox, current.bbox);
    if (delta > MOVE_THRESHOLD) {
      moved.push({ nodeId: item.nodeId, figmaNodeId: item.figmaNodeId, itemLabel: item.itemLabel, maxDelta: delta });
    }
  }

  const unchangedCount =
    anchoredItems.length - (willGoStale.length + textChanged.length + moved.length + manualNeedsReview.length);

  let added = 0;
  let newAreaCount = 0;
  for (const c of newCandidates) {
    if (!oldIds.has(c.figmaNodeId)) {
      added++;
      if ((c.nestedInFigmaId ?? null) === null) newAreaCount++;
    }
  }
  const newIds = new Set(newCandidates.map((c) => c.figmaNodeId));
  const removed = oldCandidates.filter((c) => !newIds.has(c.figmaNodeId)).length;

  return {
    frameResized,
    willGoStale,
    textChanged,
    moved,
    manualNeedsReview,
    unchangedCount,
    newAreaCount,
    pool: { added, removed, total: newCandidates.length },
  };
}

// Persisted on FigmaSnapshot.driftSummary -- counts only, never the finding arrays (those are
// re-derived live on each check). Lives here, not in the web action, because the plugin API
// returns it too.
export interface DriftSummary {
  frameResized: boolean;
  willGoStale: number;
  textChanged: number;
  moved: number;
  manualNeedsReview: number;
  unchanged: number;
  newArea: number;
}

export function toDriftSummary(report: DriftReport): DriftSummary {
  return {
    frameResized: report.frameResized,
    willGoStale: report.willGoStale.length,
    textChanged: report.textChanged.length,
    moved: report.moved.length,
    manualNeedsReview: report.manualNeedsReview.length,
    unchanged: report.unchangedCount,
    newArea: report.newAreaCount,
  };
}
