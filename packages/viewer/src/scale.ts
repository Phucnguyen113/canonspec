import type { BBoxPercent } from '@screen-spec/shared';

export interface RectPercent {
  left: string;
  top: string;
  width: string;
  height: string;
  // Index signature purely to satisfy Preact's JSX.CSSProperties (which has one) when this
  // is passed straight into a `style` prop -- adds no runtime keys, doesn't affect equality
  // assertions in scale.test.ts.
  [key: string]: string;
}

// bbox fractions are already container-relative ([0,1] of the design frame) -- rendering
// them as CSS percentages, not computed pixels, is what makes hotspot/spotlight positions
// survive a container resize with zero JS: the browser re-evaluates '%' against the current
// box size on every layout pass, so there is nothing to recompute on `resize`.
export function toRectPercent(bbox: BBoxPercent): RectPercent {
  return {
    left: `${bbox.x * 100}%`,
    top: `${bbox.y * 100}%`,
    width: `${bbox.w * 100}%`,
    height: `${bbox.h * 100}%`,
  };
}

// clip-path: inset(top right bottom left) -- these are distances from each of the four box
// edges, not an origin+size rect, so the right/bottom args are derived from the opposite
// corner rather than reusing w/h directly.
export function toClipPathInset(bbox: BBoxPercent, radiusPx = 0): string {
  const top = bbox.y * 100;
  const left = bbox.x * 100;
  const right = 100 - (bbox.x + bbox.w) * 100;
  const bottom = 100 - (bbox.y + bbox.h) * 100;
  const round = radiusPx > 0 ? ` round ${radiusPx}px` : '';
  return `inset(${top}% ${right}% ${bottom}% ${left}%${round})`;
}

// Resolves a bbox% rect to actual pixels against a given container size -- used only where
// pixel values are unavoidable (callout card/line placement math in spotlight.ts), never for
// the hotspot/spotlight elements themselves (those stay in CSS % via toRectPercent/
// toClipPathInset so the browser handles resize for free).
export function toPixelRect(bbox: BBoxPercent, container: { width: number; height: number }) {
  return {
    left: bbox.x * container.width,
    top: bbox.y * container.height,
    width: bbox.w * container.width,
    height: bbox.h * container.height,
  };
}
