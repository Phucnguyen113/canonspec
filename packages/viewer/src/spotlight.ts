import type { BBoxPercent, SpecNode } from '@screen-spec/shared';
import type { FocusTagPlacement, StagePx } from './focus-rect';
import { toClipPathInset, toPixelRect } from './scale';

// Must match .sv-spot-frame's border-radius: min(14px, 22%) in styles.ts.
export const SPOTLIGHT_RADIUS_PX = 14;
export const SPOTLIGHT_RADIUS_FRAC = 0.22;

/** What the reveal needs to match the frame's corners; omit it before the stage is measured. */
export interface SpotlightGeometry {
  /** The stage's size ON SCREEN (layout x zoom), as from useFocusNode. */
  stagePx: StagePx;
  zoom: number;
  placement: FocusTagPlacement | null;
}

function cornerRadii(node: SpecNode, g: SpotlightGeometry): { x: number[]; y: number[] } {
  // clip-path radii live in the image's own (layout) px; the frame's border-radius does too.
  const zoom = g.zoom > 0 ? g.zoom : 1;
  const rx = Math.min(SPOTLIGHT_RADIUS_PX, SPOTLIGHT_RADIUS_FRAC * node.bbox.w * (g.stagePx.width / zoom));
  const ry = Math.min(SPOTLIGHT_RADIUS_PX, SPOTLIGHT_RADIUS_FRAC * node.bbox.h * (g.stagePx.height / zoom));
  // Order: top-left, top-right, bottom-right, bottom-left. The corner the tag touches is square.
  const x = [rx, rx, rx, rx];
  const y = [ry, ry, ry, ry];
  if (g.placement) {
    const top = g.placement.vertical !== 'below';
    const left = g.placement.horizontal === 'left';
    const i = top ? (left ? 0 : 1) : left ? 3 : 2;
    x[i] = 0;
    y[i] = 0;
  }
  return { x, y };
}

// Sharp layer's clip-path -- see styles.ts for why the blur layer must paint UNDER this one
// (a bug already hit once in spike/viewer.html: reversing the order hides the reveal
// entirely, since the opaque blur layer would then paint over the hole this punches).
//
// With `geometry` the corners match the frame's (22%-capped, one square corner under the tag);
// without it (stage not measured yet) every corner is the plain 14px.
export function spotlightClipPath(node: SpecNode | null, geometry?: SpotlightGeometry | null): string {
  if (!node) return 'inset(0% 0% 0% 0%)';
  if (!geometry || geometry.stagePx.width <= 0 || geometry.stagePx.height <= 0) {
    return toClipPathInset(node.bbox, SPOTLIGHT_RADIUS_PX);
  }
  const { x, y } = cornerRadii(node, geometry);
  const list = (v: number[]) => v.map((n) => `${+n.toFixed(2)}px`).join(' ');
  return toClipPathInset(node.bbox).replace(/\)$/, ` round ${list(x)} / ${list(y)})`);
}

// transform-origin for the pop-out scale (styles.ts scales .sv-bg-sharp while a spotlight
// is open): anchored at the active node's center so the clipped reveal grows around
// itself -- its center stays fixed on screen and only the "card" appears to lift.
export function spotlightOrigin(node: SpecNode | null): string {
  if (!node) return '50% 50%';
  return `${(node.bbox.x + node.bbox.w / 2) * 100}% ${(node.bbox.y + node.bbox.h / 2) * 100}%`;
}

export interface ConnectorLine {
  lineX1: number;
  lineY1: number;
  lineX2: number;
  lineY2: number;
}

const LINE_END_PADDING_PX = 14;

// The connector joins the active node to the spec card. Unlike the old calloutLayout, this
// does NOT decide where the card goes -- the card is a docked/draggable panel whose position
// is owned by CSS (docked to the stage-wrap's right edge) or by the reader (once dragged).
// This takes the card's ALREADY-MEASURED rect and only works out the two endpoints of the
// line between node and card, so the line keeps pointing at wherever the card actually is.
//
// `node.bbox` is a % of the stage; `stage` is the stage's on-screen px size (already through
// the zoom/pan transform, as measured by the caller); `card` is the card's rect ALREADY in
// the callout's positioned ancestor (.sv-stage-wrap) space; `origin` is where the stage sits
// inside that same ancestor -- the one translation term between stage space and wrap space.
// It defaults to zero for the case where the caller's positioned ancestor and the stage
// coincide. This function does no DOM access itself so it stays a plain, testable function.
export function connectorEndpoints(
  node: SpecNode,
  stage: { width: number; height: number },
  card: { left: number; top: number; width: number; height: number },
  origin: { x: number; y: number } = { x: 0, y: 0 },
): ConnectorLine {
  const rect = toPixelRect(node.bbox, stage);
  const nodeCenterX = origin.x + rect.left + rect.width / 2;
  const nodeCenterY = origin.y + rect.top + rect.height / 2;
  const cardCenterX = card.left + card.width / 2;

  // The line leaves the node from whichever horizontal edge faces the card and lands on the
  // card's nearer vertical edge, so it never has to cross over the node or the card to reach.
  const cardIsRight = cardCenterX >= nodeCenterX;
  const nodeEdgeX = origin.x + (cardIsRight ? rect.left + rect.width : rect.left);
  const cardEdgeX = cardIsRight ? card.left : card.left + card.width;
  // Meet the card at the node's height, clamped to stay a little inside the card's top/bottom
  // so the cap never lands on the corner radius.
  const cardEdgeY = Math.min(
    Math.max(nodeCenterY, card.top + LINE_END_PADDING_PX),
    card.top + card.height - LINE_END_PADDING_PX,
  );

  return {
    lineX1: nodeEdgeX,
    lineY1: nodeCenterY,
    lineX2: cardEdgeX,
    lineY2: cardEdgeY,
  };
}

// A hotspot lying inside the spotlight's revealed rect overlays the SCALED sharp layer, so
// it has to carry the same scale about the same absolute point or it drifts off the design
// it labels -- the drift is 5% of the distance from that point, which stays invisible for a
// node selected on its own but reaches tens of pixels for the children of a large container
// node (a whole card/section selected while its fields sit hundreds of px from its center).
// Hotspots OUTSIDE the reveal must NOT scale: what shows through there is the unscaled blur
// layer, so they are already aligned.
//
// The returned value is the same absolute point spotlightOrigin names, re-expressed in the
// hotspot's own box (transform-origin resolves percentages against the element it is set
// on, and a hotspot's box is its bbox, not the stage). Values outside 0-100% are expected
// and valid -- the anchor point usually lies outside a small child's own rect.
export function nestedHotspotOrigin(node: SpecNode, active: SpecNode | null): string | null {
  if (!active || !containsBBox(active.bbox, node.bbox)) return null;
  const anchorX = active.bbox.x + active.bbox.w / 2;
  const anchorY = active.bbox.y + active.bbox.h / 2;
  return `${((anchorX - node.bbox.x) / node.bbox.w) * 100}% ${((anchorY - node.bbox.y) / node.bbox.h) * 100}%`;
}

// Inclusive, so an active node always contains itself: its own badge sits on the scaled
// reveal too and has to travel with it.
function containsBBox(outer: BBoxPercent, inner: BBoxPercent): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.w <= outer.x + outer.w &&
    inner.y + inner.h <= outer.y + outer.h
  );
}
