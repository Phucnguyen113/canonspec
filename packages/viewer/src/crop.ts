import type { BBoxPercent } from '@canonspec/shared';

// The crop beside a spec issue (design 2026-12-22 §5.5.4): a window on the design around the
// issue's box, drawn from the design image itself (no stored image). Pure geometry, so the
// viewer's only job is to turn it into CSS.

const DEFAULT_PAD = 0.04;
const MIN_SIDE = 0.15;

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

// One axis: grow [lo, hi] by pad, clamp to [0,1], then widen to `min` around its centre and push
// it back inside [0,1] if that ran off an edge.
function axis(lo: number, hi: number, pad: number, min: number): [number, number] {
  let a = clamp01(lo - pad);
  let b = clamp01(hi + pad);
  if (b - a < min) {
    const centre = (lo + hi) / 2;
    a = centre - min / 2;
    b = centre + min / 2;
    if (a < 0) {
      b -= a;
      a = 0;
    }
    if (b > 1) {
      a -= b - 1;
      b = 1;
    }
    a = clamp01(a);
  }
  return [a, b];
}

/**
 * `frame`: the crop as fractions of the design -- the bbox grown by `pad` (a fraction of the
 * design's larger side), clamped to the design, at least 0.15 wide and tall. `box`: the bbox
 * inside the frame, as fractions of the frame.
 */
export function cropView(
  design: { width: number; height: number },
  bbox: BBoxPercent,
  pad: number = DEFAULT_PAD,
): { frame: BBoxPercent; box: BBoxPercent } {
  // A bbox may run off the design (extract.ts does not clamp); only its visible part is framed.
  const x0 = clamp01(bbox.x);
  const y0 = clamp01(bbox.y);
  const x1 = Math.max(x0, clamp01(bbox.x + bbox.w));
  const y1 = Math.max(y0, clamp01(bbox.y + bbox.h));
  // The pad is one length in pixels on both axes; a design with no size falls back to a square.
  const w = design.width > 0 ? design.width : 1;
  const h = design.height > 0 ? design.height : 1;
  const padPx = pad * Math.max(w, h);
  const [fx0, fx1] = axis(x0, x1, padPx / w, MIN_SIDE);
  const [fy0, fy1] = axis(y0, y1, padPx / h, MIN_SIDE);
  const frame = { x: fx0, y: fy0, w: fx1 - fx0, h: fy1 - fy0 };
  const box = {
    x: (x0 - fx0) / frame.w,
    y: (y0 - fy0) / frame.h,
    w: (x1 - x0) / frame.w,
    h: (y1 - y0) / frame.h,
  };
  return { frame, box };
}

function pct(v: number): string {
  return `${Number(v.toFixed(4))}%`;
}

/**
 * CSS `background-size` / `background-position` that show exactly `frame` of the design in an
 * element of the frame's aspect ratio. A percentage position p puts the image's p-point on the
 * element's p-point, so p = x / (1 - w) shifts the image left by x of its own width.
 */
export function cropBackground(frame: BBoxPercent): { size: string; position: string } {
  const pos = (start: number, side: number) => (side >= 1 ? 0 : (start / (1 - side)) * 100);
  return {
    size: `${pct(100 / frame.w)} ${pct(100 / frame.h)}`,
    position: `${pct(pos(frame.x, frame.w))} ${pct(pos(frame.y, frame.h))}`,
  };
}
