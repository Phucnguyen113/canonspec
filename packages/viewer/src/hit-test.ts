import type { SpecNode } from '@screen-spec/shared';

// "topmost-smallest": among nodes whose bbox contains the point, the smallest-area one is
// the most specific (usually the most deeply nested) -- ported from spike/viewer.html's
// hitTest, which verified this against a real case (field containing label containing
// input containing icon, all sharing the same click point). zOrder (paint order) breaks
// exact-area ties. Scoped to a single design's nodes by the caller -- a point only ever
// hit-tests against whichever design's stage it was clicked on.
function area(node: SpecNode): number {
  return node.bbox.w * node.bbox.h;
}

export function hitTest(nodes: SpecNode[], point: { x: number; y: number }): SpecNode[] {
  return nodes
    .filter(
      (n) =>
        point.x >= n.bbox.x &&
        point.x <= n.bbox.x + n.bbox.w &&
        point.y >= n.bbox.y &&
        point.y <= n.bbox.y + n.bbox.h,
    )
    .sort((a, b) => area(a) - area(b) || b.zOrder - a.zOrder);
}

// Cycling state for "click the same spot again -> advance to the next overlapping node".
// Keyed by the hit set's identity (its ordered ids joined), not by point -- two clicks at
// slightly different pixels that still resolve to the same overlapping node set should
// still cycle, and a click that resolves to a different set should always reset to index 0.
export type CycleState = { key: string; index: number };

function hitsKey(hits: SpecNode[]): string {
  return hits.map((h) => h.id).join(',');
}

// Pure: takes the previous cycle state (or undefined on first click) and this click's hits,
// returns the node to activate (or null if nothing was hit) plus the new cycle state to
// carry into the next call.
export function resolveHit(
  hits: SpecNode[],
  prev: CycleState | undefined,
): { node: SpecNode | null; cycle: CycleState | undefined } {
  if (hits.length === 0) return { node: null, cycle: undefined };
  const key = hitsKey(hits);
  const index = prev && prev.key === key ? (prev.index + 1) % hits.length : 0;
  return { node: hits[index], cycle: { key, index } };
}
