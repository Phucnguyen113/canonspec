// Pure transform math for the curate canvas (Figma-style zoom/pan). Kept dependency-free
// so it can be unit-tested if a web test runner is ever added to apps/web (currently YAGNI
// per phase-03 -- verified today via the manual matrix in that phase doc instead).

export type Transform = { scale: number; tx: number; ty: number };
export type Size = { width: number; height: number };
export type Point = { x: number; y: number };

export const MIN_SCALE = 0.25;
export const MAX_SCALE = 8;

// Fraction of the content that must stay visible inside the viewport on each axis --
// prevents a pan from losing the design off-screen with no way back except "fit".
const MIN_VISIBLE_FRACTION = 0.2;

export function clampScale(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

// Zooms by `factor` while keeping the point under `cursor` (in viewport px) stationary --
// the standard "zoom to cursor" formula: solve for the new translate that keeps
// (cursor - translate) / scale constant across the scale change.
export function zoomAt(t: Transform, cursor: Point, factor: number): Transform {
  const nextScale = clampScale(t.scale * factor);
  const ratio = nextScale / t.scale;
  return {
    scale: nextScale,
    tx: cursor.x - (cursor.x - t.tx) * ratio,
    ty: cursor.y - (cursor.y - t.ty) * ratio,
  };
}

function clampAxis(pos: number, contentLength: number, viewportLength: number): number {
  const minVisible = Math.min(contentLength, viewportLength) * MIN_VISIBLE_FRACTION;
  const minPos = minVisible - contentLength;
  const maxPos = viewportLength - minVisible;
  // minPos can exceed maxPos when the viewport is much larger than minVisible requires --
  // clamp the clamp range itself so the content can't be forced outside [minPos, maxPos]
  // in an order that would otherwise flip min/max and produce a NaN-free but wrong result.
  return Math.min(Math.max(minPos, maxPos), Math.max(minPos, Math.min(maxPos, pos)));
}

// Keeps at least MIN_VISIBLE_FRACTION of the content's own extent inside the viewport,
// per axis, independent of the other axis.
export function clampPan(t: Transform, contentSize: Size, viewportSize: Size): Transform {
  const contentWidth = contentSize.width * t.scale;
  const contentHeight = contentSize.height * t.scale;
  return {
    scale: t.scale,
    tx: clampAxis(t.tx, contentWidth, viewportSize.width),
    ty: clampAxis(t.ty, contentHeight, viewportSize.height),
  };
}

// Letterboxes `contentSize` (the content div's untransformed CSS box) inside `viewportSize`:
// scale to the larger of the two fit ratios' minimum (so the whole design is visible), then
// center on the axis with slack.
export function fitTransform(contentSize: Size, viewportSize: Size): Transform {
  const scale = clampScale(Math.min(viewportSize.width / contentSize.width, viewportSize.height / contentSize.height));
  const tx = (viewportSize.width - contentSize.width * scale) / 2;
  const ty = (viewportSize.height - contentSize.height * scale) / 2;
  return { scale, tx, ty };
}

// The rest/fit state for a content box that is ALREADY contain-fitted by CSS (the viewer's
// .sv-stage): scale stays 1 (fitTransform would scale the already-fitted box UP), and the
// translate reproduces the flex `justify-content:center` the stage sits at today. Storing the
// transform in these absolute viewport coordinates is what lets clampPan/zoomAt apply verbatim.
export function centerTransform(contentSize: Size, viewportSize: Size): Transform {
  return {
    scale: 1,
    tx: (viewportSize.width - contentSize.width) / 2,
    ty: (viewportSize.height - contentSize.height) / 2,
  };
}
