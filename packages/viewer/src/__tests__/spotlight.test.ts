import { describe, expect, it } from 'vitest';
import type { SpecNode } from '@screen-spec/shared';
import type { FocusTagPlacement } from '../focus-rect';
import { connectorEndpoints, nestedHotspotOrigin, spotlightClipPath, spotlightOrigin } from '../spotlight';

function node(bbox: SpecNode['bbox']): SpecNode {
  return { id: 'n', bbox, designId: 'd1', zOrder: 0, badge: 1, itemType: 'Other', name: { vi: '', en: '', ja: '' } };
}

const stage = { width: 1000, height: 500 };

function parsePercentPair(origin: string): [number, number] {
  const [x, y] = origin.split(' ').map((v) => parseFloat(v));
  return [x, y];
}
describe('connectorEndpoints', () => {
  it("leaves the node's RIGHT edge and lands on the card's LEFT edge when the card is docked to the right", () => {
    const n = node({ x: 0.05, y: 0.4, w: 0.1, h: 0.1 }); // right edge = 0.15 * 1000 = 150; center y = 225
    const card = { left: 700, top: 12, width: 280, height: 400 }; // its center (840) sits right of the node
    const line = connectorEndpoints(n, stage, card);
    expect(line.lineX1).toBeCloseTo(150, 6); // node's right edge
    expect(line.lineY1).toBeCloseTo(225, 6); // node's vertical center
    expect(line.lineX2).toBeCloseTo(700, 6); // card's near (left) edge
    expect(line.lineY2).toBeCloseTo(225, 6); // meets the card at the node's height
  });

  it("leaves the node's LEFT edge and lands on the card's RIGHT edge when the card is to the left", () => {
    const n = node({ x: 0.85, y: 0.4, w: 0.1, h: 0.1 }); // left edge = 0.85 * 1000 = 850; center y = 225
    const card = { left: 20, top: 12, width: 280, height: 400 }; // its center (160) sits left of the node
    const line = connectorEndpoints(n, stage, card);
    expect(line.lineX1).toBeCloseTo(850, 6); // node's left edge
    expect(line.lineX2).toBeCloseTo(300, 6); // card's near (right) edge = 20 + 280
  });

  it("clamps the far end within the card's vertical span for a node above or below it", () => {
    const card = { left: 700, top: 100, width: 280, height: 200 }; // vertical span 100..300, padded to 114..286
    const above = connectorEndpoints(node({ x: 0.05, y: 0, w: 0.1, h: 0.02 }), stage, card); // center y = 5
    expect(above.lineY2).toBeCloseTo(114, 6);
    const below = connectorEndpoints(node({ x: 0.05, y: 0.98, w: 0.1, h: 0.02 }), stage, card); // center y = 495
    expect(below.lineY2).toBeCloseTo(286, 6);
  });

  // The node point is stage-relative and must be translated into the card's (wrap) space by
  // `origin`; the card rect is already in wrap space, so its own edges must NOT be shifted again.
  it('translates only the node endpoint by origin, never the already-wrap-space card edge', () => {
    const n = node({ x: 0.05, y: 0.4, w: 0.1, h: 0.1 });
    const card = { left: 700, top: 12, width: 280, height: 400 };
    const origin = { x: 50, y: 30 };
    const zeroed = connectorEndpoints(n, stage, card);
    const translated = connectorEndpoints(n, stage, card, origin);

    expect(translated.lineX1).toBeCloseTo(zeroed.lineX1 + origin.x, 6);
    expect(translated.lineY1).toBeCloseTo(zeroed.lineY1 + origin.y, 6);
    // The card edge is fixed in wrap space regardless of where the stage sits inside the wrap.
    expect(translated.lineX2).toBeCloseTo(zeroed.lineX2, 6);
    // The far end still meets the card at the node's (now translated) height, within the card span.
    expect(translated.lineY2).toBeCloseTo(zeroed.lineY2 + origin.y, 6);
  });
});

describe('spotlightClipPath', () => {
  it('reveals the full stage (no clip) when nothing is active', () => {
    expect(spotlightClipPath(null)).toBe('inset(0% 0% 0% 0%)');
  });

  it('clips to the active node bbox with the spotlight corner radius', () => {
    const n = node({ x: 0, y: 0, w: 0.5, h: 0.5 });
    expect(spotlightClipPath(n)).toBe('inset(0% 50% 50% 0% round 14px)');
  });

  // The frame is border-radius: min(14px, 22%) per axis, squared at the corner the tag touches
  // (styles.ts .sv-spot-frame). The reveal has to match or dimmed wedges show inside the frame.
  describe('with a measured stage', () => {
    const geom = (placement: FocusTagPlacement, zoom = 1) => ({ stagePx: { width: 1000 * zoom, height: 500 * zoom }, zoom, placement });
    const aboveLeft: FocusTagPlacement = { vertical: 'above', horizontal: 'left', maxWidthPx: 200 };

    it('caps each corner at 14px for a large frame and squares only the tag corner', () => {
      const n = node({ x: 0, y: 0, w: 0.5, h: 0.5 }); // 500x250 px
      expect(spotlightClipPath(n, geom(aboveLeft))).toBe('inset(0% 50% 50% 0% round 0px 14px 14px 14px / 0px 14px 14px 14px)');
    });

    it('shrinks the radius to 22% of a small frame, per axis (a 32x32 frame gets 7.04px)', () => {
      const n = node({ x: 0.1, y: 0.1, w: 0.032, h: 0.064 }); // 32x32 px
      const out = spotlightClipPath(n, geom({ vertical: 'below', horizontal: 'right', maxWidthPx: 200 }));
      expect(out).toContain('round 7.04px 7.04px 0px 7.04px / 7.04px 7.04px 0px 7.04px');
    });

    it('works in layout px: a zoomed stage does not change the radius', () => {
      const n = node({ x: 0, y: 0, w: 0.032, h: 0.064 });
      expect(spotlightClipPath(n, geom(aboveLeft, 2))).toBe(spotlightClipPath(n, geom(aboveLeft, 1)));
    });

    it('squares the top-right corner for an inside-right tag', () => {
      const n = node({ x: 0, y: 0, w: 0.5, h: 0.5 });
      expect(spotlightClipPath(n, geom({ vertical: 'inside', horizontal: 'right', maxWidthPx: 200 }))).toContain('round 14px 0px 14px 14px');
    });
  });
});

describe('spotlightOrigin', () => {
  it('falls back to the element center when nothing is active', () => {
    expect(spotlightOrigin(null)).toBe('50% 50%');
  });

  it('anchors at the active node center so the pop-out scale grows around the node itself', () => {
    const n = node({ x: 0.25, y: 0.5, w: 0.25, h: 0.25 });
    expect(spotlightOrigin(n)).toBe('37.5% 62.5%');
  });
});

describe('nestedHotspotOrigin', () => {
  const container = node({ x: 0.2, y: 0.2, w: 0.6, h: 0.4 }); // center: 0.5, 0.4

  it('returns null when nothing is active -- an unscaled sharp layer needs no compensation', () => {
    expect(nestedHotspotOrigin(node({ x: 0.3, y: 0.3, w: 0.1, h: 0.1 }), null)).toBeNull();
  });

  it('returns null for a node outside the active node -- it overlays the UNSCALED blur layer', () => {
    expect(nestedHotspotOrigin(node({ x: 0.85, y: 0.3, w: 0.1, h: 0.1 }), container)).toBeNull();
  });

  it('returns null for a node only partially inside -- it straddles the reveal edge', () => {
    expect(nestedHotspotOrigin(node({ x: 0.75, y: 0.3, w: 0.2, h: 0.1 }), container)).toBeNull();
  });

  it('anchors a nested node at the active node center, expressed in the nested box', () => {
    // Child at x 0.3..0.4, y 0.3..0.4. Anchor (0.5, 0.4) sits 2 child-widths right of its
    // left edge and 1 child-height below its top edge. Compared numerically because the
    // fraction math leaves float noise in the last digits, which CSS resolves identically.
    const [x, y] = parsePercentPair(nestedHotspotOrigin(node({ x: 0.3, y: 0.3, w: 0.1, h: 0.1 }), container)!);
    expect(x).toBeCloseTo(200, 6);
    expect(y).toBeCloseTo(100, 6);
  });

  it('anchors the active node on itself so its own badge travels with the scaled reveal', () => {
    const [x, y] = parsePercentPair(nestedHotspotOrigin(container, container)!);
    expect(x).toBeCloseTo(50, 6);
    expect(y).toBeCloseTo(50, 6);
  });

  it('maps the nested box to the same absolute point the sharp layer scales about', () => {
    const child = node({ x: 0.3, y: 0.3, w: 0.1, h: 0.1 });
    const [ox, oy] = parsePercentPair(nestedHotspotOrigin(child, container)!).map((v) => v / 100);
    // Resolve the percentages against the child's own box, in stage px.
    const anchorPx = {
      x: (child.bbox.x + ox * child.bbox.w) * stage.width,
      y: (child.bbox.y + oy * child.bbox.h) * stage.height,
    };
    const sharpAnchorPx = {
      x: (container.bbox.x + container.bbox.w / 2) * stage.width,
      y: (container.bbox.y + container.bbox.h / 2) * stage.height,
    };
    expect(anchorPx.x).toBeCloseTo(sharpAnchorPx.x, 6);
    expect(anchorPx.y).toBeCloseTo(sharpAnchorPx.y, 6);
  });
});
