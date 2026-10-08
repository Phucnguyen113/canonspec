import { describe, expect, it } from 'vitest';
import type { BBoxPercent } from '@screen-spec/shared';
import { toClipPathInset, toPixelRect, toRectPercent } from '../scale';

describe('toRectPercent', () => {
  it('converts fractions to percentage strings', () => {
    const bbox: BBoxPercent = { x: 0.25, y: 0.1, w: 0.5, h: 0.2 };
    expect(toRectPercent(bbox)).toEqual({ left: '25%', top: '10%', width: '50%', height: '20%' });
  });

  it('is the identity mapping regardless of container size -- CSS resolves % at layout time', () => {
    // No container argument exists on purpose: the whole point of storing bbox as a
    // fraction is that this function's output is correct at every container width without
    // being called again on resize.
    const bbox: BBoxPercent = { x: 0, y: 0, w: 1, h: 1 };
    expect(toRectPercent(bbox)).toEqual({ left: '0%', top: '0%', width: '100%', height: '100%' });
  });
});

describe('toClipPathInset', () => {
  it('derives right/bottom from the opposite edge, not from width/height directly', () => {
    const bbox: BBoxPercent = { x: 0.2, y: 0.1, w: 0.3, h: 0.4 };
    // right = 100 - (0.2+0.3)*100 = 50; bottom = 100 - (0.1+0.4)*100 = 50
    expect(toClipPathInset(bbox)).toBe('inset(10% 50% 50% 20%)');
  });

  it('goes to 0 on edges flush with the container', () => {
    expect(toClipPathInset({ x: 0, y: 0, w: 1, h: 1 })).toBe('inset(0% 0% 0% 0%)');
  });

  it('appends a rounded corner radius when requested', () => {
    expect(toClipPathInset({ x: 0, y: 0, w: 0.5, h: 0.5 }, 14)).toBe('inset(0% 50% 50% 0% round 14px)');
  });
});

describe('toPixelRect', () => {
  const bbox: BBoxPercent = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };

  it('scales proportionally with container size -- resizing never skews position', () => {
    const small = toPixelRect(bbox, { width: 800, height: 400 });
    const large = toPixelRect(bbox, { width: 1600, height: 800 }); // exactly 2x
    expect(large.left).toBe(small.left * 2);
    expect(large.top).toBe(small.top * 2);
    expect(large.width).toBe(small.width * 2);
    expect(large.height).toBe(small.height * 2);
  });

  it('computes absolute pixels at a given size', () => {
    expect(toPixelRect(bbox, { width: 1000, height: 500 })).toEqual({
      left: 250,
      top: 125,
      width: 500,
      height: 250,
    });
  });

  it('handles a non-square (rectangular) container without cross-axis bleed', () => {
    // width and height scale against their own axis only -- a wide container must not
    // stretch y-derived values using the x dimension or vice versa.
    const rect = toPixelRect({ x: 0, y: 0, w: 1, h: 1 }, { width: 2000, height: 100 });
    expect(rect).toEqual({ left: 0, top: 0, width: 2000, height: 100 });
  });
});
