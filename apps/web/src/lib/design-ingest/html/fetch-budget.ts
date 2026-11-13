// What one render may fetch from the CDNs on the page's behalf (limits.ts): at most
// HTML_FETCH_MAX_CONCURRENT fetches at a time, HTML_FETCH_MAX_REQUESTS in all and
// HTML_FETCH_MAX_TOTAL_BYTES of bodies in all. Each fetch is still capped on its own by
// fetchAllowed (FETCH_MAX_BYTES), so the app holds at most CONCURRENT × FETCH_MAX_BYTES at once;
// this bounds what one upload can make the app download in total. Passing the count or the bytes
// is a trip (the render is rejected), not a warning.
import { HTML_FETCH_MAX_CONCURRENT, HTML_FETCH_MAX_REQUESTS, HTML_FETCH_MAX_TOTAL_BYTES } from './limits';

export const FETCH_BUDGET_REASON = 'too many or too large external resources';

export class FetchBudget {
  private requests = 0;
  private bytes = 0;
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  /** Counts one request; false = over HTML_FETCH_MAX_REQUESTS. */
  chargeRequest(): boolean {
    this.requests++;
    return this.requests <= HTML_FETCH_MAX_REQUESTS;
  }

  /** Adds a fetched body; false = the render's bodies are now over HTML_FETCH_MAX_TOTAL_BYTES. */
  chargeBytes(bytes: number): boolean {
    this.bytes += bytes;
    return this.bytes <= HTML_FETCH_MAX_TOTAL_BYTES;
  }

  /** Runs `work` once fewer than HTML_FETCH_MAX_CONCURRENT others are running. */
  async limit<T>(work: () => Promise<T>): Promise<T> {
    if (this.active >= HTML_FETCH_MAX_CONCURRENT) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.active++;
    try {
      return await work();
    } finally {
      // Hand the slot straight to the next waiter (active stays the same), else free it.
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }

  /** The trip reason, with the limit that was passed. */
  static reason(what: 'requests' | 'bytes'): string {
    return what === 'requests'
      ? `${FETCH_BUDGET_REASON}: more than ${HTML_FETCH_MAX_REQUESTS} requests`
      : `${FETCH_BUDGET_REASON}: more than ${HTML_FETCH_MAX_TOTAL_BYTES / 1024 / 1024} MiB in all`;
  }
}
