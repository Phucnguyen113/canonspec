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

  it('gives up waiting after 1000 ms so a stalled route never freezes the page', async () => {
    vi.useFakeTimers();
    const { doc, started } = fakeDoc();
    navigateWithTransition(vi.fn(), { doc, reducedMotion: false });
    let done = false;
    void started[0].then(() => (done = true));
    await vi.advanceTimersByTimeAsync(999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });
});
