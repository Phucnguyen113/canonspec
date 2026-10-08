// Badge de-collision shared by every surface that draws numbered chips on a design:
// the curate board, the viewer's Explore and Table stages, and the rasterized overlay the
// MCP tools hand to agents. All four anchor a chip at its bbox's top-left corner, and a
// chip's size is fixed in RENDERED pixels while the gap between two corners is whatever
// Figma produced -- so two nodes sharing a corner (a container and its first child, a label
// and the input wrapping it) draw their chips on top of each other and the lower one is
// simply not visible.
//
// This is not cosmetic. On the real screen this was traced from (26 anchored items), badges
// #20 and #22 have IDENTICAL top-left corners: 11 of 26 chips overlapped another chip, and
// #20 was completely hidden at every zoom level -- no amount of zooming separates two
// corners that are the same point. The same hidden-chip bug reaches agents through the
// annotated design image, where there is no hover or click to recover the missing number.
//
// Pure and dependency-free on purpose: the geometry is identical on the server (SVG
// rasterization) and in both browser surfaces, and keeping it here is what lets it be
// unit-tested without a DOM or a raster pipeline.
import type { BBoxPercent } from './specbundle.schema';

export interface BadgeLayoutItem {
  /** Caller-owned identity, echoed back so results map to nodes/candidates without index math. */
  id: string;
  /**
   * The chip's printed number. NOT unique -- Node.badgeNumber carries no uniqueness
   * constraint, so two items on one design legitimately share a number. Used only for
   * deterministic ordering here, never for identity.
   */
  badge: number;
  bbox: BBoxPercent;
}

export interface BadgePlacement {
  id: string;
  badge: number;
  /** The bbox top-left corner, in target pixels -- where the leader line must point back to. */
  anchorX: number;
  anchorY: number;
  /** Final chip centre in target pixels. */
  cx: number;
  cy: number;
  /** Chip centre minus anchor, in target pixels. `(0, 0)` when the chip kept its corner. */
  dx: number;
  dy: number;
  /** True when the chip had to move, i.e. when a leader line is worth drawing. */
  displaced: boolean;
}

export interface BadgeLayoutParams {
  /** Rendered width of the design in target pixels -- screen px for the DOM surfaces. */
  width: number;
  /** Rendered height of the design in target pixels. */
  height: number;
  /** Chip diameter in target pixels; two chips closer than this centre-to-centre collide. */
  chipDiameter: number;
  /** Extra breathing room between two adjacent chips. Defaults to 2px. */
  gap?: number;
}

// Displacement directions, tried in this fixed order at each ring. Straight down first:
// form designs stack vertically, so a chip pushed down lands in the gap before the next
// field far more often than one pushed sideways lands on empty canvas. Up is the natural
// second choice for the last item in a stack, then the horizontal pair, then diagonals.
const DIRECTIONS: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [0, -1],
  [-1, 0],
  [1, 0],
  [-1, 1],
  [1, 1],
  [-1, -1],
  [1, -1],
];

// 4 rings x 8 directions = 32 alternative slots per chip. Far past any real cluster (the
// densest observed is 3), and bounded on purpose: a chip that flew across the image to find
// space would be worse than one that overlaps, since it would label the wrong region.
const MAX_RING = 4;

const DEFAULT_GAP = 2;

function clamp(value: number, min: number, max: number): number {
  // A design whose rendered size is smaller than one chip makes min > max; keeping the low
  // bound authoritative puts the chip at the edge instead of returning NaN-ish nonsense.
  return Math.max(min, Math.min(value, max));
}

/**
 * Places one chip per item, moving chips that would collide onto the nearest free slot.
 *
 * Results are returned in the caller's original item order (not the internal placement
 * order) so callers can zip them against their own list. Items with a non-finite bbox are
 * dropped: a NaN coordinate silently mis-renders or vanishes in both SVG and CSS, so it is
 * better to omit the chip than to emit a broken one.
 *
 * Deterministic for a given input: chips are placed in ascending badge order (stable, so
 * items sharing a badge keep their caller-supplied relative order), which is what lets the
 * SVG overlay stay byte-stable across runs.
 */
export function layoutBadges(items: BadgeLayoutItem[], params: BadgeLayoutParams): BadgePlacement[] {
  const { width, height, chipDiameter } = params;
  const gap = params.gap ?? DEFAULT_GAP;
  const radius = chipDiameter / 2;
  const step = chipDiameter + gap;
  // Squared distances throughout: the collision test runs O(n^2) over every candidate slot,
  // and it only ever compares against a constant, so the square roots buy nothing.
  const minDistSq = step * step;

  const ordered = items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) =>
      [item.bbox.x, item.bbox.y, item.badge].every(Number.isFinite),
    )
    .sort((a, b) => a.item.badge - b.item.badge || a.index - b.index);

  // Keyed by the caller's original index so the return value can be restored to the input
  // order -- placement runs in badge order (for determinism), which is not the caller's.
  const placements = new Map<number, BadgePlacement>();
  const placed: Array<{ cx: number; cy: number }> = [];

  for (const { item, index } of ordered) {
    const anchorX = item.bbox.x * width;
    const anchorY = item.bbox.y * height;

    let cx = clamp(anchorX, radius, width - radius);
    let cy = clamp(anchorY, radius, height - radius);
    let displaced = false;

    if (collides(placed, cx, cy, minDistSq)) {
      const slot = findFreeSlot(placed, anchorX, anchorY, step, radius, width, height, minDistSq);
      if (slot) {
        cx = slot.cx;
        cy = slot.cy;
        displaced = true;
      }
      // No free slot within MAX_RING: keep the clamped anchor and accept the overlap rather
      // than pushing the chip somewhere it would label the wrong part of the design.
    }

    placed.push({ cx, cy });
    placements.set(index, {
      id: item.id,
      badge: item.badge,
      anchorX,
      anchorY,
      cx,
      cy,
      dx: cx - anchorX,
      dy: cy - anchorY,
      displaced,
    });
  }

  return [...placements.entries()].sort((a, b) => a[0] - b[0]).map(([, placement]) => placement);
}

function collides(placed: Array<{ cx: number; cy: number }>, cx: number, cy: number, minDistSq: number): boolean {
  for (const other of placed) {
    const dx = other.cx - cx;
    const dy = other.cy - cy;
    if (dx * dx + dy * dy < minDistSq) return true;
  }
  return false;
}

// Candidates are clamped into the canvas BEFORE the collision test, not after: a slot that
// is free in the abstract but clamps back onto an occupied chip is not actually free, and
// testing the pre-clamp position would let exactly that through at the image edges.
function findFreeSlot(
  placed: Array<{ cx: number; cy: number }>,
  anchorX: number,
  anchorY: number,
  step: number,
  radius: number,
  width: number,
  height: number,
  minDistSq: number,
): { cx: number; cy: number } | null {
  for (let ring = 1; ring <= MAX_RING; ring++) {
    for (const [ux, uy] of DIRECTIONS) {
      const cx = clamp(anchorX + ux * ring * step, radius, width - radius);
      const cy = clamp(anchorY + uy * ring * step, radius, height - radius);
      if (!collides(placed, cx, cy, minDistSq)) return { cx, cy };
    }
  }
  return null;
}
