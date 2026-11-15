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
  it('animates only rows that were there on first render', () => {
    const initial = new Set(['a', 'b']);
    expect(entranceFor('a', 0, initial)).toEqual(entranceStyle(0));
    // A row a realtime refresh added after mount renders still, even at a low index.
    expect(entranceFor('new', 0, initial)).toBeNull();
    expect(entranceFor('b', 12, initial)).toBeNull();
  });
});
