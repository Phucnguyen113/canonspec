import { describe, expect, it } from 'vitest';
import type { BBoxPercent } from '@canonspec/shared';
import { cropBackground, cropView } from '../crop';

const design = { width: 1000, height: 2000 };

function inUnit(b: BBoxPercent) {
  expect(b.x).toBeGreaterThanOrEqual(0);
  expect(b.y).toBeGreaterThanOrEqual(0);
  expect(b.x + b.w).toBeLessThanOrEqual(1 + 1e-9);
  expect(b.y + b.h).toBeLessThanOrEqual(1 + 1e-9);
}

describe('cropView', () => {
  it('a centred bbox gives a frame holding it, padded by 4% of the larger side', () => {
    const bbox = { x: 0.4, y: 0.4, w: 0.2, h: 0.1 };
    const { frame, box } = cropView(design, bbox);
    inUnit(frame);
    inUnit(box);
    // 4% of 2000px = 80px: 0.08 of the width, 0.04 of the height.
    expect(frame.x).toBeCloseTo(0.32, 9);
    expect(frame.w).toBeCloseTo(0.36, 9);
    expect(frame.y).toBeCloseTo(0.36, 9);
    expect(frame.h).toBeCloseTo(0.18, 9);
    // The box maps back onto the bbox.
    expect(frame.x + box.x * frame.w).toBeCloseTo(bbox.x, 9);
    expect(frame.y + box.y * frame.h).toBeCloseTo(bbox.y, 9);
    expect(box.w * frame.w).toBeCloseTo(bbox.w, 9);
    expect(box.h * frame.h).toBeCloseTo(bbox.h, 9);
  });

  it('clamps a bbox at the right edge to the design', () => {
    const { frame, box } = cropView(design, { x: 0.8, y: 0.5, w: 0.2, h: 0.1 });
    expect(frame.x + frame.w).toBeCloseTo(1, 12);
    expect(frame.x).toBeCloseTo(0.72, 9);
    inUnit(frame);
    inUnit(box);
    expect(box.x + box.w).toBeCloseTo(1, 9);
  });

  it('gives a tiny bbox a frame at least 0.15 on each side', () => {
    const { frame, box } = cropView({ width: 1000, height: 1000 }, { x: 0.5, y: 0.995, w: 0.01, h: 0.01 }, 0);
    expect(frame.w).toBeGreaterThanOrEqual(0.15 - 1e-12);
    expect(frame.h).toBeGreaterThanOrEqual(0.15 - 1e-12);
    inUnit(frame);
    inUnit(box);
    // Grown around its centre on x; pushed back inside the design on y.
    expect(frame.x + frame.w / 2).toBeCloseTo(0.505, 9);
    expect(frame.y + frame.h).toBeCloseTo(1, 12);
  });

  it('keeps a bbox that runs off the design inside the frame', () => {
    const { frame, box } = cropView(design, { x: -0.1, y: 0.9, w: 0.3, h: 0.2 });
    inUnit(frame);
    inUnit(box);
  });

  it('survives a design with no size', () => {
    const { frame, box } = cropView({ width: 0, height: 0 }, { x: 0.4, y: 0.4, w: 0.2, h: 0.2 });
    inUnit(frame);
    inUnit(box);
    expect(Number.isFinite(frame.w) && Number.isFinite(box.w)).toBe(true);
  });
});

describe('cropBackground', () => {
  it('scales and places the design so the frame fills the element', () => {
    expect(cropBackground({ x: 0.25, y: 0.5, w: 0.5, h: 0.25 })).toEqual({ size: '200% 400%', position: '50% 66.6667%' });
  });

  it('a frame as large as the design is placed at 0', () => {
    expect(cropBackground({ x: 0, y: 0, w: 1, h: 1 })).toEqual({ size: '100% 100%', position: '0% 0%' });
  });
});
