'use client';

import { useEffect, useRef } from 'react';
import { rafThrottle } from '@/lib/motion';

// Where each beam runs: a vertical or horizontal grid line, as a multiple of the 40px grid, with
// its own duration and delay so two beams never move in step.
const BEAMS = [
  { axis: 'y', line: 3, duration: 7, delay: 0 },
  { axis: 'x', line: 2, duration: 9, delay: 2.5 },
  { axis: 'y', line: 11, duration: 8, delay: 4 },
] as const;

/**
 * The front-screen backdrop (docs/design-system.md, Motion): a fine grid fading out from the top,
 * a soft accent spotlight that follows the pointer, and up to three light beams sliding along
 * grid lines. Decoration only -- aria-hidden and pointer-events: none.
 *
 * Render it as a direct child of the page's `relative isolate` container (the `.shell`), not
 * inside the header row: see `.fx-backdrop` in globals.css for why. `className` places it --
 * `fx-hero` (default) is the top band of a list page; the sign-in hero passes `inset-0`.
 * `isolate` makes that container a stacking context, so a `fixed` dialog rendered inside it would
 * stack under the mobile top bar: keep FxBackdrop off pages that open such dialogs in-place.
 * Never used on work screens (Curate, View, editors, forms, admin, settings).
 *
 * The spotlight listener is not attached under prefers-reduced-motion or on a device without
 * hover (there is no pointer to follow), and the beams are hidden by CSS under reduced motion.
 */
export function FxBackdrop({ beams = 2, className = 'fx-hero' }: { beams?: number; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || matchMedia('(hover: none)').matches) return;
    const move = rafThrottle((x: number, y: number) => {
      const rect = el.getBoundingClientRect();
      el.style.setProperty('--spot-x', `${Math.round(x - rect.left)}px`);
      el.style.setProperty('--spot-y', `${Math.round(y - rect.top)}px`);
    });
    const onMove = (e: PointerEvent) => move(e.clientX, e.clientY);
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, []);

  return (
    <div ref={ref} aria-hidden className={`fx-backdrop ${className}`}>
      <div className="fx-grid" />
      <div className="fx-spot" />
      {BEAMS.slice(0, Math.min(Math.max(beams, 0), BEAMS.length)).map((beam) => (
        <span
          key={`${beam.axis}${beam.line}`}
          className={`fx-beam fx-beam-${beam.axis}`}
          style={{ '--line': beam.line, '--dur': `${beam.duration}s`, '--delay': `${beam.delay}s` } as React.CSSProperties}
        />
      ))}
    </div>
  );
}
