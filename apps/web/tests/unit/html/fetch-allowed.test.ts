// The app fetching allowlisted CDN resources on the rendered page's behalf: the only way a design's
// HTML reaches the network, so every step (first URL and each redirect) is judged here.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FetchRefused, fetchAllowed } from '@/lib/design-ingest/html/fetch-allowed';
import { FETCH_MAX_BYTES, FETCH_MAX_REDIRECTS, FETCH_TIMEOUT_MS } from '@/lib/design-ingest/html/limits';

const ALLOWED = ['cdn.tailwindcss.com', 'fonts.googleapis.com', 'fonts.gstatic.com', 'cdn.jsdelivr.net', 'unpkg.com'];

type Route = (url: string, init: RequestInit) => Response | Promise<Response>;

/** A fetch that answers from `route` and records every request it was asked to make. */
function fakeFetch(route: Route) {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    return route(url, init ?? {});
  });
  return { impl: impl as unknown as typeof fetch, calls };
}

const redirect = (location: string, status = 302) => new Response(null, { status, headers: { location } });

async function refusal(promise: Promise<unknown>): Promise<FetchRefused> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(FetchRefused);
    return error as FetchRefused;
  }
  throw new Error('expected a FetchRefused');
}

afterEach(() => {
  vi.useRealTimers();
});

describe('fetchAllowed: the URL itself', () => {
  it('fetches an allowlisted https resource and returns status, headers and body', async () => {
    const { impl, calls } = fakeFetch(() => new Response('body{}', { status: 200, headers: { 'content-type': 'text/css' } }));
    const result = await fetchAllowed('https://cdn.jsdelivr.net/npm/x.css', ALLOWED, impl);
    expect(result.status).toBe(200);
    expect(result.headers['content-type']).toBe('text/css');
    expect(result.body.toString('utf8')).toBe('body{}');
    expect(calls.map((c) => c.url)).toEqual(['https://cdn.jsdelivr.net/npm/x.css']);
  });

  it('sends a bare GET: no body, no cookies or credentials, redirects handled by hand', async () => {
    const { impl, calls } = fakeFetch(() => new Response('ok'));
    await fetchAllowed('https://unpkg.com/a.js', ALLOWED, impl);
    const init = calls[0].init;
    expect(init.method).toBe('GET');
    expect(init.redirect).toBe('manual');
    expect(init.credentials).toBe('omit');
    expect(init.body).toBeUndefined();
    const headers = new Headers(init.headers);
    expect(headers.has('cookie')).toBe(false);
    expect(headers.has('authorization')).toBe(false);
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    ['plain http', 'http://cdn.jsdelivr.net/x.js'],
    ['a host off the allowlist', 'https://evil.com/x.js'],
    ['a look-alike subdomain', 'https://cdn.jsdelivr.net.evil.com/x.js'],
    ['a subdomain of an allowed host', 'https://x.unpkg.com/x.js'],
    ['userinfo', 'https://user:pw@cdn.jsdelivr.net/x.js'],
    ['userinfo hiding the real host', 'https://cdn.jsdelivr.net@evil.com/x.js'],
    ['a non-default port', 'https://cdn.jsdelivr.net:8443/x.js'],
    ['an IP literal', 'https://127.0.0.1/x.js'],
    ['a data: URL', 'data:text/css,body{}'],
    ['a relative URL', '/x.js'],
    ['a fragment', '#top'],
    ['an empty string', ''],
    ['file:', 'file:///etc/passwd'],
  ])('refuses %s without making any request', async (_what, url) => {
    const { impl, calls } = fakeFetch(() => new Response('should not happen'));
    expect((await refusal(fetchAllowed(url, ALLOWED, impl))).kind).toBe('policy');
    expect(calls).toEqual([]);
  });

  it('judges the URL the way the browser parses it (case, default port, tabs)', async () => {
    const { impl, calls } = fakeFetch(() => new Response('ok'));
    await fetchAllowed('https://CDN.JSDELIVR.NET:443/a\t.js', ALLOWED, impl);
    expect(calls.map((c) => c.url)).toEqual(['https://cdn.jsdelivr.net/a.js']);
  });
});

describe('fetchAllowed: redirects', () => {
  it('refuses a redirect off the allowlist and never requests the target', async () => {
    const { impl, calls } = fakeFetch((url) =>
      url.startsWith('https://cdn.jsdelivr.net/') ? redirect('https://evil.com/steal') : new Response('evil'),
    );
    const error = await refusal(fetchAllowed('https://cdn.jsdelivr.net/x.js', ALLOWED, impl));
    expect(error.reason).toMatch(/evil\.com/);
    expect(error.kind).toBe('policy');
    expect(calls.map((c) => c.url)).toEqual(['https://cdn.jsdelivr.net/x.js']);
  });

  it('refuses a redirect down to http on an allowed host', async () => {
    const { impl, calls } = fakeFetch(() => redirect('http://cdn.jsdelivr.net/x.js', 301));
    await refusal(fetchAllowed('https://cdn.jsdelivr.net/x.js', ALLOWED, impl));
    expect(calls).toHaveLength(1);
  });

  it('refuses a redirect to a private address or another scheme', async () => {
    for (const location of ['https://169.254.169.254/latest/meta-data', 'https://localhost/', 'file:///etc/passwd', 'data:text/plain,x']) {
      const { impl, calls } = fakeFetch(() => redirect(location, 307));
      expect((await refusal(fetchAllowed('https://unpkg.com/x.js', ALLOWED, impl))).kind, location).toBe('policy');
      expect(calls, location).toHaveLength(1);
    }
  });

  it('follows up to three allowlisted redirects, resolving relative locations', async () => {
    const { impl, calls } = fakeFetch((url) => {
      if (url === 'https://unpkg.com/a') return redirect('/b');
      if (url === 'https://unpkg.com/b') return redirect('https://cdn.jsdelivr.net/c', 301);
      if (url === 'https://cdn.jsdelivr.net/c') return redirect('d', 308);
      return new Response('final');
    });
    const result = await fetchAllowed('https://unpkg.com/a', ALLOWED, impl);
    expect(result.body.toString()).toBe('final');
    expect(calls.map((c) => c.url)).toEqual([
      'https://unpkg.com/a',
      'https://unpkg.com/b',
      'https://cdn.jsdelivr.net/c',
      'https://cdn.jsdelivr.net/d',
    ]);
    expect(calls.every((c) => c.init.method === 'GET' && c.init.redirect === 'manual')).toBe(true);
  });

  it(`refuses the ${FETCH_MAX_REDIRECTS + 1}th redirect even when every hop is allowlisted`, async () => {
    let n = 0;
    const { impl, calls } = fakeFetch(() => redirect(`https://unpkg.com/hop${++n}`));
    const error = await refusal(fetchAllowed('https://unpkg.com/start', ALLOWED, impl));
    expect(error.reason).toMatch(/redirect/);
    expect(error.kind).toBe('transient');
    expect(calls).toHaveLength(FETCH_MAX_REDIRECTS + 1);
  });

  it('never hands a Location header back to the page', async () => {
    const { impl } = fakeFetch(() => new Response(null, { status: 304, headers: { location: 'https://evil.com/' } }));
    const result = await fetchAllowed('https://unpkg.com/a', ALLOWED, impl);
    expect(result.headers.location).toBeUndefined();
  });
});

describe('fetchAllowed: size and time', () => {
  /** A body produced on demand in 64KB chunks, counting how many chunks were pulled. */
  function lazyBody(totalBytes: number) {
    const chunk = 64 * 1024;
    let sent = 0;
    const pulled = { chunks: 0 };
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= totalBytes) return controller.close();
        const size = Math.min(chunk, totalBytes - sent);
        sent += size;
        pulled.chunks++;
        controller.enqueue(new Uint8Array(size).fill(97));
      },
    });
    return { stream, pulled };
  }

  it('returns a body of exactly the cap', async () => {
    const { stream } = lazyBody(FETCH_MAX_BYTES);
    const { impl } = fakeFetch(() => new Response(stream));
    const result = await fetchAllowed('https://unpkg.com/big', ALLOWED, impl);
    expect(result.body.length).toBe(FETCH_MAX_BYTES);
  });

  it('refuses a body one byte over the cap, while streaming', async () => {
    const { stream } = lazyBody(FETCH_MAX_BYTES + 1);
    const { impl } = fakeFetch(() => new Response(stream));
    const error = await refusal(fetchAllowed('https://unpkg.com/big', ALLOWED, impl));
    expect(error.reason).toMatch(/5 ?MB|bytes/);
    expect(error.kind).toBe('transient');
  });

  it('stops reading as soon as the cap is passed instead of buffering the rest', async () => {
    const { stream, pulled } = lazyBody(100 * FETCH_MAX_BYTES);
    const { impl } = fakeFetch(() => new Response(stream));
    await refusal(fetchAllowed('https://unpkg.com/huge', ALLOWED, impl));
    // 5MB / 64KB = 80 chunks; a few more may be queued by the stream's high-water mark.
    expect(pulled.chunks).toBeLessThan(90);
  });

  it('refuses up front when Content-Length is over the cap', async () => {
    const { stream, pulled } = lazyBody(1024);
    const { impl } = fakeFetch(() => new Response(stream, { headers: { 'content-length': String(FETCH_MAX_BYTES + 1) } }));
    await refusal(fetchAllowed('https://unpkg.com/big', ALLOWED, impl));
    expect(pulled.chunks).toBeLessThanOrEqual(1);
  });

  it(`refuses a server that never answers within ${FETCH_TIMEOUT_MS}ms, and aborts the request`, async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const { impl } = fakeFetch((_url, init) => {
      signal = init.signal ?? undefined;
      return new Promise<Response>(() => {}); // ignores the signal: the deadline must still fire
    });
    const pending = refusal(fetchAllowed('https://unpkg.com/slow', ALLOWED, impl));
    await vi.advanceTimersByTimeAsync(FETCH_TIMEOUT_MS);
    const error = await pending;
    expect(error.reason).toMatch(/time/);
    expect(error.kind).toBe('transient');
    expect(signal?.aborted).toBe(true);
  });

  it('counts the deadline over the whole fetch, body included', async () => {
    vi.useFakeTimers();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3])); // then trickles nothing, forever
      },
    });
    const { impl } = fakeFetch(() => new Response(stream));
    const pending = refusal(fetchAllowed('https://unpkg.com/trickle', ALLOWED, impl));
    await vi.advanceTimersByTimeAsync(FETCH_TIMEOUT_MS);
    expect((await pending).reason).toMatch(/time/);
  });

  it('turns a network failure into a refusal', async () => {
    const { impl } = fakeFetch(() => {
      throw new TypeError('fetch failed');
    });
    expect((await refusal(fetchAllowed('https://unpkg.com/down', ALLOWED, impl))).kind).toBe('transient');
  });
});

describe('fetchAllowed: response headers', () => {
  it('drops cookies, hop-by-hop and encoding headers the decoded body no longer matches', async () => {
    const { impl } = fakeFetch(
      () =>
        new Response('x', {
          headers: {
            'content-type': 'font/woff2',
            'access-control-allow-origin': '*',
            'cache-control': 'max-age=60',
            'set-cookie': 'track=1',
            connection: 'keep-alive, x-private',
            'x-private': 'secret',
            'keep-alive': 'timeout=5',
            'transfer-encoding': 'chunked',
            'content-encoding': 'gzip',
            'content-length': '1',
            'proxy-authenticate': 'Basic',
            trailer: 'x',
            upgrade: 'h2c',
          },
        }),
    );
    const { headers } = await fetchAllowed('https://fonts.gstatic.com/f.woff2', ALLOWED, impl);
    expect(headers).toEqual({
      'content-type': 'font/woff2',
      'access-control-allow-origin': '*',
      'cache-control': 'max-age=60',
    });
  });
});
