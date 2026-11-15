import type { CSSProperties } from 'react';

/**
 * How many rows of a list get an entrance animation. Past this the rows are already below the
 * fold or arriving late enough to read as lag, and a long list animating row by row is the cost
 * the spec forbids on busy screens. Rows after it simply render.
 */
export const MAX_STAGGERED = 12;

/**
 * The blur-in entrance for row `index` of a list (globals.css `.animate-blur-in`, staggered by
 * `--i`), or null when the row should not animate. Spread `className` and `style` onto the row.
 */
export function entranceStyle(index: number): { className: string; style: CSSProperties } | null {
  if (index < 0 || index >= MAX_STAGGERED) return null;
  return { className: 'animate-blur-in', style: { '--i': index } as CSSProperties };
}

/**
 * Wraps `fn` so it runs at most once per animation frame, with the arguments of the latest call
 * in that frame. For pointer tracking: `pointermove` fires far more often than the screen paints.
 */
export function rafThrottle<A extends unknown[]>(
  fn: (...args: A) => void,
  raf: (cb: FrameRequestCallback) => number = (cb) => requestAnimationFrame(cb),
): (...args: A) => void {
  let pending: A | null = null;
  return (...args: A) => {
    const scheduled = pending !== null;
    pending = args;
    if (scheduled) return;
    raf(() => {
      const latest = pending!;
      pending = null;
      fn(...latest);
    });
  };
}

/** How long after mount a live list keeps its entrance classes (the last stagger plus the run). */
export const ENTRANCE_SETTLE_MS = 1000;

/**
 * `entranceStyle` for a row of a live list (search, sort, realtime). The entrance is for the
 * page arriving, not for every update, so it keys off the index the row had on the FIRST render
 * (`firstRender`, captured once with `useState`), never its current position -- otherwise a
 * search that moves row 14 to row 3 would re-add the class and blur a mounted row in again.
 * A row added after mount is not in `firstRender`; once `settled` (ENTRANCE_SETTLE_MS after
 * mount) no row animates, so rows a filter brings back just appear.
 */
export function entranceFor(id: string, firstRender: ReadonlyMap<string, number>, settled: boolean) {
  const index = firstRender.get(id);
  return settled || index === undefined ? null : entranceStyle(index);
}
