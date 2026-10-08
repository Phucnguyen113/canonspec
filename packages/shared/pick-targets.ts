// Unified picker target list for the curate click handler (phase-04): merges saved spec
// items with Figma candidates at a click point, so a click inside an already-saved node's
// bbox can still reach smaller candidates nested underneath it instead of always
// re-selecting the covering item.
import { rankCandidates, type RankableCandidate } from './rank-candidates';
import type { BBoxPercent } from './specbundle.schema';

export type PickTarget = { kind: 'item'; id: string } | { kind: 'candidate'; figmaNodeId: string };

export type PickableItem = {
  id: string;
  figmaNodeId?: string | null;
  bbox: BBoxPercent;
  itemType?: string;
  figmaName?: string | null;
  textContent?: string | null;
  figmaComponentId?: string | null;
};

function pointInBbox(point: { x: number; y: number }, bbox: BBoxPercent): boolean {
  return point.x >= bbox.x && point.x <= bbox.x + bbox.w && point.y >= bbox.y && point.y <= bbox.y + bbox.h;
}

// Items compete on the same size/tier signals as candidates -- a small saved node must
// still outrank a huge candidate frame it happens to sit inside.
function itemToRankable(item: PickableItem): RankableCandidate {
  return {
    figmaNodeId: `item:${item.id}`,
    figmaName: item.figmaName ?? item.id,
    itemType: item.itemType ?? 'Other',
    textContent: item.textContent ?? null,
    bbox: item.bbox,
    figmaComponentId: item.figmaComponentId ?? null,
  };
}

/**
 * Hit-tests both pools at `point` and returns a ranked, deduped target list: saved items
 * hit directly by bbox, plus candidates hit by bbox -- except a candidate whose
 * `figmaNodeId` is already claimed by a saved item surfaces as that item instead of a
 * second, duplicate-creating entry. Ranking reuses `rankCandidates` unchanged (see its
 * tier/size scoring) by adapting items into its `RankableCandidate` shape.
 *
 * The caller's fast path -- select instantly when this returns exactly one `item` target
 * and nothing else -- falls out of the result directly: no unclaimed candidate at the same
 * point means no second entry survives the dedupe.
 */
export function buildPickTargets(input: {
  point: { x: number; y: number };
  items: PickableItem[];
  candidates: RankableCandidate[];
}): PickTarget[] {
  const { point, items, candidates } = input;

  const itemsByFigmaNodeId = new Map<string, PickableItem>();
  for (const item of items) {
    if (item.figmaNodeId) itemsByFigmaNodeId.set(item.figmaNodeId, item);
  }

  const merged = new Map<string, { target: PickTarget; rankable: RankableCandidate }>();

  for (const item of items) {
    if (!pointInBbox(point, item.bbox)) continue;
    merged.set(`item:${item.id}`, { target: { kind: 'item', id: item.id }, rankable: itemToRankable(item) });
  }

  for (const candidate of candidates) {
    if (!pointInBbox(point, candidate.bbox)) continue;
    const claimedBy = itemsByFigmaNodeId.get(candidate.figmaNodeId);
    if (claimedBy) {
      const key = `item:${claimedBy.id}`;
      if (!merged.has(key)) {
        merged.set(key, { target: { kind: 'item', id: claimedBy.id }, rankable: itemToRankable(claimedBy) });
      }
      continue;
    }
    if (!merged.has(candidate.figmaNodeId)) {
      merged.set(candidate.figmaNodeId, { target: { kind: 'candidate', figmaNodeId: candidate.figmaNodeId }, rankable: candidate });
    }
  }

  const entries = [...merged.values()];
  const targetByRankableId = new Map(entries.map((e) => [e.rankable.figmaNodeId, e.target]));
  const ranked = rankCandidates(entries.map((e) => e.rankable), point);
  return ranked.map((r) => targetByRankableId.get(r.figmaNodeId)!);
}
