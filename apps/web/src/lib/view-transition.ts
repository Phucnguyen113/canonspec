// View Transitions for client navigations between a screen's sub-pages (the Curate | View tabs),
// as progressive enhancement: `document.startViewTransition` wraps the router push, and a browser
// without it -- or a reader who asked for reduced motion -- just navigates.
//
// Not Next's `experimental.viewTransition` / React's <ViewTransition>: the React this app pins
// does not export it, and the app also ships as the CLI's standalone build (spec 2026-11-15,
// step 4). The cost of doing it by hand is knowing when the new route has rendered, which is
// what `signalRouteChange` (called by RouteChangeSignal on every pathname change) is for.

const MAX_WAIT_MS = 1000;

let pending: (() => void) | null = null;

/** Resolves on the next `signalRouteChange()`, or after 1000 ms -- whichever comes first. */
export function routeCommitted(): Promise<void> {
  pending?.();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, MAX_WAIT_MS);
    function done() {
      clearTimeout(timer);
      if (pending === done) pending = null;
      resolve();
    }
    pending = done;
  });
}

/** The new route has rendered. */
export function signalRouteChange(): void {
  pending?.();
}

type TransitionDoc = { startViewTransition?: (update: () => Promise<void> | void) => unknown };

export function navigateWithTransition(
  navigate: () => void,
  env: { doc?: TransitionDoc; reducedMotion?: boolean } = {},
): void {
  const doc: TransitionDoc = env.doc ?? (document as TransitionDoc);
  const reduced = env.reducedMotion ?? matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced || typeof doc.startViewTransition !== 'function') {
    navigate();
    return;
  }
  doc.startViewTransition(() => {
    const committed = routeCommitted();
    navigate();
    return committed;
  });
}
