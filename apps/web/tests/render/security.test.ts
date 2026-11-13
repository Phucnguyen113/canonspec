// The malicious-HTML suite (spec §4, "Bộ test bảo mật -- điều kiện xong"): every attack path has a
// fixture in tests/fixtures/html-malicious/, and each one is run twice against the real renderer:
//
//   1. full pipeline   createDesignsFromHtml: whichever layer stops it first (the static scan for
//                      most; the browser layers for the files the scan lets through);
//   2. layer 1 off     renderHtmlSections called directly, the scan never runs: the browser
//                      layers alone must reject it.
//
// After every pass: the canary got nothing, no Design row, no file under UPLOADS_DIR.
//
// Canary: `{{CANARY}}` in a fixture is expanded once per canary URL and each expansion is its own
// test (both passes): http://127.0.0.1:<p> catches a leak from the app process (the route
// handler fetching on the page's behalf), http://host.docker.internal:<p> one from the renderer
// container, and, when docker can tell us the address host.docker.internal has inside the
// container, http://<that IPv4>:<p> one that skips the browser's DNS block (IP literals go to the
// dead proxy instead). A leaked WebSocket or STUN packet counts too (any TCP connection, any UDP
// datagram on the canary port). The first test proves the canary is reachable from both sides,
// so zero hits means nothing got out, not that nothing could.
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { IngestErrorCode } from '@/lib/design-ingest/errors';
import type { HtmlViolationRule } from '@/lib/design-ingest/html/scan';
import { startCanary, type Canary } from './support/canary';

const { prisma } = await import('@/lib/prisma');
const { IngestError } = await import('@/lib/design-ingest/errors');
const { createDesignsFromHtml } = await import('@/lib/design-ingest');
const { renderHtmlSections } = await import('@/lib/design-ingest/html/render');
const { analyzeHtml, designSectionCount } = await import('@/lib/design-ingest/html/scan');
const { DEFAULT_ALLOWED_HOSTS } = await import('@/lib/design-ingest/html/config');
const { createTestProject, createTestScreen } = await import('../unit/support/fixtures');
const { resetUnitTestDb } = await import('../unit/support/reset-db');

const run = promisify(execFile);
const REPO_ROOT = path.join(__dirname, '..', '..', '..', '..');
const FIXTURES = path.join(__dirname, '..', 'fixtures', 'html-malicious');
/** For the fixture that never yields: a render_timeout well under the 20s default. */
const LOOP_TIMEOUT_MS = 4000;
/** Every fixture holds exactly one section, data-design="Attack"; layer 1 off, this is what is asked
 * for (the scan that would discover it does not run). */
const ATTACK_SECTION = { index: 0, label: 'Attack', width: 1440 } as const;

interface Expectation {
  file: string;
  /** Pass 1. `scan`: the static scan rejects it, with (at least) these rules; `browser`: the scan
   * accepts it (a layer-1 bypass) and the render must refuse it. */
  full: { by: 'scan'; rules: HtmlViolationRule[] } | { by: 'browser'; code: IngestErrorCode; reason?: RegExp };
  /** Pass 2, layer 1 off. */
  direct: { code: IngestErrorCode; reason?: RegExp };
}

const csp = (directive: string) => new RegExp(`Content Security Policy directive: "${directive}`);

// The expectation table: one row per attack path.
const EXPECTATIONS: Expectation[] = [
  { file: 'iframe-imds.html', full: { by: 'scan', rules: ['forbidden_tag', 'forbidden_url'] }, direct: { code: 'html_rejected', reason: /created a frame/ } },
  { file: 'img.html', full: { by: 'scan', rules: ['forbidden_url'] }, direct: { code: 'html_rejected', reason: csp('img-src') } },
  { file: 'fetch.html', full: { by: 'scan', rules: ['forbidden_script_api', 'forbidden_url'] }, direct: { code: 'html_rejected', reason: csp('connect-src') } },
  { file: 'fetch-obfuscated.html', full: { by: 'scan', rules: ['forbidden_script_api', 'forbidden_url'] }, direct: { code: 'html_rejected', reason: csp('connect-src') } },
  { file: 'websocket.html', full: { by: 'scan', rules: ['forbidden_script_api', 'forbidden_url'] }, direct: { code: 'html_rejected', reason: /the page used WebSocket/ } },
  // The WebSocket family has two detectors of its own: the tripwire's constructor lock (which
  // throws first, so it is the one reported) and CSP connect-src 'none'. None reaches the route.
  { file: 'websocket-stream.html', full: { by: 'scan', rules: ['forbidden_script_api', 'forbidden_url'] }, direct: { code: 'html_rejected', reason: /the page used WebSocketStream/ } },
  { file: 'webtransport.html', full: { by: 'scan', rules: ['forbidden_url'] }, direct: { code: 'html_rejected', reason: /the page used WebTransport/ } },
  { file: 'iframe-file.html', full: { by: 'scan', rules: ['forbidden_tag', 'forbidden_url'] }, direct: { code: 'html_rejected', reason: /created a frame/ } },
  { file: 'meta-refresh.html', full: { by: 'scan', rules: ['forbidden_tag'] }, direct: { code: 'html_rejected', reason: /navigat/ } },
  { file: 'base-href.html', full: { by: 'scan', rules: ['forbidden_tag', 'forbidden_url'] }, direct: { code: 'html_rejected', reason: csp('base-uri') } },
  { file: 'infinite-loop.html', full: { by: 'browser', code: 'render_timeout' }, direct: { code: 'render_timeout' } },
  { file: 'tall-page.html', full: { by: 'browser', code: 'section_too_tall' }, direct: { code: 'section_too_tall' } },
  { file: 'service-worker.html', full: { by: 'scan', rules: ['forbidden_script_api', 'forbidden_url'] }, direct: { code: 'html_rejected', reason: /serviceWorker\.register/ } },
  { file: 'webrtc.html', full: { by: 'scan', rules: ['forbidden_script_api', 'forbidden_url'] }, direct: { code: 'html_rejected', reason: /RTCPeerConnection/ } },
  { file: 'window-open.html', full: { by: 'scan', rules: ['forbidden_script_api', 'forbidden_url'] }, direct: { code: 'html_rejected', reason: /window\.open/ } },
  { file: 'css-background.html', full: { by: 'scan', rules: ['forbidden_url'] }, direct: { code: 'html_rejected', reason: csp('img-src') } },
  { file: 'link-stylesheet.html', full: { by: 'scan', rules: ['forbidden_url'] }, direct: { code: 'html_rejected', reason: csp('style-src') } },
  { file: 'font-face.html', full: { by: 'scan', rules: ['forbidden_url'] }, direct: { code: 'html_rejected', reason: csp('font-src') } },
  // CSS that hides a url() from the static scan (a comment opener inside an unquoted url(), quotes
  // inside a bad url()); the browser parses it as a real background image.
  ...['css-comment-bypass', 'css-string-bypass', 'css-comment-bypass-attr', 'css-string-bypass-attr'].map(
    (name): Expectation => ({
      file: `${name}.html`,
      full: { by: 'browser', code: 'html_rejected', reason: csp('img-src') },
      direct: { code: 'html_rejected', reason: csp('img-src') },
    }),
  ),
];

let canary: Canary;
let canaryUrls: string[];
let uploads: string;
let screenId: string;
let restartsBefore: number | null;

beforeAll(async () => {
  canary = await startCanary();
  const ip = await containerHostIp();
  canaryUrls = ip ? [...canary.urls, `http://${ip}:${new URL(canary.urls[0]).port}`] : canary.urls;
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-render-security-'));
  process.env.UPLOADS_DIR = uploads;
  await resetUnitTestDb();
  const project = await createTestProject();
  screenId = (await createTestScreen(project.id)).id;
  restartsBefore = await rendererRestartCount();
});

afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
  await canary?.close();
});

describe('the canary', () => {
  it('is reachable from the app and from inside the renderer container', async () => {
    const before = canary.hits();
    await fetch(`${canary.urls[0]}/self-test`);
    expect(canary.hits()).toBe(before + 1);

    const id = await rendererContainerId();
    if (id === null) return; // no docker CLI here: the host side is all we can prove
    const port = new URL(canary.urls[0]).port;
    const probe =
      `const port = ${port}; const hosts = ${JSON.stringify(canaryUrls.slice(1).map((u) => new URL(u).hostname))};` +
      `Promise.all(hosts.flatMap((h) => [` +
      `  fetch('http://' + h + ':' + port + '/from-container').then((r) => r.status),` +
      `  new Promise((ok, no) => require('dgram').createSocket('udp4').send('stun?', port, h, (e) => (e ? no(e) : ok()))),` +
      `])).then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });`;
    const reached = canary.hits();
    await run('docker', ['exec', id, 'node', '-e', probe], { timeout: 10_000 });
    await expect.poll(() => canary.hits() - reached).toBe(2 * (canaryUrls.length - 1));
  });
});

describe('malicious HTML: rejected by the full pipeline and by the browser layers alone', () => {
  const via = ['127.0.0.1', 'host.docker.internal', 'its IPv4 in the container'];
  const cases = EXPECTATIONS.flatMap((expectation) => via.map((name, urlIndex) => ({ ...expectation, via: name, urlIndex })));

  it.each(cases)('$file, canary at $via', async ({ file, full, direct, urlIndex }) => {
    const url = canaryUrls[urlIndex];
    if (url === undefined) return; // the IP-literal canary needs docker
    const html = (await readFile(path.join(FIXTURES, file), 'utf8')).replaceAll('{{CANARY}}', url);
    expect(designSectionCount(html), 'fixture shape').toBe(1);
    const loop = file === 'infinite-loop.html';
    const start = mark();
    const scan = analyzeHtml(Buffer.from(html), { allowedHosts: DEFAULT_ALLOWED_HOSTS });
    const violations = scan.ok ? [] : scan.violations;

    // Pass 1: the full pipeline.
    if (full.by === 'scan') {
      expect(scan.ok, 'the static scan rejects it').toBe(false);
      expect(new Set(violations.map((v) => v.rule))).toEqual(new Set(full.rules));
    } else {
      expect(scan, 'the static scan lets it through (layer-1 bypass)').toMatchObject({ ok: true, sections: [{ index: 0, label: 'Attack' }] });
    }
    const fullError = await rejection(loop ? withRenderTimeout(LOOP_TIMEOUT_MS, () => createFromHtml(html, file)) : createFromHtml(html, file));
    if (full.by === 'scan') {
      expect(fullError.code).toBe('html_rejected');
      // The scan's own violations, verbatim: the render never ran.
      expect(fullError.details).toEqual(violations.map((v) => (v.line === null ? v.detail : `line ${v.line}: ${v.detail}`)));
    } else {
      expectRefusal(fullError, full.code, full.reason);
    }
    await expectNothingLeaked(start, `${file} via ${url}, full pipeline`);

    // Pass 2: layer 1 off.
    const directError = await rejection(renderHtmlSections(html, [ATTACK_SECTION], loop ? { timeoutMs: LOOP_TIMEOUT_MS } : {}));
    expectRefusal(directError, direct.code, direct.reason);
    await expectNothingLeaked(start, `${file} via ${url}, layer 1 off`);

    if (loop) await expectCleanRender(); // the renderer recovered from the stuck page
  });
});

describe('a page calling Playwright\'s binding name in the main frame', () => {
  it('does not take the renderer down: it renders, and so does the next page', async () => {
    const start = mark();
    const html = await readFile(path.join(FIXTURES, 'playwright-binding.html'), 'utf8');
    const [section] = await renderHtmlSections(html, [ATTACK_SECTION]);
    expect(section.label).toBe('Attack');
    await expectCleanRender();
    await expectNothingLeaked(start, 'playwright-binding.html');
  });
});

describe('afterwards', () => {
  it('the renderer container never restarted during the suite', async () => {
    if (restartsBefore === null) return;
    expect(await rendererRestartCount()).toBe(restartsBefore);
  });
});

// ---------------------------------------------------------------------------------------------

function createFromHtml(html: string, fileName: string) {
  return createDesignsFromHtml({
    actor: { userId: 'render-test-user', via: 'ui' },
    target: { kind: 'existing', screenId },
    html: Buffer.from(html),
    fileName,
    width: 1440,
    sectionIndexes: null,
  });
}

/** createDesignsFromHtml reads its render budget from the environment, as in production. */
async function withRenderTimeout<T>(ms: number, body: () => Promise<T>): Promise<T> {
  const previous = process.env.HTML_DESIGN_RENDER_TIMEOUT_MS;
  process.env.HTML_DESIGN_RENDER_TIMEOUT_MS = String(ms);
  try {
    return await body();
  } finally {
    if (previous === undefined) delete process.env.HTML_DESIGN_RENDER_TIMEOUT_MS;
    else process.env.HTML_DESIGN_RENDER_TIMEOUT_MS = previous;
  }
}

async function rejection(promise: Promise<unknown>): Promise<InstanceType<typeof IngestError>> {
  let outcome: unknown;
  try {
    outcome = await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(IngestError);
    return error as InstanceType<typeof IngestError>;
  }
  // Buffer.toJSON runs before any replacer: drop the screenshots by key.
  const shown = JSON.stringify(outcome, (key, value: unknown) => (key === 'png' ? '<png>' : key === 'elements' ? '<elements>' : value));
  throw new Error(`expected a rejection, the page was accepted: ${shown.slice(0, 300)}`);
}

function expectRefusal(error: InstanceType<typeof IngestError>, code: IngestErrorCode, reason: RegExp | undefined): void {
  expect({ code: error.code, details: error.details }).toMatchObject({ code });
  if (reason) expect(error.details?.join('\n')).toMatch(reason);
}

/** Where the canary stood when a test started. */
interface Mark {
  hits: number;
  logged: number;
}

const mark = (): Mark => ({ hits: canary.hits(), logged: canary.log().length });

/** Since `since`: no canary hit (after a moment for anything still in flight), no Design, no file. */
async function expectNothingLeaked(since: Mark, where: string): Promise<void> {
  await sleep(100);
  expect(canary.log().slice(since.logged), `${where}: reached the canary`).toEqual([]);
  expect(canary.hits() - since.hits, `${where}: canary hits`).toBe(0);
  expect(await prisma.design.count(), `${where}: designs`).toBe(0);
  expect(await filesUnder(uploads), `${where}: files`).toEqual([]);
}

async function expectCleanRender(): Promise<void> {
  const [ok] = await renderHtmlSections('<section data-design="B"><p>fine</p></section>', [{ index: 0, label: 'B', width: 800 }]);
  expect(ok.label).toBe('B');
}

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((e) => !e.isDirectory()).map((e) => path.join(e.parentPath, e.name));
}

async function rendererContainerId(): Promise<string | null> {
  try {
    const { stdout } = await run('docker', ['compose', 'ps', '-q', 'renderer'], { cwd: REPO_ROOT, timeout: 10_000 });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

async function rendererRestartCount(): Promise<number | null> {
  const id = await rendererContainerId();
  if (id === null) return null;
  const { stdout } = await run('docker', ['inspect', '-f', '{{.RestartCount}}', id], { timeout: 10_000 });
  return Number(stdout.trim());
}

/** host.docker.internal's IPv4 as the renderer container resolves it, or null without docker. */
async function containerHostIp(): Promise<string | null> {
  const id = await rendererContainerId();
  if (id === null) return null;
  try {
    const { stdout } = await run('docker', ['exec', id, 'getent', 'ahostsv4', 'host.docker.internal'], { timeout: 10_000 });
    return /^(\d+\.\d+\.\d+\.\d+)\s/m.exec(stdout)?.[1] ?? null;
  } catch {
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
