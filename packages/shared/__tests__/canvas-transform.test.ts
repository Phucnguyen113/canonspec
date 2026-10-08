import { describe, expect, it } from 'vitest';
import { centerTransform, zoomAt, clampScale, MIN_SCALE, MAX_SCALE } from '../canvas-transform';

describe('centerTransform', () => {
  it('centres content smaller than the viewport at scale 1', () => {
    expect(centerTransform({ width: 400, height: 300 }, { width: 1000, height: 700 })).toEqual({
      scale: 1,
      tx: 300, // (1000 - 400) / 2
      ty: 200, // (700 - 300) / 2
    });
  });

  it('returns zero translate when content exactly fills the viewport', () => {
    expect(centerTransform({ width: 800, height: 600 }, { width: 800, height: 600 })).toEqual({
      scale: 1,
      tx: 0,
      ty: 0,
    });
  });
});

describe('zoomAt (characterisation — behaviour must not change after the move)', () => {
  it('keeps the point under the cursor fixed', () => {
    const t = { scale: 1, tx: 0, ty: 0 };
    const next = zoomAt(t, { x: 100, y: 100 }, 2);
    expect(next.scale).toBe(2);
    // the screen x under the cursor is invariant: tx' + worldPoint*scale' === cursor.x
    // worldPoint before = (100 - 0)/1 = 100; after: -100 + 100*2 = 100
    expect(next.tx + 100 * next.scale).toBe(100);
  });

  it('clamps scale to the shared bounds', () => {
    expect(clampScale(100)).toBe(MAX_SCALE);
    expect(clampScale(0.01)).toBe(MIN_SCALE);
  });
});
