import { describe, expect, it } from 'vitest';
import type { SpecNode } from '@screen-spec/shared';
import { focusRect, focusTagPlacement, withFocusRect, FOCUS_MIN_PX } from '../focus-rect';

const stage = { width: 1000, height: 500 };

function node(bbox: SpecNode['bbox']): SpecNode {
  return { id: 'n', bbox, designId: 'd1', zOrder: 0, badge: 1, itemType: 'Other', name: { vi: '', en: '', ja: '' } };
}

describe('focusRect', () => {
  it('expands a tiny bbox to the minimum on both axes, keeping its centre', () => {
    // 9px x 9px at (500, 250) on a 1000x500 stage.
    const r = focusRect({ x: 0.5, y: 0.5, w: 0.009, h: 0.018 }, stage);
    expect(r.w * stage.width).toBeCloseTo(FOCUS_MIN_PX, 6);
    expect(r.h * stage.height).toBeCloseTo(FOCUS_MIN_PX, 6);
    expect(r.x + r.w / 2).toBeCloseTo(0.5 + 0.009 / 2, 6);
    expect(r.y + r.h / 2).toBeCloseTo(0.5 + 0.018 / 2, 6);
  });

  it('returns the very same bbox object when it is already large enough', () => {
    const bbox = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }; // 200px x 100px
    expect(focusRect(bbox, stage)).toBe(bbox);
  });

  it('expands only the axis that is too small', () => {
    const r = focusRect({ x: 0.1, y: 0.5, w: 0.2, h: 0.01 }, stage); // 200px x 5px
    expect(r.x).toBe(0.1);
    expect(r.w).toBe(0.2);
    expect(r.h * stage.height).toBeCloseTo(FOCUS_MIN_PX, 6);
  });

  it('shifts an expanded rect back inside the stage at the top-left corner instead of overflowing', () => {
    const r = focusRect({ x: 0, y: 0, w: 0.005, h: 0.01 }, stage);
    expect(r.x).toBe(0);
    expect(r.y).toBe(0);
    expect(r.w * stage.width).toBeCloseTo(FOCUS_MIN_PX, 6);
    expect(r.h * stage.height).toBeCloseTo(FOCUS_MIN_PX, 6);
  });

  it('shifts an expanded rect back inside the stage at the bottom-right corner', () => {
    const r = focusRect({ x: 0.995, y: 0.99, w: 0.005, h: 0.01 }, stage);
    expect(r.x + r.w).toBeCloseTo(1, 6);
    expect(r.y + r.h).toBeCloseTo(1, 6);
  });

  it('never grows past the whole stage when the stage is smaller than the minimum', () => {
    const r = focusRect({ x: 0.4, y: 0.4, w: 0.1, h: 0.1 }, { width: 20, height: 20 });
    expect(r).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });

  it('leaves the bbox alone for an unmeasured (zero-size) stage', () => {
    const bbox = { x: 0.5, y: 0.5, w: 0.001, h: 0.001 };
    expect(focusRect(bbox, { width: 0, height: 0 })).toBe(bbox);
  });
});

describe('withFocusRect', () => {
  it('passes null and unmeasured stages straight through', () => {
    const n = node({ x: 0.5, y: 0.5, w: 0.001, h: 0.001 });
    expect(withFocusRect(null, stage)).toBeNull();
    expect(withFocusRect(n, null)).toBe(n);
  });

  it('returns the same node when its bbox needs no expanding, and a copy with the focus bbox otherwise', () => {
    const big = node({ x: 0.1, y: 0.1, w: 0.2, h: 0.2 });
    expect(withFocusRect(big, stage)).toBe(big);
    const tiny = node({ x: 0.5, y: 0.5, w: 0.009, h: 0.018 });
    const out = withFocusRect(tiny, stage)!;
    expect(out).not.toBe(tiny);
    expect(out.id).toBe('n');
    expect(out.bbox.w * stage.width).toBeCloseTo(FOCUS_MIN_PX, 6);
    expect(tiny.bbox.w).toBe(0.009); // input untouched
  });
});

describe('focusTagPlacement', () => {
  it('defaults to above-left when there is room above and to the right', () => {
    expect(focusTagPlacement({ x: 0.1, y: 0.4, w: 0.1, h: 0.1 }, stage)).toEqual({ vertical: 'above', horizontal: 'left', maxWidthPx: 200 });
  });

  it('flips below when the frame sits at the top of the stage', () => {
    expect(focusTagPlacement({ x: 0.1, y: 0.01, w: 0.1, h: 0.1 }, stage).vertical).toBe('below');
  });

  it('counts the 1.05 pop-out growth when deciding there is room above', () => {
    // top edge at 22px, but a 400px-tall frame grows 10px upward under the 1.05 scale -> 12px left, under 20.
    expect(focusTagPlacement({ x: 0.1, y: 0.044, w: 0.1, h: 0.8 }, stage).vertical).toBe('below');
  });

  it('aligns right when a 200px tag would run past the stage right edge', () => {
    expect(focusTagPlacement({ x: 0.85, y: 0.4, w: 0.1, h: 0.1 }, stage).horizontal).toBe('right');
  });

  it('flips below and aligns right together in the top-right corner', () => {
    expect(focusTagPlacement({ x: 0.9, y: 0, w: 0.1, h: 0.05 }, stage)).toEqual({ vertical: 'below', horizontal: 'right', maxWidthPx: 200 });
  });

  it('goes inside when neither side has room (a container as tall as the stage)', () => {
    expect(focusTagPlacement({ x: 0, y: 0, w: 1, h: 1 }, stage)).toEqual({ vertical: 'inside', horizontal: 'left', maxWidthPx: 200 });
  });

  it('on a narrow stage keeps the number pill on screen: picks the roomier side and caps the tag to it', () => {
    const narrow = { width: 300, height: 650 };
    const rect = { x: 0.45, y: 0.5, w: 0.1, h: 0.05 };
    const p = focusTagPlacement(rect, narrow);
    const frameLeft = rect.x * narrow.width - 0.025 * rect.w * narrow.width;
    const frameRight = (rect.x + rect.w) * narrow.width + 0.025 * rect.w * narrow.width;
    const room = p.horizontal === 'left' ? narrow.width - frameLeft : frameRight;
    expect(p.maxWidthPx).toBeLessThanOrEqual(room);
    expect(p.maxWidthPx).toBeLessThan(200);
    expect(p.maxWidthPx).toBeGreaterThan(0);
    // The tag starts at (left: frameLeft, right: frameRight - maxWidth) and must not leave the stage.
    const start = p.horizontal === 'left' ? frameLeft : frameRight - p.maxWidthPx;
    expect(start).toBeGreaterThanOrEqual(0);
  });

  it('prefers right-alignment only when the left side has room for a full tag', () => {
    const p = focusTagPlacement({ x: 0.85, y: 0.4, w: 0.1, h: 0.1 }, stage);
    expect(p.horizontal).toBe('right');
    expect(p.maxWidthPx).toBe(200);
  });
});
