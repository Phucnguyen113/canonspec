// Re-sync apply reconcile (2026-08-13-audit-collaboration, phase 1): given a design's
// already-anchored nodes and a freshly extracted candidate pool, decide what to do with
// each node's anchor. Pure and network-free, same posture as diff-snapshot.ts -- but unlike
// DriftReport (a *display* structure whose groups are mutually exclusive by construction,
// e.g. a node that both moved and changed text only shows up under textChanged), this is the
// actual write-decision input: every anchored node with a live figmaNodeId gets its bbox
// refreshed unconditionally when a match exists, regardless of what else changed about it.
import type { BBoxPercent } from './specbundle.schema';

export interface ReconcilePoolCandidate {
  figmaNodeId: string;
  bbox: BBoxPercent;
  figmaName: string;
  textContent?: string | null;
}

export interface ReconcileAnchoredNode {
  nodeId: string;
  figmaNodeId: string | null; // null = hand-drawn anchor, never matched against the pool
  anchorStatus: string;
}

export interface ReconcileFrameDims {
  width: number;
  height: number;
}

export interface ReconcileInput {
  anchoredNodes: ReconcileAnchoredNode[];
  newPool: ReconcilePoolCandidate[];
  oldFrame: ReconcileFrameDims;
  newFrame: ReconcileFrameDims;
}

interface RefreshedFields {
  bbox: BBoxPercent;
  figmaName: string;
  textContent: string | null;
}

export type ReconcileAction =
  // Matched candidate still there -- bbox/figmaName/textContent refreshed, anchorStatus
  // (confirmed or suggested) left as-is.
  | ({ nodeId: string; type: 'updateBbox' } & RefreshedFields)
  // Was `stale` and its figmaNodeId came back into the pool (designer undo/restore) --
  // fresh bbox, but demoted to `suggested` rather than snapping straight back to
  // `confirmed`: the id being alive again isn't itself a human confirmation.
  | ({ nodeId: string; type: 'rematchToSuggested' } & RefreshedFields)
  // No matching candidate anymore (or, for a hand-drawn anchor, the frame resized) --
  // bbox/designId/figmaNodeId are left untouched by the caller; only anchorStatus flips.
  | { nodeId: string; type: 'markStale' }
  // Nothing to change: already `stale` and still orphaned, or a hand-drawn anchor whose
  // frame dims didn't change.
  | { nodeId: string; type: 'untouched' };

export function reconcileDesign(input: ReconcileInput): ReconcileAction[] {
  const { anchoredNodes, newPool, oldFrame, newFrame } = input;
  const poolById = new Map(newPool.map((c) => [c.figmaNodeId, c]));
  const frameResized = oldFrame.width !== newFrame.width || oldFrame.height !== newFrame.height;

  return anchoredNodes.map((node) => {
    if (node.figmaNodeId === null) {
      if (frameResized && node.anchorStatus !== 'stale') {
        return { nodeId: node.nodeId, type: 'markStale' };
      }
      return { nodeId: node.nodeId, type: 'untouched' };
    }

    const candidate = poolById.get(node.figmaNodeId);
    if (!candidate) {
      if (node.anchorStatus === 'stale') {
        return { nodeId: node.nodeId, type: 'untouched' };
      }
      return { nodeId: node.nodeId, type: 'markStale' };
    }

    const refreshed: RefreshedFields = {
      bbox: candidate.bbox,
      figmaName: candidate.figmaName,
      textContent: candidate.textContent ?? null,
    };
    if (node.anchorStatus === 'stale') {
      return { nodeId: node.nodeId, type: 'rematchToSuggested', ...refreshed };
    }
    return { nodeId: node.nodeId, type: 'updateBbox', ...refreshed };
  });
}
