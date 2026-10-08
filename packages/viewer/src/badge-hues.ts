import type { BBoxPercent } from '@screen-spec/shared';

// Per-anchor colour, so a chip that sits on the seam between two boxes can be matched to its
// own box by colour instead of by guessing. Chips are centred on their bbox's top-left
// corner, and in a tight form stack that corner is ALSO the previous row's bottom-left
// corner -- with every chip and every border in the one accent colour, #25 there could
// belong to either row. Giving each box, its chip and its leader line one shared hue that
// differs from every nearby box makes the pairing readable without hovering.
//
// Must match the .sv-hue-N rules in styles.ts.
export const BADGE_HUE_COUNT = 8;

// Two boxes closer than this on BOTH axes (as a fraction of the design) count as neighbours
// and never share a hue. Deliberately more than one short form row: a chip sitting between
// rows N and N+1 is ambiguous against N+2 as well, and a plain two-colour alternation would
// make N and N+2 identical. Normalised rather than in screen pixels on purpose -- a pixel
// threshold would re-colour anchors every time the stage resized or zoomed.
const NEIGHBOUR_GAP = 0.05;

export interface BadgeHueItem {
  id: string;
  badge: number;
  bbox: BBoxPercent;
}

function gap(aStart: number, aSize: number, bStart: number, bSize: number): number {
  return Math.max(0, Math.max(aStart, bStart) - Math.min(aStart + aSize, bStart + bSize));
}

function areNeighbours(a: BBoxPercent, b: BBoxPercent): boolean {
  return gap(a.x, a.w, b.x, b.w) < NEIGHBOUR_GAP && gap(a.y, a.h, b.y, b.h) < NEIGHBOUR_GAP;
}

/**
 * Greedy graph colouring over bbox proximity, visited in badge order: each item takes the
 * lowest hue no already-coloured neighbour uses. When every hue is taken (a container
 * overlapping more children than the palette has colours), it takes the hue its neighbours
 * use least, so the collision is spread out instead of piling onto hue 0.
 *
 * Deterministic and independent of input order (ties on badge break by id), so an anchor
 * keeps its colour across re-renders and between Explore and Table mode.
 */
export function assignBadgeHues(items: BadgeHueItem[]): Map<string, number> {
  const ordered = [...items].sort((a, b) => a.badge - b.badge || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const hues = new Map<string, number>();
  const coloured: BadgeHueItem[] = [];

  for (const it of ordered) {
    const uses = new Array<number>(BADGE_HUE_COUNT).fill(0);
    for (const other of coloured) {
      if (areNeighbours(it.bbox, other.bbox)) uses[hues.get(other.id)!]++;
    }
    let hue = uses.indexOf(0);
    if (hue === -1) hue = uses.indexOf(Math.min(...uses));
    hues.set(it.id, hue);
    coloured.push(it);
  }
  return hues;
}
