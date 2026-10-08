import { describe, expect, it } from 'vitest';
import { layoutBadges, type BadgeLayoutItem } from '../badge-layout';

function item(id: string, badge: number, x: number, y: number): BadgeLayoutItem {
  return { id, badge, bbox: { x, y, w: 0.1, h: 0.05 } };
}

// 1000x1000 with a 20px chip and no gap makes the arithmetic checkable by hand: one
// displacement step is exactly 20px, and 0.1 of the canvas is 100px.
const CANVAS = { width: 1000, height: 1000, chipDiameter: 20, gap: 0 };

function minPairDistance(points: Array<{ cx: number; cy: number }>): number {
  let min = Infinity;
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      min = Math.min(min, Math.hypot(points[i].cx - points[j].cx, points[i].cy - points[j].cy));
    }
  }
  return min;
}

describe('layoutBadges', () => {
  it('leaves a chip on its bbox corner when nothing collides', () => {
    const [placement] = layoutBadges([item('a', 1, 0.3, 0.4)], CANVAS);

    expect(placement).toMatchObject({ cx: 300, cy: 400, dx: 0, dy: 0, displaced: false });
  });

  it('separates two chips whose bbox corners are identical', () => {
    // The exact case traced from production: badges #20 and #22 share a top-left corner, so
    // one was drawn entirely underneath the other and could not be revealed by zooming.
    const placements = layoutBadges([item('a', 20, 0.5, 0.5), item('b', 22, 0.5, 0.5)], CANVAS);

    expect(placements[0]).toMatchObject({ cx: 500, cy: 500, displaced: false });
    expect(placements[1]).toMatchObject({ cx: 500, cy: 520, displaced: true });
    expect(minPairDistance(placements)).toBeGreaterThanOrEqual(20);
  });

  it('pushes the lower-badge chip first, so the same input always yields the same output', () => {
    const forwards = layoutBadges([item('a', 20, 0.5, 0.5), item('b', 22, 0.5, 0.5)], CANVAS);
    const backwards = layoutBadges([item('b', 22, 0.5, 0.5), item('a', 20, 0.5, 0.5)], CANVAS);

    // Same chips, same final positions -- only the order of the returned array differs,
    // because results come back in the caller's order, not placement order.
    expect(forwards.map((p) => [p.id, p.cx, p.cy])).toEqual([
      ['a', 500, 500],
      ['b', 500, 520],
    ]);
    expect(backwards.map((p) => [p.id, p.cx, p.cy])).toEqual([
      ['b', 500, 520],
      ['a', 500, 500],
    ]);
  });

  it('returns placements in the caller-supplied order, not badge order', () => {
    const placements = layoutBadges([item('c', 30, 0.1, 0.1), item('a', 10, 0.5, 0.5)], CANVAS);

    expect(placements.map((p) => p.id)).toEqual(['c', 'a']);
  });

  it('keeps every chip separated in a dense cluster', () => {
    // Five corners within a few pixels of each other -- more than the densest real cluster.
    const placements = layoutBadges(
      [
        item('a', 1, 0.5, 0.5),
        item('b', 2, 0.501, 0.5),
        item('c', 3, 0.5, 0.501),
        item('d', 4, 0.502, 0.502),
        item('e', 5, 0.499, 0.5),
      ],
      CANVAS,
    );

    expect(minPairDistance(placements)).toBeGreaterThanOrEqual(20);
    expect(placements.filter((p) => p.displaced)).toHaveLength(4);
  });

  it('reports dx/dy as the offset from the anchor the leader line must bridge', () => {
    const [, second] = layoutBadges([item('a', 1, 0.5, 0.5), item('b', 2, 0.5, 0.5)], CANVAS);

    expect(second).toMatchObject({ anchorX: 500, anchorY: 500, dx: 0, dy: 20 });
  });

  it('keeps a chip on a corner at the canvas origin fully inside the canvas', () => {
    // Unclamped, this chip would straddle (0,0) and be half-clipped by the stage's overflow
    // (or fall off the SVG canvas entirely) -- its number would silently vanish.
    const [placement] = layoutBadges([item('a', 1, 0, 0)], CANVAS);

    expect(placement).toMatchObject({ cx: 10, cy: 10 });
  });

  it('clamps chips for out-of-frame bboxes instead of rendering them off-canvas', () => {
    // Stored bboxes are legitimately outside [0,1] for out-of-frame Figma nodes; the write
    // schema deliberately refuses to clamp them.
    const [placement] = layoutBadges([item('a', 1, 1.4, -0.3)], CANVAS);

    expect(placement).toMatchObject({ cx: 990, cy: 10 });
  });

  it('still separates chips that both clamp against the same canvas edge', () => {
    const placements = layoutBadges([item('a', 1, -0.5, 0.5), item('b', 2, -0.9, 0.5)], CANVAS);

    expect(minPairDistance(placements)).toBeGreaterThanOrEqual(20);
  });

  it('drops items with a non-finite bbox rather than emitting a broken chip', () => {
    const placements = layoutBadges(
      [item('a', 1, 0.2, 0.2), { id: 'bad', badge: 2, bbox: { x: NaN, y: 0.3, w: 0.1, h: 0.1 } }],
      CANVAS,
    );

    expect(placements.map((p) => p.id)).toEqual(['a']);
  });

  it('honours the gap on top of the chip diameter', () => {
    const placements = layoutBadges([item('a', 1, 0.5, 0.5), item('b', 2, 0.5, 0.5)], {
      ...CANVAS,
      gap: 4,
    });

    expect(placements[1].cy).toBe(524);
  });

  it('needs no displacement once the render is large enough to separate the corners', () => {
    // Why zoom mitigates but cannot solve the problem: corners 0.004 apart separate at a
    // large render size, but two identical corners stay identical at every size.
    const near = [item('a', 1, 0.5, 0.5), item('b', 2, 0.504, 0.5)];

    expect(layoutBadges(near, CANVAS).some((p) => p.displaced)).toBe(true);
    expect(layoutBadges(near, { ...CANVAS, width: 6000, height: 6000 }).some((p) => p.displaced)).toBe(false);
    expect(
      layoutBadges([item('a', 1, 0.5, 0.5), item('b', 2, 0.5, 0.5)], {
        ...CANVAS,
        width: 6000,
        height: 6000,
      }).some((p) => p.displaced),
    ).toBe(true);
  });

  it('accepts an overlap rather than flinging a chip away from the region it labels', () => {
    // 40 chips on one corner exhausts the 32 alternative slots; the overflow stays put.
    const crowd = Array.from({ length: 40 }, (_, i) => item(`n${i}`, i + 1, 0.5, 0.5));
    const placements = layoutBadges(crowd, CANVAS);

    expect(placements).toHaveLength(40);
    for (const placement of placements) {
      expect(Math.hypot(placement.dx, placement.dy)).toBeLessThanOrEqual(4 * 20 * Math.SQRT2);
    }
  });
});
