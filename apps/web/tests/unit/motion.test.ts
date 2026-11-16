import { describe, expect, it, vi } from 'vitest';
import { entranceFor, entranceStyle, MAX_STAGGERED, rafThrottle } from '@/lib/motion';

describe('entranceStyle', () => {
  it('staggers the first 12 rows and leaves the rest still', () => {
    expect(MAX_STAGGERED).toBe(12);
    expect(entranceStyle(0)).toEqual({ className: 'animate-blur-in', style: { '--i': 0 } });
    expect(entranceStyle(11)?.style).toEqual({ '--i': 11 });
    expect(entranceStyle(12)).toBeNull();
    expect(entranceStyle(500)).toBeNull();
  });

  it('a negative index gets no animation', () => {
    expect(entranceStyle(-1)).toBeNull();
  });
});

describe('rafThrottle', () => {
  it('calls once per frame with the latest arguments', () => {
    const frames: FrameRequestCallback[] = [];
    const fn = vi.fn();
    const throttled = rafThrottle(fn, (cb) => frames.push(cb));
    throttled(1);
    throttled(2);
    throttled(3);
    expect(fn).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);
    frames[0](0);
    expect(fn).toHaveBeenCalledExactlyOnceWith(3);
    throttled(4);
    expect(frames).toHaveLength(2);
  });
});

describe('entranceFor', () => {
  // Index each row had on the list's first render.
  const firstRender = new Map([
    ['a', 0],
    ['b', 1],
    ['late', 14],
  ]);

  it('uses the index a row had on first render, not where a filter or sort puts it now', () => {
    expect(entranceFor('b', firstRender, false)).toEqual(entranceStyle(1));
    // Row 14 moved up to index 3 by a search: it must not start blurring in mid-page.
    expect(entranceFor('late', firstRender, false)).toBeNull();
  });

  it('a row a realtime refresh added after mount never animates', () => {
    expect(entranceFor('new', firstRender, false)).toBeNull();
  });

  it('nothing animates once the list has settled', () => {
    expect(entranceFor('a', firstRender, true)).toBeNull();
  });
});
