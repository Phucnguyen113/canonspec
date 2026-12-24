// Pure SVG overlay builder for the annotated design image (2026-08-28-mcp-annotated-design-image).
// Same split as render-agent-spec.ts: this module owns geometry and markup, the caller owns I/O
// (apps/web/src/lib/mcp/tools.ts rasterizes the result onto the design PNG with sharp). Keeping
// it dependency-free is what lets the geometry be unit-tested without a database or a raster
// pipeline.
//
// SECURITY INVARIANT: only numbers ever reach the output string. Item names, Figma layer names,
// and section codes are author-supplied data (see render-agent-spec.ts's provenance caution) and
// are deliberately NOT rendered -- an overlay that never interpolates a caller-supplied string
// cannot be an XML-injection vector into the rasterizer, escaping rules notwithstanding.
import { layoutBadges, type BadgeLayoutItem } from './badge-layout';
import type { BBoxPercent } from './specbundle.schema';

export interface DesignOverlayItem {
  // The item's badge number as `get_screen_spec` prints it (`#N`). NOT unique: Node.badgeNumber
  // carries no DB uniqueness constraint, so two items on one design legitimately share a number.
  // Never renumber here -- the whole point of the overlay is that its numbers match the spec text.
  //
  // Optional ONLY for a `variant: 'preview'` box, which is a bbox nobody has stored yet and so
  // has no badge to match against any spec text. An anchored item always has one.
  badge?: number;
  /** Text to draw in the chip instead of the badge number (an imported item's original ID, `B6`). Escaped. */
  label?: string;
  // Fractions of the DESIGN frame's own width/height -- not of the image being annotated. That
  // is what makes this renderer scale-free: the caller multiplies by whatever pixel size it is
  // about to emit, so the overlay can be composited after downscaling instead of before.
  bbox: BBoxPercent;
  /**
   * 'anchored' (default) = a stored anchor: solid accent box + numbered chip.
   * 'preview' = a bbox the caller is CONSIDERING and has not written anywhere: dashed, in a
   * different hue, and deliberately chip-less.
   *
   * Chip-less rather than labelled "PREVIEW" on purpose. This module's security invariant is
   * that only numbers ever reach the output string; a text chip would also mean teaching
   * badge-layout.ts (shared with two browser surfaces) to place non-numeric chips, which is a
   * lot of ripple to say something the dash pattern and hue already say.
   */
  variant?: 'anchored' | 'preview';
}

export interface DesignOverlayParams {
  /** Target image width in pixels -- must be the ACTUAL width of the image being composited onto. */
  width: number;
  /** Target image height in pixels. */
  height: number;
  items: DesignOverlayItem[];
}

// Sizes are in final-image pixels, applied after downscaling, so they stay legible no matter how
// large the source Figma render was (imports come in at 2x, up to ~4000px).
const STROKE_WIDTH = 2;
const CHIP_RADIUS = 13;
const CHIP_FONT_SIZE = 15;
// A saturated red reads over both light and dark designs; the white chip text and the white
// rect halo underneath keep it legible over same-hue artwork.
const ACCENT = '#b8232c';
const HALO = '#ffffff';
const HALO_WIDTH = 4;
// Breathing room between two adjacent chips, so a de-collided pair reads as two chips
// rather than one blob at this size.
const CHIP_GAP = 3;
const LEADER_WIDTH = 2;
// A different hue from ACCENT, not merely a different dash: on a busy design a dashed red box
// next to solid red boxes is easy to misread as "one of the stored ones". Blue reads as
// distinct at a glance, and the dash pattern carries the meaning again for anyone who cannot
// separate the two hues.
const PREVIEW_ACCENT = '#1b6ac9';
const PREVIEW_DASH = '10 6';

// Two decimals: sub-pixel precision is meaningless for a stroked box, and a fixed number of
// decimals makes the output byte-stable for tests (and for anyone diffing two renders).
const COORD_DECIMALS = 2;

function fmt(value: number): string {
  return value.toFixed(COORD_DECIMALS);
}

interface PixelRect {
  badge: number;
  label?: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

function escapeXml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
}

/**
 * Builds a complete `<svg>` document, sized exactly `width` x `height`, drawing one stroked
 * rectangle per item plus a numbered chip anchored at each rectangle's top-left corner.
 *
 * Chips that would land on top of each other are pushed onto the nearest free slot by
 * `layoutBadges` and tethered back to their corner with a leader line -- without that, two
 * items sharing a corner (routine in Figma: a container and its first child) render one chip
 * completely underneath the other, and the hidden badge is unrecoverable here because an
 * image has no hover or click to fall back on.
 *
 * An empty `items` array still returns a valid empty SVG of the requested size -- deciding
 * whether that is worth compositing is the caller's call, not this module's.
 */
export function buildDesignOverlaySvg({ width, height, items }: DesignOverlayParams): string {
  const rects: PixelRect[] = [];
  const layoutItems: BadgeLayoutItem[] = [];
  // Kept out of the badge pipeline entirely (no chip, no de-collision slot) so that adding a
  // preview box never shifts where an anchored item's chip lands -- the whole point of the
  // preview is to compare against the stored boxes exactly as they render without it.
  const previewRects: { x: number; y: number; w: number; h: number }[] = [];
  for (const item of items) {
    const x = item.bbox.x * width;
    const y = item.bbox.y * height;
    const w = item.bbox.w * width;
    const h = item.bbox.h * height;
    // Defensive at a module boundary anyone can call: buildAgentSpecInput already drops
    // malformed bboxes upstream, but a NaN reaching the markup would make the rasterizer drop
    // or mis-render the element with no error anywhere -- skip the item instead.
    if (![x, y, w, h].every(Number.isFinite)) continue;
    if (item.variant === 'preview') {
      previewRects.push({ x, y, w, h });
      continue;
    }
    if (!Number.isFinite(item.badge)) continue;
    rects.push({ badge: item.badge as number, label: item.label || undefined, x, y, w, h });
    // Index into `rects`, which is also the index into the placements returned below --
    // layoutBadges preserves caller order, so the two arrays stay aligned.
    layoutItems.push({ id: String(layoutItems.length), badge: item.badge as number, bbox: item.bbox });
  }

  // Ascending badge order so overlapping chips resolve deterministically -- identical input
  // must produce an identical string. Array.prototype.sort is stable (ES2019+), so items
  // sharing a badge keep their caller-supplied relative order rather than swapping between
  // runs. Sorted before layout so the placement pass sees the same order as the markup.
  const order = rects.map((_, i) => i).sort((a, b) => rects[a].badge - rects[b].badge || a - b);
  const sortedRects = order.map((i) => rects[i]);
  // Stored bboxes are legitimately outside [0,1] for out-of-frame Figma nodes (the write
  // schema deliberately refuses to clamp them). layoutBadges clamps the CHIP so every badge
  // stays visible; the RECT below is left unclamped so the viewport clips it naturally and
  // the agent can see the item extends past the frame edge.
  const placements = layoutBadges(
    order.map((i) => layoutItems[i]),
    { width, height, chipDiameter: CHIP_RADIUS * 2, gap: CHIP_GAP },
  );

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmt(width)}" height="${fmt(height)}" viewBox="0 0 ${fmt(width)} ${fmt(height)}">`,
  ];

  for (const rect of sortedRects) {
    const attrs = `x="${fmt(rect.x)}" y="${fmt(rect.y)}" width="${fmt(rect.w)}" height="${fmt(rect.h)}"`;
    // Halo first, accent on top: a light outline under the accent stroke keeps the box visible
    // over artwork that happens to share the accent hue.
    parts.push(`<rect ${attrs} fill="none" stroke="${HALO}" stroke-width="${HALO_WIDTH}" stroke-opacity="0.85"/>`);
    parts.push(`<rect ${attrs} fill="none" stroke="${ACCENT}" stroke-width="${STROKE_WIDTH}"/>`);
  }

  // Leaders before chips so the opaque chips cover the ends of their own lines -- the line
  // has to reach the centre to survive whichever direction the chip was pushed, and stopping
  // it at the circle's edge would mean solving for the intersection per angle for no gain.
  for (const placement of placements) {
    if (!placement.displaced) continue;
    const attrs = `x1="${fmt(placement.anchorX)}" y1="${fmt(placement.anchorY)}" x2="${fmt(placement.cx)}" y2="${fmt(placement.cy)}"`;
    parts.push(`<line ${attrs} stroke="${HALO}" stroke-width="${LEADER_WIDTH + 2}" stroke-opacity="0.85"/>`);
    parts.push(`<line ${attrs} stroke="${ACCENT}" stroke-width="${LEADER_WIDTH}"/>`);
  }

  for (const placement of placements) {
    const label = rects[Number(placement.id)]?.label;
    // A key such as `UI-6` is wider than a number: draw a pill sized from the text length (glyph
    // widths cannot be measured here) instead of a circle.
    const pillW = label ? Math.max(CHIP_RADIUS * 2, Math.ceil(label.length * CHIP_FONT_SIZE * 0.62) + 12) : 0;
    parts.push(
      label && pillW > CHIP_RADIUS * 2
        ? `<rect x="${fmt(placement.cx - pillW / 2)}" y="${fmt(placement.cy - CHIP_RADIUS)}" width="${fmt(pillW)}" height="${CHIP_RADIUS * 2}" rx="${CHIP_RADIUS}" fill="${ACCENT}" stroke="${HALO}" stroke-width="${STROKE_WIDTH}"/>`
        : `<circle cx="${fmt(placement.cx)}" cy="${fmt(placement.cy)}" r="${CHIP_RADIUS}" fill="${ACCENT}" stroke="${HALO}" stroke-width="${STROKE_WIDTH}"/>`,
    );
    // Centred rather than left-aligned so 1-, 2-, and 3-digit badges all sit correctly without
    // measuring glyph widths (which this module has no way to do).
    parts.push(
      `<text x="${fmt(placement.cx)}" y="${fmt(placement.cy)}" fill="${HALO}" font-family="sans-serif" font-size="${CHIP_FONT_SIZE}" font-weight="bold" text-anchor="middle" dominant-baseline="central">${label ? escapeXml(label) : placement.badge}</text>`,
    );
  }

  // Last, so a preview box is never hidden under a stored one it happens to overlap -- the
  // near-miss case is exactly when the agent most needs to see both.
  for (const rect of previewRects) {
    const attrs = `x="${fmt(rect.x)}" y="${fmt(rect.y)}" width="${fmt(rect.w)}" height="${fmt(rect.h)}"`;
    parts.push(`<rect ${attrs} fill="none" stroke="${HALO}" stroke-width="${HALO_WIDTH}" stroke-opacity="0.85"/>`);
    parts.push(
      `<rect ${attrs} fill="none" stroke="${PREVIEW_ACCENT}" stroke-width="${STROKE_WIDTH}" stroke-dasharray="${PREVIEW_DASH}"/>`,
    );
  }

  parts.push('</svg>');
  return parts.join('');
}
