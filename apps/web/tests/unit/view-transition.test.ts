import { afterEach, describe, expect, it, vi } from 'vitest';
import { navigateWithTransition, signalRouteChange } from '@/lib/view-transition';

// A fake document whose startViewTransition runs the update callback at once and keeps the
// promise it returns, the way the browser waits on it before animating to the new page.
function fakeDoc() {
  const started: Promise<unknown>[] = [];
  const doc = {
    startViewTransition: vi.fn((update: () => Promise<unknown> | void) => {
      started.push(Promise.resolve(update()));
      return {};
    }),
  };
  return { doc, started };
}

const settled = (p: Promise<unknown>) => Promise.race([p.then(() => true), new Promise((r) => setTimeout(() => r(false), 0))]);

afterEach(() => {
  vi.useRealTimers();
});

describe('navigateWithTransition', () => {
  it('navigates directly when the browser has no View Transitions API', () => {
    const navigate = vi.fn();
    navigateWithTransition(navigate, { doc: {}, reducedMotion: false });
    expect(navigate).toHaveBeenCalledOnce();
  });

  it('navigates directly under reduced motion', () => {
    const { doc } = fakeDoc();
    const navigate = vi.fn();
    navigateWithTransition(navigate, { doc, reducedMotion: true });
    expect(navigate).toHaveBeenCalledOnce();
    expect(doc.startViewTransition).not.toHaveBeenCalled();
  });

  it('wraps the navigation and holds the transition until the new route commits', async () => {
    const { doc, started } = fakeDoc();
    const navigate = vi.fn();
    navigateWithTransition(navigate, { doc, reducedMotion: false });
    expect(doc.startViewTransition).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledOnce();
    expect(await settled(started[0])).toBe(false);
    signalRouteChange();
    expect(await settled(started[0])).toBe(true);
  });

  // The browser stops rendering while it waits, so the cap is how long a slow route can freeze
  // the page before it simply appears without the crossfade.
  it('gives up waiting after 500 ms so a slow route never freezes the page for long', async () => {
    vi.useFakeTimers();
    const { doc, started } = fakeDoc();
    navigateWithTransition(vi.fn(), { doc, reducedMotion: false });
    let done = false;
    void started[0].then(() => (done = true));
    await vi.advanceTimersByTimeAsync(499);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });

  // Clicking the tab you are already on never changes the pathname, so the route signal would
  // never come and the page would sit frozen for the whole wait.
  it('navigates directly when the target is the current page', () => {
    const { doc } = fakeDoc();
    const navigate = vi.fn();
    navigateWithTransition(navigate, { doc, reducedMotion: false, samePage: true });
    expect(navigate).toHaveBeenCalledOnce();
    expect(doc.startViewTransition).not.toHaveBeenCalled();
  });
});
