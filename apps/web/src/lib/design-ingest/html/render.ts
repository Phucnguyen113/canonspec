// Renders the [data-design] sections of an uploaded HTML file in the renderer container (spec §3)
// and collects a PNG plus the DOM elements of each. The HTML is untrusted: this is where layers
// 2-5 of the security model (spec §4) run, and every tripwire is fail-closed -- one trip and the
// whole render is rejected with html_rejected, its reasons in `details`.
//
//   layer 2  Chromium only in the container (chromium.connect, never launch); the injected CSP;
//            serviceWorkers blocked, downloads refused; the page's network is only what the
//            route below fulfils (allowlisted https, fetched here by fetchAllowed).
//   layer 3  route (anything not data:/blob:/allowlist, any non-GET, any navigation),
//            routeWebSocket, CSP violations (CDP Log, browser side, so page JS cannot hide them;
//            plus the DOM event as a second source), popups, downloads, any main-frame
//            navigation, any child frame, and an init script that turns window.open, WebSocket,
//            EventSource, RTCPeerConnection and serviceWorker.register into trips (they can act
//            without a request reaching the route).
//   layer 4  one render at a time (runRenderExclusive); the whole pass races `timeoutMs`, and on
//            timeout the connection is dropped so the renderer kills the browser; section size.
//   layer 5  the collector runs in an isolated world and its output is validated with zod;
//            screenshots are clipped to the validated rect, so the page cannot grow them later.
import 'server-only';
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright-core';
import type { HtmlRawElement, HtmlRect } from '@screen-spec/shared';
import { IngestError } from '../errors';
import { collectElements, type CollectCaps } from './collect';
import { htmlDesignConfig } from './config';
import { buildCsp, injectCsp } from './csp';
import { FetchRefused, fetchAllowed } from './fetch-allowed';
import {
  HTML_DEVICE_SCALE,
  HTML_MAX_DEPTH,
  HTML_MAX_ELEMENTS,
  HTML_MAX_SECTION_CSS_HEIGHT,
  HTML_MAX_VIOLATIONS,
  HTML_WIDTH_DEFAULT,
  HTML_WIDTH_MAX,
} from './limits';
import { RAW_NAME_MAX, RAW_TEXT_MAX, collectedSectionSchema } from './raw-schema';
import { runRenderExclusive } from './render-queue';

export interface RenderSectionRequest {
  /** Position among the [data-design] elements; null = the whole page. */
  index: number | null;
  label: string;
  /** Viewport width in CSS px. */
  width: number;
}

export interface RenderedSection {
  index: number | null;
  label: string;
  /** Straight from Chromium, at HTML_DEVICE_SCALE; the caller re-encodes it with sharp. */
  png: Buffer;
  /** The section's box in page CSS px; `elements` rects are in the same space. */
  rect: HtmlRect;
  elements: HtmlRawElement[];
}

export interface RenderOptions {
  allowedHosts: string[];
  wsUrl: string;
  timeoutMs: number;
  /** An allowlisted resource that could not be fetched (timeout, size, network): the render
   * goes on without it. */
  onWarning: (message: string) => void;
}

const CONNECT_TIMEOUT_MS = 5000;
const VIEWPORT_HEIGHT = 900;
/** After load and fonts: time for scripts (Tailwind's CDN build, mock icons) to settle the DOM. */
const SETTLE_MS = 1000;
/** A close that takes longer than this is abandoned; the connection is already gone by then. */
const CLOSE_GRACE_MS = 1000;
const REASON_MAX = 300;
const TRIP_BINDING = '__screenSpecTripwire';
const LOCAL_RESOURCE_REFUSED = 'Not allowed to load local resource';
const COLLECT_CAPS: CollectCaps = {
  maxElements: HTML_MAX_ELEMENTS,
  maxDepth: HTML_MAX_DEPTH,
  textMax: RAW_TEXT_MAX,
  nameMax: RAW_NAME_MAX,
  tagMax: 64,
};

/** Renders `sections` of `html` (in request order). Throws IngestError: html_rejected (a tripwire
 * fired; details = reasons), renderer_unavailable, renderer_busy, render_timeout, section_empty,
 * section_too_tall. Settles within `timeoutMs` (plus at most CLOSE_GRACE_MS) of its turn. */
export async function renderHtmlSections(
  html: string,
  sections: readonly RenderSectionRequest[],
  opts: Partial<RenderOptions> = {},
): Promise<RenderedSection[]> {
  const config = htmlDesignConfig();
  const options: RenderOptions = {
    allowedHosts: opts.allowedHosts ?? config.allowedHosts,
    wsUrl: opts.wsUrl ?? config.rendererWsUrl,
    timeoutMs: opts.timeoutMs ?? config.timeoutMs,
    onWarning: opts.onWarning ?? (() => {}),
  };
  return runRenderExclusive(() => renderPass(html, sections, options));
}

async function renderPass(html: string, sections: readonly RenderSectionRequest[], options: RenderOptions): Promise<RenderedSection[]> {
  const pass = new RenderPass(options);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new IngestError('render_timeout', `The design took longer than ${options.timeoutMs / 1000}s to render. Simplify the page or render fewer sections at once.`)),
      options.timeoutMs,
    );
  });
  const job = pass.run(html, sections);
  job.catch(() => {}); // after a timeout or trip it fails later, on its own
  try {
    const rendered = await Promise.race([job, deadline, pass.tripped]);
    pass.assertClean();
    return rendered;
  } catch (error) {
    // A trip wins over whatever it caused downstream (closed page, timeout).
    if (pass.reasons.length > 0) throw pass.rejection();
    if (error instanceof IngestError) throw error;
    throw new IngestError('renderer_unavailable', `The design renderer failed: ${firstLine(error)}`);
  } finally {
    clearTimeout(timer);
    await pass.close();
  }
}

class RenderPass {
  readonly reasons: string[] = [];
  /** Rejects on the first trip, so a hung page cannot delay the rejection. */
  readonly tripped: Promise<never>;
  private onTrip!: () => void;
  private browser: Browser | undefined;
  private closed = false;

  constructor(private readonly options: RenderOptions) {
    this.tripped = new Promise<never>((_, reject) => {
      this.onTrip = () => reject(new Error('tripped'));
    });
    this.tripped.catch(() => {});
  }

  trip(reason: string): void {
    const text = reason.replace(/\s+/g, ' ').trim().slice(0, REASON_MAX);
    if (!this.reasons.includes(text) && this.reasons.length < HTML_MAX_VIOLATIONS) this.reasons.push(text);
    this.onTrip();
  }

  assertClean(): void {
    if (this.reasons.length > 0) throw this.rejection();
  }

  rejection(): IngestError {
    return new IngestError(
      'html_rejected',
      'The page tried something designs may not do while it was rendered (see details). Remove it and upload again.',
      [...this.reasons],
    );
  }

  async run(html: string, sections: readonly RenderSectionRequest[]): Promise<RenderedSection[]> {
    const browser = await this.connect();
    const context = await browser.newContext({
      deviceScaleFactor: HTML_DEVICE_SCALE,
      serviceWorkers: 'block',
      acceptDownloads: false,
      javaScriptEnabled: true,
      viewport: { width: sections[0]?.width ?? HTML_WIDTH_DEFAULT, height: VIEWPORT_HEIGHT },
      // Never a `proxy` here: a context proxy would replace the container's dead-proxy flag.
    });
    await this.installTripwires(context);
    const content = injectCsp(html, buildCsp(this.options.allowedHosts));

    const results: RenderedSection[] = new Array(sections.length);
    for (const [width, group] of groupByWidth(sections)) {
      const open = await this.openPage(context, width, content);
      for (const { request, at } of group) results[at] = await this.capture(open, request);
      await open.page.close();
    }
    this.assertClean();
    return results;
  }

  /** Drops the connection (for a connected browser, `close()` closes the WebSocket); the
   * renderer then closes that browser, even one stuck in page script. */
  async close(): Promise<void> {
    this.closed = true;
    const browser = this.browser;
    if (!browser) return; // connect still pending: connect() closes it when it lands
    let timer: ReturnType<typeof setTimeout> | undefined;
    const grace = new Promise<void>((resolve) => (timer = setTimeout(resolve, CLOSE_GRACE_MS)));
    await Promise.race([browser.close().catch(() => {}), grace]);
    clearTimeout(timer);
  }

  private async connect(): Promise<Browser> {
    let browser: Browser;
    try {
      browser = await chromium.connect(this.options.wsUrl, { timeout: CONNECT_TIMEOUT_MS });
    } catch (error) {
      throw new IngestError('renderer_unavailable', 'The design renderer is not available. Try again later.', [firstLine(error)]);
    }
    if (this.closed) {
      void browser.close().catch(() => {});
      throw new Error('render already finished');
    }
    this.browser = browser;
    return browser;
  }

  private async installTripwires(context: BrowserContext): Promise<void> {
    await context.route('**', async (route) => {
      const request = route.request();
      const url = request.url();
      // Route calls fail once the pass is over and the page gone; nothing to do about that.
      const ignore = () => {};
      if (url.startsWith('data:') || url.startsWith('blob:')) return route.continue().catch(ignore);
      if (request.method() !== 'GET') {
        this.trip(`${request.method()} request to ${url}`);
        return route.abort().catch(ignore);
      }
      if (request.isNavigationRequest()) {
        this.trip(`navigation to ${url}`);
        return route.abort().catch(ignore);
      }
      try {
        const fetched = await fetchAllowed(url, this.options.allowedHosts);
        await route.fulfill({ status: fetched.status, headers: fetched.headers, body: fetched.body }).catch(ignore);
      } catch (error) {
        if (error instanceof FetchRefused && error.kind === 'transient') this.options.onWarning(`Could not load ${url.slice(0, 200)}: ${error.reason}`);
        else this.trip(`request to ${url}: ${error instanceof FetchRefused ? error.reason : 'refused'}`);
        await route.abort().catch(ignore);
      }
    });
    await context.routeWebSocket('**', (ws) => {
      this.trip(`WebSocket to ${ws.url()}`);
      void ws.close().catch(() => {});
    });
    // Bindings are installed before init scripts run; the script keeps its own reference and
    // removes the global, so page code can neither replace nor reach it.
    await context.exposeBinding(TRIP_BINDING, (_source, what: unknown) => this.trip(`the page used ${String(what).slice(0, 200)}`));
    await context.addInitScript(tripwireInitScript, TRIP_BINDING);
  }

  private async openPage(context: BrowserContext, width: number, content: string): Promise<OpenPage> {
    const page = await context.newPage();
    await page.setViewportSize({ width, height: VIEWPORT_HEIGHT });
    page.on('popup', (popup) => this.trip(`opened a window (${popup.url()})`));
    page.on('download', (download) => this.trip(`started a download (${download.url()})`));
    page.on('frameattached', () => this.trip('created a frame'));
    // setContent itself is not a navigation; any later one (even a #fragment) is.
    page.on('framenavigated', (frame) =>
      this.trip(frame === page.mainFrame() ? `navigated the page to ${frame.url()}` : `navigated a frame to ${frame.url()}`),
    );
    page.on('crash', () => this.trip('the page crashed (out of memory?)'));

    const cdp = await context.newCDPSession(page);
    // CSP blocks never reach the route; the browser logs them with source "security". A file:
    // URL is refused before CSP is consulted, logged under "javascript".
    cdp.on('Log.entryAdded', ({ entry }) => {
      if (entry.source === 'security' || entry.text.startsWith(LOCAL_RESOURCE_REFUSED)) this.trip(entry.text);
    });
    await cdp.send('Log.enable');

    await page.setContent(content, { waitUntil: 'load', timeout: 0 }); // the pass deadline governs
    this.assertClean();
    const { frameTree } = await cdp.send('Page.getFrameTree');
    const { executionContextId: world } = await cdp.send('Page.createIsolatedWorld', {
      frameId: frameTree.frame.id,
      worldName: 'screen-spec-collector',
      grantUniveralAccess: false,
    });
    const open: OpenPage = { page, cdp, world };
    await evaluateIn(open, 'document.fonts.ready.then(() => true)');
    await sleep(SETTLE_MS);
    await evaluateIn(open, 'document.fonts.ready.then(() => true)');
    this.assertClean();
    return open;
  }

  private async capture(open: OpenPage, request: RenderSectionRequest): Promise<RenderedSection> {
    const raw = await evaluateIn(open, `(${collectElements.toString()})(${JSON.stringify(request.index)}, ${JSON.stringify(COLLECT_CAPS)})`);
    this.assertClean();
    const { rect, elements } = validateCollected(raw, request.label);
    if (rect.w < 1 || rect.h < 1) {
      throw new IngestError(
        'section_empty',
        `Section "${request.label}" renders to nothing (zero width or height). Make sure it is visible (not display:none) and has content.`,
        [request.label],
      );
    }
    if (rect.h > HTML_MAX_SECTION_CSS_HEIGHT) {
      throw new IngestError(
        'section_too_tall',
        `Section "${request.label}" is ${Math.ceil(rect.h)} CSS px tall; the limit is ${HTML_MAX_SECTION_CSS_HEIGHT}. Split it into several [data-design] sections.`,
        [request.label],
      );
    }
    if (rect.w > HTML_WIDTH_MAX) {
      // Same code as height: the limit protects the same thing (screenshot size).
      throw new IngestError(
        'section_too_tall',
        `Section "${request.label}" is ${Math.ceil(rect.w)} CSS px wide; the limit is ${HTML_WIDTH_MAX}. Keep it within the page width.`,
        [request.label],
      );
    }
    const png = await open.page.screenshot({
      type: 'png',
      fullPage: true,
      clip: { x: rect.x, y: rect.y, width: rect.w, height: rect.h },
      timeout: 0,
    });
    this.assertClean();
    return { index: request.index, label: request.label, png, rect, elements };
  }
}

interface OpenPage {
  page: Page;
  cdp: CDPSession;
  world: number;
}

function validateCollected(raw: unknown, label: string): { rect: HtmlRect; elements: HtmlRawElement[] } {
  const count = (raw as { elements?: unknown } | null)?.elements;
  if (Array.isArray(count) && count.length > HTML_MAX_ELEMENTS) {
    throw new IngestError('html_rejected', `Section "${label}" has more than ${HTML_MAX_ELEMENTS} elements once rendered.`, [
      `section "${label}" has more than ${HTML_MAX_ELEMENTS} elements`,
    ]);
  }
  const parsed = collectedSectionSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new IngestError('html_rejected', `Section "${label}" returned element data that is not valid.`, [
      `invalid element data in section "${label}" at ${issue?.path.join('.') ?? '?'}: ${issue?.message ?? 'unknown'}`,
    ]);
  }
  return parsed.data;
}

/** Runs `expression` in the isolated world, returning its (awaited) value as JSON. */
async function evaluateIn(open: OpenPage, expression: string): Promise<unknown> {
  const { result, exceptionDetails } = await open.cdp.send('Runtime.evaluate', {
    expression,
    contextId: open.world,
    returnByValue: true,
    awaitPromise: true,
  });
  if (exceptionDetails) throw new Error(`in-page evaluation failed: ${exceptionDetails.text}`);
  return result.value;
}

/** Requests grouped by width, in order of first appearance, each with its position in the input. */
function groupByWidth(sections: readonly RenderSectionRequest[]): Map<number, { request: RenderSectionRequest; at: number }[]> {
  const groups = new Map<number, { request: RenderSectionRequest; at: number }[]>();
  sections.forEach((request, at) => {
    const group = groups.get(request.width) ?? [];
    group.push({ request, at });
    groups.set(request.width, group);
  });
  return groups;
}

/** Runs in every frame before the page's own scripts (serialized: self-contained). */
function tripwireInitScript(binding: string): void {
  const w = window as unknown as Record<string, unknown>;
  const report = w[binding] as (what: string) => unknown;
  try {
    delete w[binding];
  } catch {}
  const send = (what: string) => {
    try {
      void report(what);
    } catch {}
  };
  const blocked = (what: string) =>
    function () {
      send(what);
      throw new Error(`${what} is not available to designs`);
    };
  const lock = (target: object | undefined, name: string, what: string) => {
    if (!target) return;
    try {
      Object.defineProperty(target, name, { value: blocked(what), writable: false, configurable: false });
    } catch {}
  };
  lock(window, 'open', 'window.open');
  for (const name of ['WebSocket', 'EventSource', 'RTCPeerConnection', 'webkitRTCPeerConnection']) lock(window, name, name);
  // On the about:blank page (opaque origin, not a secure context) the API does not even exist;
  // a stand-in makes an attempt to register one visible instead of a silent TypeError.
  const container = (w.ServiceWorkerContainer as { prototype?: object } | undefined)?.prototype;
  if (container) lock(container, 'register', 'navigator.serviceWorker.register');
  else if (!('serviceWorker' in navigator)) {
    const stub = Object.freeze({ register: blocked('navigator.serviceWorker.register') });
    try {
      Object.defineProperty(Navigator.prototype, 'serviceWorker', { get: () => stub, configurable: false });
    } catch {}
  }
  // Second source for CSP violations (the first is the browser's own log). setContent goes
  // through document.open(), which erases every listener on the document; a MutationObserver
  // survives it and sees the new content arrive, so it puts the listener back (adding the same
  // function again is a no-op). Violation events are queued as tasks, after the observer's
  // microtask, so none is missed.
  const onViolation = (event: SecurityPolicyViolationEvent) => send(`a CSP-blocked ${event.effectiveDirective} (${event.blockedURI})`);
  const listen = () => document.addEventListener('securitypolicyviolation', onViolation, true);
  listen();
  new MutationObserver(listen).observe(document, { childList: true, subtree: true });
}

function firstLine(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split('\n')[0].slice(0, REASON_MAX);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
