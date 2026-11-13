// The app fetching an allowlisted CDN resource on behalf of a page being rendered (spec §4 layer 2).
// Chromium has no network of its own: every request the page makes is intercepted, and only what
// this function returns is fulfilled into the page. So this is the ONLY egress path for a design's
// HTML -- an SSRF boundary. Every URL it touches (the first one and each redirect Location) is
// judged by the same rule as the static scan: https, exact host match on the allowlist, no
// userinfo, no explicit port, no IP literal.
//
// Not checked: what the allowlisted names resolve to. The allowlist is a handful of public CDNs
// matched exactly, and the spec accepts trusting their DNS.
//
// GET only, no body, no cookies or credentials; the caller refuses any other intercepted method
// before getting here.
import { FETCH_MAX_BYTES, FETCH_MAX_REDIRECTS, FETCH_TIMEOUT_MS } from './limits';
import { judgeUrl } from './scan';

/** `policy`: the URL (or a redirect) is one the page may never load -- scheme, host, port,
 * userinfo, a redirect off the allowlist. The renderer treats it as an attack and rejects the
 * whole render. `transient`: an allowed resource could not be fetched this time (timeout, size,
 * network, a CDN redirecting too often) -- only that request fails. */
export type FetchRefusalKind = 'policy' | 'transient';

export class FetchRefused extends Error {
  constructor(readonly reason: string, readonly kind: FetchRefusalKind, options?: { cause?: unknown }) {
    super(`Refused to fetch: ${reason}`, options);
    this.name = 'FetchRefused';
  }
}

export interface FetchedResource {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

// Never passed back to the page: hop-by-hop headers, cookies, `location` (redirects are followed
// here, never by the browser), and the encoding/length of a body fetch has already decoded.
const DROPPED_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'set-cookie',
  'set-cookie2',
  'content-encoding',
  'content-length',
  'location',
]);

const MAX_MB = FETCH_MAX_BYTES / (1024 * 1024);

/** Fetches `url` if it, and every redirect on the way, is https on `allowedHosts`. Throws
 * FetchRefused otherwise, and when the body passes FETCH_MAX_BYTES, the redirects pass
 * FETCH_MAX_REDIRECTS, the whole exchange (body included) passes FETCH_TIMEOUT_MS, or the network
 * fails. */
export async function fetchAllowed(
  url: string,
  allowedHosts: readonly string[],
  fetchImpl: typeof fetch = fetch,
): Promise<FetchedResource> {
  const allowed = new Set(allowedHosts.map((host) => host.toLowerCase()));
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Raced rather than left to the signal alone: the deadline holds even if a fetch ignores it.
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new FetchRefused(`timed out after ${FETCH_TIMEOUT_MS}ms`, 'transient'));
    }, FETCH_TIMEOUT_MS);
  });
  try {
    return await Promise.race([follow(url, allowed, fetchImpl, controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function follow(
  url: string,
  allowed: ReadonlySet<string>,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<FetchedResource> {
  let current = judge(url, allowed);
  for (let redirects = 0; ; redirects++) {
    let response: Response;
    try {
      response = await fetchImpl(current, { method: 'GET', redirect: 'manual', credentials: 'omit', cache: 'no-store', signal });
    } catch (error) {
      throw new FetchRefused(`network error fetching ${current}`, 'transient', { cause: error });
    }
    const location = response.headers.get('location');
    if (!REDIRECT_STATUSES.has(response.status) || location === null) {
      return { status: response.status, headers: passedHeaders(response.headers), body: await readCapped(response, signal) };
    }
    await response.body?.cancel().catch(() => {});
    if (redirects >= FETCH_MAX_REDIRECTS) throw new FetchRefused(`more than ${FETCH_MAX_REDIRECTS} redirects from ${url}`, 'transient');
    current = judge(resolve(location, current), allowed, current);
  }
}

/** The URL as the WHATWG parser normalizes it (what actually gets requested), if allowed. */
function judge(raw: string, allowed: ReadonlySet<string>, redirectedFrom?: string): string {
  const via = redirectedFrom ? ` (redirect from ${redirectedFrom})` : '';
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new FetchRefused(`"${raw.slice(0, 200)}" is not an absolute URL${via}`, 'policy');
  }
  // judgeUrl lets data: and #fragments through for the page; here only https may be fetched.
  if (parsed.protocol !== 'https:') throw new FetchRefused(`${parsed.protocol} URLs are not fetched: ${parsed.href.slice(0, 200)}${via}`, 'policy');
  const verdict = judgeUrl(parsed.href, allowed);
  if (verdict.kind !== 'allowed') {
    const why = verdict.kind === 'forbidden' ? verdict.reason : 'not an absolute URL';
    throw new FetchRefused(`${parsed.href.slice(0, 200)}: ${why}${via}`, 'policy');
  }
  return parsed.href;
}

function resolve(location: string, base: string): string {
  try {
    return new URL(location, base).href;
  } catch {
    // Where it would go can't be judged, so it is not trusted to stay on the allowlist.
    throw new FetchRefused(`unparseable redirect "${location.slice(0, 200)}" from ${base}`, 'policy');
  }
}

/** Reads the body, giving up the moment it passes FETCH_MAX_BYTES (never buffering the rest). */
async function readCapped(response: Response, signal: AbortSignal): Promise<Buffer> {
  const tooLarge = () => new FetchRefused(`response from ${response.url || 'the CDN'} is larger than ${MAX_MB}MB`, 'transient');
  const declared = Number(response.headers.get('content-length'));
  if (declared > FETCH_MAX_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const stop = () => void reader.cancel().catch(() => {});
  signal.addEventListener('abort', stop, { once: true });
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > FETCH_MAX_BYTES) {
        stop();
        throw tooLarge();
      }
      chunks.push(value);
    }
  } finally {
    signal.removeEventListener('abort', stop);
  }
  // A cancel on abort ends the read loop as if the body were complete; never return that.
  if (signal.aborted) throw new FetchRefused(`timed out after ${FETCH_TIMEOUT_MS}ms`, 'transient');
  return Buffer.concat(chunks, total);
}

function passedHeaders(headers: Headers): Record<string, string> {
  // Headers the server itself marked hop-by-hop in `Connection`.
  const named = new Set(
    (headers.get('connection') ?? '')
      .split(',')
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean),
  );
  const passed: Record<string, string> = {};
  headers.forEach((value, name) => {
    if (!DROPPED_HEADERS.has(name) && !named.has(name)) passed[name] = value;
  });
  return passed;
}
