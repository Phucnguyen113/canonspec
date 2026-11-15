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

/**
 * `entranceStyle` for a row of a live list, gated on the row having been there on first render
 * (`initialIds`, captured once with `useState(() => new Set(...))`). A row that a realtime
 * refresh adds later just appears: the entrance is for the page arriving, not for every update.
 */
export function entranceFor(id: string, index: number, initialIds: ReadonlySet<string>) {
  return initialIds.has(id) ? entranceStyle(index) : null;
}
