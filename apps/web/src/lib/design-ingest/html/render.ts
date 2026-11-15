// Renders the [data-design] sections of an uploaded HTML file in the renderer container (spec §3)
// and collects a PNG plus the DOM elements of each. The HTML is untrusted: this is where layers
// 2-5 of the security model (spec §4) run, and every tripwire is fail-closed -- one trip and the
// whole render is rejected with html_rejected, its reasons in `details`.
//
//   layer 2  Chromium only in the container (chromium.connect, never launch); the injected CSP;
//            serviceWorkers blocked, downloads refused; the page's network is only what the
//            route below fulfils (allowlisted https, fetched here by fetchAllowed).
//   layer 3  route (anything not data:/blob:/allowlist, any non-GET, any navigation), CSP
//            violations (CDP Log, browser side, so page JS cannot hide them; plus the DOM event as
//            a second source), popups, downloads, any main-frame navigation, any child frame, and
//            an in-page script that turns window.open, WebSocket, WebSocketStream, WebTransport,
//            EventSource, RTCPeerConnection and serviceWorker.register into trips (they can act without a request reaching the
//            route). It reports over a raw CDP binding under a random name with a per-page
//            secret, which page code can neither reach nor replace (tripwire-script.ts).
//
//            No Playwright exposeBinding/exposeFunction/routeWebSocket anywhere here: each puts a
//            page-callable `__playwright__binding__` in every frame, and the Playwright server in
//            the renderer JSON.parses whatever is passed to it outside any try -- one bad call
//            from the page would crash the renderer. WebSockets are blocked without it: the
//            tripwire's constructor lock, CSP connect-src 'none' and the browser's lack of DNS.
//   layer 4  one render at a time (runRenderExclusive); the whole pass races `timeoutMs`, and on
//            timeout the connection is dropped so the renderer kills the browser; section size;
//            the CDN fetches of one render share a budget (fetch-budget.ts: concurrency,
//            request count, total bytes -- passing the count or bytes is a trip).
//   layer 5  the collector runs in an isolated world, refuses a page whose scripts added, removed,
//            relabelled or nested [data-design] sections, and its output is validated with zod;
//            one element/character budget and one screenshot budget (device pixels, PNG bytes)
//            cover the whole render, so the page cannot make the app hold more than that;
//            screenshots are clipped to the validated rect, so the page cannot grow them later.
//
// The two scripts that run in the page (collect.ts, tripwire-script.ts) are strings, not
// serialized functions, so no build tool can break them; a page whose tripwire install did not
// return TRIPWIRE_INSTALLED is never collected or captured.
import 'server-only';
import { randomBytes } from 'node:crypto';
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright-core';
import type { HtmlRawElement, HtmlRect } from '@screen-spec/shared';
import { IngestError } from '../errors';
import { COLLECTOR_SOURCE, type CollectInput } from './collect';
import { htmlDesignConfig, readRendererStatus, RENDERER_DISABLED_MESSAGE, RENDERER_DOWNLOADING_MESSAGE, RENDERER_FAILED_MESSAGE } from './config';
import { buildCsp, injectCsp } from './csp';
import { FetchRefused, fetchAllowed } from './fetch-allowed';
import { FetchBudget } from './fetch-budget';
import {
  capLabel,
  HTML_DEVICE_SCALE,
  HTML_MAX_DEPTH,
  HTML_MAX_RENDER_CHARS,
  HTML_MAX_RENDER_ELEMENTS,
  HTML_MAX_SECTION_CSS_HEIGHT,
  HTML_MAX_VIOLATIONS,
  HTML_WIDTH_DEFAULT,
  HTML_WIDTH_MAX,
} from './limits';
import { RAW_NAME_MAX, RAW_TEXT_MAX, collectedSectionSchema } from './raw-schema';
import { runRenderExclusive } from './render-queue';
import { designSectionCount } from './scan';
import { ScreenshotBudget } from './screenshot-budget';
import { TRIPWIRE_INIT_SOURCE, TRIPWIRE_INSTALLED } from './tripwire-script';

function rendererUnavailableMessage(): string {
  switch (readRendererStatus()) {
    case 'downloading':
      return RENDERER_DOWNLOADING_MESSAGE;
    case 'failed':
      return RENDERER_FAILED_MESSAGE;
    case 'disabled':
      return RENDERER_DISABLED_MESSAGE;
    default:
      return 'The design renderer is not available. Try again later.';
  }
}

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
  /** What fetchAllowed fetches with; tests pass a stub CDN. */
  fetchImpl: typeof fetch;
}

const CONNECT_TIMEOUT_MS = 5000;
const VIEWPORT_HEIGHT = 900;
/** After load and fonts: time for scripts (Tailwind's CDN build, mock icons) to settle the DOM. */
const SETTLE_MS = 1000;
/** A close that takes longer than this is abandoned; the connection is already gone by then. */
const CLOSE_GRACE_MS = 1000;
const REASON_MAX = 300;
const LOCAL_RESOURCE_REFUSED = 'Not allowed to load local resource';
const TAG_MAX = 64;

/** Renders `sections` of `html` (in request order). Throws IngestError: html_rejected (a tripwire
 * fired; details = reasons), renderer_unavailable, renderer_busy, render_timeout, section_empty,
 * section_too_tall. Settles within `timeoutMs` (plus at most CLOSE_GRACE_MS) of its turn. */
export async function renderHtmlSections(
  html: string,
  sections: readonly RenderSectionRequest[],
  opts: Partial<RenderOptions> = {},
): Promise<RenderedSection[]> {
  // A team server without Docker has nothing to connect to: refuse before queueing or connecting.
  if (readRendererStatus() === 'disabled') throw new IngestError('renderer_unavailable', RENDERER_DISABLED_MESSAGE);
  const config = htmlDesignConfig();
  const options: RenderOptions = {
    allowedHosts: opts.allowedHosts ?? config.allowedHosts,
    wsUrl: opts.wsUrl ?? config.rendererWsUrl,
    timeoutMs: opts.timeoutMs ?? config.timeoutMs,
    onWarning: opts.onWarning ?? (() => {}),
    fetchImpl: opts.fetchImpl ?? fetch,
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
  /** Pages whose main world returned TRIPWIRE_INSTALLED from the tripwire install. */
  private readonly installed = new WeakSet<Page>();
  /** [data-design] elements in the file as parsed (set by run()). */
  private sectionCount = 0;
  /** What the remaining sections may still hand back (HTML_MAX_RENDER_*). */
  private elementBudget = HTML_MAX_RENDER_ELEMENTS;
  private charBudget = HTML_MAX_RENDER_CHARS;
  private readonly screenshots = new ScreenshotBudget();
  private readonly fetches = new FetchBudget();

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
    const sectionCount = designSectionCount(html);
    if (sectionCount === null) {
      throw new IngestError('html_rejected', 'The file is too large or too deeply nested to render.', [
        'the file is past the element or nesting limits',
      ]);
    }
    this.sectionCount = sectionCount;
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
      throw new IngestError('renderer_unavailable', rendererUnavailableMessage(), [firstLine(error)]);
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
      if (!this.fetches.chargeRequest()) {
        this.trip(FetchBudget.reason('requests'));
        return route.abort().catch(ignore);
      }
      try {
        const fetched = await this.fetches.limit(() => {
          // A trip while this request waited for a slot: the render is over, fetch nothing more.
          if (this.reasons.length > 0) throw new Error('render already rejected');
          return fetchAllowed(url, this.options.allowedHosts, this.options.fetchImpl);
        });
        if (!this.fetches.chargeBytes(fetched.body.length)) {
          this.trip(FetchBudget.reason('bytes'));
          return route.abort().catch(ignore);
        }
        await route.fulfill({ status: fetched.status, headers: fetched.headers, body: fetched.body }).catch(ignore);
      } catch (error) {
        if (this.reasons.length > 0 && !(error instanceof FetchRefused)) return route.abort().catch(ignore);
        if (error instanceof FetchRefused && error.kind === 'transient') this.options.onWarning(`Could not load ${url.slice(0, 200)}: ${error.reason}`);
        else this.trip(`request to ${url}: ${error instanceof FetchRefused ? error.reason : 'refused'}`);
        await route.abort().catch(ignore);
      }
    });
  }

  /** The in-page tripwire (tripwire-script.ts) for one page, before it has any content: a raw CDP
   * binding under a random name, the script for every later document (frames; a navigation trips
   * anyway), and the script run now in the main world of the empty page, whose return value is
   * the only way the page counts as installed. */
  private async installPageTripwire(page: Page, cdp: CDPSession): Promise<void> {
    const binding = `__ss${randomBytes(12).toString('hex')}`;
    const secret = randomBytes(16).toString('hex');
    cdp.on('Runtime.bindingCalled', ({ name, payload }) => {
      if (name !== binding) return;
      const report = parseReport(payload);
      if (report?.secret === secret) this.trip(`the page used ${report.what.slice(0, 200)}`);
      else this.trip('the page called the tripwire channel itself');
    });
    await cdp.send('Runtime.addBinding', { name: binding });
    const source = `(${TRIPWIRE_INIT_SOURCE})(${JSON.stringify(binding)}, ${JSON.stringify(secret)})`;
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source });
    const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', { expression: source, returnByValue: true });
    if (!exceptionDetails && result.value === TRIPWIRE_INSTALLED) {
      this.installed.add(page);
      return;
    }
    // The global may still be there for the page to call; take it away before failing.
    await cdp.send('Runtime.removeBinding', { name: binding }).catch(() => {});
    this.assertInstalled(page);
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
    await this.installPageTripwire(page, cdp);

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
    this.assertInstalled(page);
    return open;
  }

  /** Fail-closed: a page whose tripwire install did not complete may be running half-locked. */
  private assertInstalled(page: Page): void {
    if (!this.installed.has(page)) {
      throw new IngestError('renderer_unavailable', 'The design renderer could not start its safety checks, so nothing was rendered. Try again later.', [
        'the tripwire script did not install',
      ]);
    }
  }

  private async capture(open: OpenPage, request: RenderSectionRequest): Promise<RenderedSection> {
    this.assertInstalled(open.page);
    const input: CollectInput = {
      index: request.index,
      label: request.label,
      sectionCount: this.sectionCount,
      maxElements: this.elementBudget,
      maxChars: this.charBudget,
      maxDepth: HTML_MAX_DEPTH,
      textMax: RAW_TEXT_MAX,
      nameMax: RAW_NAME_MAX,
      tagMax: TAG_MAX,
    };
    const raw = await evaluateIn(open, `(${COLLECTOR_SOURCE})(${JSON.stringify(input)})`);
    this.assertClean();
    const { rect, elements } = this.validateCollected(raw, capLabel(request.label));
    if (rect.w < 1 || rect.h < 1) {
      throw new IngestError(
        'section_empty',
        `Section "${capLabel(request.label)}" renders to nothing (zero width or height). Make sure it is visible (not display:none) and has content.`,
        [capLabel(request.label)],
      );
    }
    if (rect.h > HTML_MAX_SECTION_CSS_HEIGHT) {
      throw new IngestError(
        'section_too_tall',
        `Section "${capLabel(request.label)}" is ${Math.ceil(rect.h)} CSS px tall; the limit is ${HTML_MAX_SECTION_CSS_HEIGHT}. Split it into several [data-design] sections.`,
        [capLabel(request.label)],
      );
    }
    if (rect.w > HTML_WIDTH_MAX) {
      // Same code as height: the limit protects the same thing (screenshot size).
      throw new IngestError(
        'section_too_tall',
        `Section "${capLabel(request.label)}" is ${Math.ceil(rect.w)} CSS px wide; the limit is ${HTML_WIDTH_MAX}. Keep it within the page width.`,
        [capLabel(request.label)],
      );
    }
    this.screenshots.chargePixels(rect);
    const png = await open.page.screenshot({
      type: 'png',
      fullPage: true,
      clip: { x: rect.x, y: rect.y, width: rect.w, height: rect.h },
      timeout: 0,
    });
    this.screenshots.chargeBytes(png.length);
    this.assertClean();
    return { index: request.index, label: request.label, png, rect, elements };
  }

  /** Validates the collector's output and charges it to the render's budget. */
  private validateCollected(raw: unknown, label: string): { rect: HtmlRect; elements: HtmlRawElement[] } {
    const parsed = collectedSectionSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new IngestError('html_rejected', `Section "${label}" returned element data that is not valid.`, [
        `invalid element data in section "${label}" at ${issue?.path.join('.') ?? '?'}: ${issue?.message ?? 'unknown'}`,
      ]);
    }
    const { rect, elements, problem } = parsed.data;
    if (problem !== null) {
      throw new IngestError('html_rejected', 'The page scripts changed its [data-design] sections (see details). Sections must be in the file as written.', [problem]);
    }
    const chars = collectedChars(elements);
    if (elements.length > this.elementBudget || chars > this.charBudget) {
      throw new IngestError('html_rejected', 'The rendered page is too large: simplify it or render fewer sections at once.', [
        `the rendered sections hold more than ${HTML_MAX_RENDER_ELEMENTS} elements or ${HTML_MAX_RENDER_CHARS} characters of text in all`,
      ]);
    }
    this.elementBudget -= elements.length;
    this.charBudget -= chars;
    return { rect, elements };
  }
}

interface OpenPage {
  page: Page;
  cdp: CDPSession;
  world: number;
}

function parseReport(payload: string): { secret: string; what: string } | null {
  try {
    const value: unknown = JSON.parse(payload);
    const { secret, what } = (value ?? {}) as Record<string, unknown>;
    return typeof secret === 'string' && typeof what === 'string' ? { secret, what } : null;
  } catch {
    return null;
  }
}

function collectedChars(elements: readonly HtmlRawElement[]): number {
  let chars = 0;
  for (const el of elements) {
    for (const value of [el.path, el.tag, el.role, el.inputType, el.directText, el.fullText, el.placeholder, el.value, el.specId, el.ariaLabel, el.specName, el.specType]) {
      chars += value?.length ?? 0;
    }
  }
  return chars;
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

function firstLine(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split('\n')[0].slice(0, REASON_MAX);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
