// renderHtmlSections against the real renderer container: screenshots and DOM element data per
// [data-design] section, with the page's CDN resources fetched by the app (Tailwind, Google Fonts:
// these tests need the Internet).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { extractHtmlCandidates, type HtmlRawElement } from '@screen-spec/shared';
import { IngestError } from '@/lib/design-ingest/errors';
import {
  FETCH_MAX_BYTES,
  HTML_DEVICE_SCALE,
  HTML_FETCH_MAX_CONCURRENT,
  HTML_FETCH_MAX_REQUESTS,
  HTML_FETCH_MAX_TOTAL_BYTES,
  HTML_MAX_RENDER_CHARS,
  HTML_MAX_RENDER_DEVICE_PIXELS,
  HTML_MAX_RENDER_ELEMENTS,
  HTML_MAX_RENDER_PNG_BYTES,
  HTML_MAX_SECTION_CSS_HEIGHT,
  HTML_WIDTH_DEFAULT,
} from '@/lib/design-ingest/html/limits';
import { renderHtmlSections, type RenderSectionRequest } from '@/lib/design-ingest/html/render';
import { analyzeHtml } from '@/lib/design-ingest/html/scan';
import { SCREENSHOT_BUDGET_DETAIL } from '@/lib/design-ingest/html/screenshot-budget';
import { DEFAULT_ALLOWED_HOSTS } from '@/lib/design-ingest/html/config';

const fixture = (name: string) => readFileSync(path.join(__dirname, '..', 'fixtures', 'html', name), 'utf8');

/** The sections the upload flow would ask for: every [data-design] section the scan finds. */
function requestsFor(html: string): RenderSectionRequest[] {
  const analysis = analyzeHtml(Buffer.from(html), { allowedHosts: DEFAULT_ALLOWED_HOSTS });
  if (!analysis.ok) throw new Error(`fixture rejected by the scan: ${JSON.stringify(analysis.violations)}`);
  return analysis.sections.map((s) => ({ index: s.index, label: s.label, width: s.width ?? HTML_WIDTH_DEFAULT }));
}

async function rejection(promise: Promise<unknown>): Promise<IngestError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(IngestError);
    return error as IngestError;
  }
  throw new Error('expected an IngestError');
}

async function pixelAt(png: Buffer, x: number, y: number): Promise<[number, number, number]> {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  const at = (Math.round(y) * info.width + Math.round(x)) * info.channels;
  return [data[at], data[at + 1], data[at + 2]];
}

/** The renderer container's restart count, or null when docker is not reachable from here. */
function rendererRestartCount(): number | null {
  try {
    const id = execFileSync('docker', ['compose', 'ps', '-q', 'renderer'], { cwd: path.join(__dirname, '..', '..', '..', '..'), encoding: 'utf8' }).trim();
    return id ? Number(execFileSync('docker', ['inspect', '-f', '{{.RestartCount}}', id], { encoding: 'utf8' }).trim()) : null;
  } catch {
    return null;
  }
}

const byTag = (elements: HtmlRawElement[], tag: string) => elements.filter((el) => el.tag === tag);

describe('renderHtmlSections', () => {
  it('fetches the Tailwind CDN for the page: the bg-red-600 button is red at 2x', async () => {
    const html = fixture('render-tailwind.html');
    const [section] = await renderHtmlSections(html, requestsFor(html));
    const meta = await sharp(section.png).metadata();
    expect(meta.width).toBe(HTML_DEVICE_SCALE * 1440);
    expect(meta.height).toBe(Math.round(section.rect.h * HTML_DEVICE_SCALE));

    const [button] = byTag(section.elements, 'button');
    const cx = (button.rect.x - section.rect.x + button.rect.w / 2) * HTML_DEVICE_SCALE;
    const cy = (button.rect.y - section.rect.y + button.rect.h / 2) * HTML_DEVICE_SCALE;
    const [r, g, b] = await pixelAt(section.png, cx, cy);
    // #dc2626
    expect(Math.abs(r - 0xdc)).toBeLessThanOrEqual(10);
    expect(Math.abs(g - 0x26)).toBeLessThanOrEqual(10);
    expect(Math.abs(b - 0x26)).toBeLessThanOrEqual(10);
  });

  it('renders each section at its own width, in request order', async () => {
    const html = fixture('render-widths.html');
    const requests = requestsFor(html);
    expect(requests.map((r) => r.width)).toEqual([1440, 1440, 390]);
    const sections = await renderHtmlSections(html, requests);
    expect(sections.map((s) => s.label)).toEqual(['Home', 'Product', 'Mobile cart']);
    expect(sections.map((s) => s.index)).toEqual([0, 1, 2]);
    const widths = await Promise.all(sections.map(async (s) => (await sharp(s.png).metadata()).width));
    expect(widths).toEqual([2880, 2880, 780]);
  });

  it('waits for Google Fonts: Inter has loaded before the section is captured', async () => {
    const html = fixture('render-fonts.html');
    const [section] = await renderHtmlSections(html, requestsFor(html));
    const status = section.elements.find((el) => el.directText.startsWith('inter:'));
    expect(status?.directText).toBe('inter:loaded');
  });

  it('refuses a section that renders to nothing, naming it', async () => {
    const html = fixture('render-hidden.html');
    const error = await rejection(renderHtmlSections(html, requestsFor(html)));
    expect(error.code).toBe('section_empty');
    expect(error.message).toContain('Hidden panel');
  });

  it(`refuses a section taller than ${HTML_MAX_SECTION_CSS_HEIGHT} CSS px`, async () => {
    const html = fixture('render-tall.html');
    const error = await rejection(renderHtmlSections(html, requestsFor(html)));
    expect(error.code).toBe('section_too_tall');
    expect(error.message).toContain('Endless feed');
    expect(error.message).toContain('8001');
  });

  it('collects the form controls with their page rects, names and ignore flags', async () => {
    const html = fixture('render-login.html');
    const [section] = await renderHtmlSections(html, requestsFor(html));
    expect(section.rect).toEqual({ x: 0, y: 0, w: 400, h: 300 });
    const near = (actual: { x: number; y: number; w: number; h: number }, expected: typeof actual) => {
      for (const key of ['x', 'y', 'w', 'h'] as const) expect(Math.abs(actual[key] - expected[key]), key).toBeLessThanOrEqual(1);
    };

    const [email, password] = byTag(section.elements, 'input');
    expect(email).toMatchObject({ inputType: 'email', ariaLabel: 'Email', visible: true, ignored: false });
    near(email.rect, { x: 20, y: 60, w: 200, h: 40 });
    expect(password).toMatchObject({ inputType: 'password', specName: 'Password field' });
    near(password.rect, { x: 20, y: 110, w: 200, h: 40 });

    const [signIn, help] = byTag(section.elements, 'button');
    expect(signIn).toMatchObject({ directText: 'Sign in', specType: 'Button', ignored: false });
    near(signIn.rect, { x: 20, y: 170, w: 120, h: 36 });
    expect(help).toMatchObject({ directText: 'Help', ignored: true });

    // DOM index paths from the section: h1 is child 0, form child 1, its inputs 1.0 / 1.1.
    expect(byTag(section.elements, 'h1')[0].path).toBe('0');
    expect([email.path, password.path, signIn.path]).toEqual(['1.0', '1.1', '1.2']);
    const orders = section.elements.map((el) => el.docOrder);
    expect(orders).toEqual([...orders].sort((a, b) => a - b));
  });

  it('collects data-spec-id, full text, placeholder and value', async () => {
    const html = `<!doctype html><html><body><div data-design="Form" style="width:400px">
      <button data-spec-id="n1"><span>Lưu</span></button>
      <input data-spec-id="n2" placeholder="Email" value="a@b.c">
    </div></body></html>`;
    const [section] = await renderHtmlSections(html, requestsFor(html));
    const [button] = byTag(section.elements, 'button');
    const [input] = byTag(section.elements, 'input');
    expect(button).toMatchObject({ specId: 'n1', fullText: 'Lưu', placeholder: null, value: null });
    expect(input).toMatchObject({ specId: 'n2', placeholder: 'Email', value: 'a@b.c' });
    const plain = byTag(section.elements, 'span')[0];
    expect(plain).toMatchObject({ specId: null, fullText: '', placeholder: null, value: null });
    const { candidates } = extractHtmlCandidates(section.elements, section.rect);
    const ids = candidates.map((c) => c.figmaNodeId);
    expect(ids).toContain('html:node:n1');
    expect(ids).toContain('html:node:n2');
  });

  it('renders the whole page when asked for no section', async () => {
    const html = fixture('render-login.html');
    const [page] = await renderHtmlSections(html, [{ index: null, label: 'Whole page', width: 800 }]);
    expect(page.index).toBeNull();
    expect(page.rect).toEqual({ x: 0, y: 0, w: 800, h: 900 });
    const meta = await sharp(page.png).metadata();
    expect([meta.width, meta.height]).toEqual([1600, 1800]);
    expect(byTag(page.elements, 'input')).toHaveLength(2);
  });
});

describe('renderHtmlSections: fail-closed', () => {
  it('rejects the whole render when the page tries to open a window', async () => {
    const html = '<section data-design="A"><p>x</p></section><script>window.open("https://unpkg.com/")</script>';
    const error = await rejection(renderHtmlSections(html, [{ index: 0, label: 'A', width: 800 }]));
    expect(error.code).toBe('html_rejected');
    expect(error.details?.join('\n')).toMatch(/window\.open/);
  });

  it('rejects the whole render on a CSP violation, listing the blocked URL', async () => {
    const html = '<section data-design="A"><img src="http://127.0.0.1:8080/x.png" alt=""></section>';
    const error = await rejection(renderHtmlSections(html, [{ index: 0, label: 'A', width: 800 }]));
    expect(error.code).toBe('html_rejected');
    expect(error.details?.join('\n')).toContain('http://127.0.0.1:8080/x.png');
  });

  it('rejects a navigation the CSP lets through, even to an allowlisted host', async () => {
    const html = '<meta http-equiv="refresh" content="0;url=https://cdn.tailwindcss.com/"><section data-design="A"><p>x</p></section>';
    const error = await rejection(renderHtmlSections(html, [{ index: 0, label: 'A', width: 800 }]));
    expect(error.code).toBe('html_rejected');
    expect(error.details?.join('\n')).toContain('https://cdn.tailwindcss.com/');
  });

  it.each([
    ['a file: URL (refused before CSP)', '<img src="file:///etc/passwd" alt="">', /local resource: file:\/\/\/etc\/passwd/],
    ['a service worker (no API on the page)', '<script>navigator.serviceWorker.register("/sw.js")</script>', /serviceWorker\.register/],
    ['WebRTC', '<script>new RTCPeerConnection({ iceServers: [{ urls: "stun:1.2.3.4" }] })</script>', /RTCPeerConnection/],
    ['a WebSocket', '<script>new WebSocket("ws://127.0.0.1:3000")</script>', /WebSocket/],
    ['an iframe', '<iframe src="http://169.254.169.254/latest/meta-data/"></iframe>', /frame/],
  ])('rejects %s', async (_what, body, reason) => {
    const html = `<section data-design="A">${body}<p>x</p></section>`;
    const error = await rejection(renderHtmlSections(html, [{ index: 0, label: 'A', width: 800 }]));
    expect(error.code).toBe('html_rejected');
    expect(error.details?.join('\n')).toMatch(reason);
  });

  it.each([
    ['RTCPeerConnection', 'new RTCPeerConnection()', /RTCPeerConnection/],
    ['window.open', 'window.open("https://unpkg.com/")', /window\.open/],
    ['WebSocket', 'new WebSocket("wss://unpkg.com/")', /WebSocket/],
    ['WebSocketStream', 'new WebSocketStream("wss://unpkg.com/")', /the page used WebSocketStream/],
  ])('still rejects %s when the page first tries to silence the tripwire', async (_what, call, reason) => {
    // The reviewer's silence.html: replace Playwright's binding controller (the old channel), and
    // call every underscore-named global function to jam whatever channel there is now.
    const html = `<section data-design="A"><p id="o">x</p></section><script>
      try { window.__playwright__binding__controller__.callBinding = function () {}; } catch (e) {}
      for (const key of Object.getOwnPropertyNames(window)) {
        if (key.startsWith('__') && typeof window[key] === 'function') try { window[key] = function () {}; } catch (e) {}
      }
      try { ${call}; } catch (e) {}
    </script>`;
    const error = await rejection(renderHtmlSections(html, [{ index: 0, label: 'A', width: 800 }]));
    expect(error.code).toBe('html_rejected');
    expect(error.details?.join('\n')).toMatch(reason);
  });

  it('leaves no Playwright-internal global for the page to call', async () => {
    const html = `<section data-design="A"><p id="o">x</p></section><script>
      document.getElementById('o').textContent = 'globals:' + Object.getOwnPropertyNames(window)
        .filter((n) => /^__|^__pw|playwright|binding/i.test(n)).join(',') + ':' + typeof window.__playwright__binding__;
    </script>`;
    const [section] = await renderHtmlSections(html, [{ index: 0, label: 'A', width: 800 }]);
    expect(section.elements.find((el) => el.directText.startsWith('globals:'))?.directText).toBe('globals::undefined');
  });

  it("survives a page calling Playwright's binding with garbage: the renderer stays up for the next render", async () => {
    // Playwright's server in the renderer JSON.parses what reaches that binding outside any try;
    // with a binding there, "x" exited the renderer process.
    const before = rendererRestartCount();
    const call = (target: string) => `try { ${target}.__playwright__binding__('x'); } catch (e) {}`;
    const main = `<section data-design="A"><p>x</p></section><script>${call('window')}</script>`;
    const framed = `<section data-design="A"><p>x</p></section><script>
      const f = document.createElement('iframe'); document.body.append(f); ${call('f.contentWindow')}
    </script>`;
    const [section] = await renderHtmlSections(main, [{ index: 0, label: 'A', width: 800 }]);
    expect(section.label).toBe('A');
    const error = await rejection(renderHtmlSections(framed, [{ index: 0, label: 'A', width: 800 }]));
    expect(error.code).toBe('html_rejected'); // the frame itself trips

    const [next] = await renderHtmlSections('<section data-design="B"><p>fine</p></section>', [{ index: 0, label: 'B', width: 800 }]);
    expect(next.label).toBe('B');
    if (before !== null) expect(rendererRestartCount()).toBe(before);
  });

  it('goes on without an allowlisted resource that cannot be fetched, with a warning', async () => {
    const host = 'no-such-host.screen-spec.invalid';
    const warnings: string[] = [];
    const html = `<section data-design="A"><img src="https://${host}/logo.png" alt="" width="10" height="10"><p>x</p></section>`;
    const [section] = await renderHtmlSections(html, [{ index: 0, label: 'A', width: 800 }], {
      allowedHosts: [...DEFAULT_ALLOWED_HOSTS, host],
      onWarning: (message) => warnings.push(message),
    });
    expect(section.label).toBe('A');
    expect(warnings).toEqual([expect.stringContaining(`https://${host}/logo.png`)]);
  });

  describe('fetch budget per render (stubbed CDN: the page is real, the fetches are not)', () => {
    // A stub, not the real CDN: 200+ real requests per run would be slow and could get the test
    // rate limited by the CDN. The page, the route interception and the budget are all real.
    const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const images = (count: number) =>
      `<section data-design="A">${Array.from({ length: count }, (_, i) => `<img src="https://cdn.jsdelivr.net/x.png?i=${i}" alt="" width="1" height="1">`).join('')}<p>x</p></section>`;
    function stubFetch(body: Buffer, delayMs = 0) {
      const stats = { calls: 0, inFlight: 0, maxInFlight: 0 };
      const fetchImpl = (async () => {
        stats.calls++;
        stats.inFlight++;
        stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
        try {
          if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
          return new Response(new Uint8Array(body), { status: 200, headers: { 'content-type': 'image/png' } });
        } finally {
          stats.inFlight--;
        }
      }) as typeof fetch;
      return { fetchImpl, stats };
    }

    it(`fetches at most ${HTML_FETCH_MAX_CONCURRENT} resources at a time and renders a page within budget`, async () => {
      const { fetchImpl, stats } = stubFetch(PNG_1PX, 50);
      const [section] = await renderHtmlSections(images(30), [{ index: 0, label: 'A', width: 800 }], { fetchImpl });
      expect(section.label).toBe('A');
      expect(stats.calls).toBe(30);
      expect(stats.maxInFlight).toBeGreaterThan(1);
      expect(stats.maxInFlight).toBeLessThanOrEqual(HTML_FETCH_MAX_CONCURRENT);
    });

    it(`rejects a page with more than ${HTML_FETCH_MAX_REQUESTS} external requests`, async () => {
      const { fetchImpl, stats } = stubFetch(PNG_1PX);
      const error = await rejection(renderHtmlSections(images(HTML_FETCH_MAX_REQUESTS + 1), [{ index: 0, label: 'A', width: 800 }], { fetchImpl }));
      expect(error.code).toBe('html_rejected');
      expect(error.details?.join('\n')).toMatch(/too many or too large external resources/);
      expect(stats.calls).toBeLessThanOrEqual(HTML_FETCH_MAX_REQUESTS);
    });

    it(`rejects a page whose external resources pass ${HTML_FETCH_MAX_TOTAL_BYTES} bytes in all`, async () => {
      // Each one is within the per-resource cap; together they are not.
      const count = Math.floor(HTML_FETCH_MAX_TOTAL_BYTES / FETCH_MAX_BYTES) + 1;
      const { fetchImpl } = stubFetch(Buffer.alloc(FETCH_MAX_BYTES));
      const error = await rejection(renderHtmlSections(images(count), [{ index: 0, label: 'A', width: 800 }], { fetchImpl }));
      expect(error.code).toBe('html_rejected');
      expect(error.details?.join('\n')).toMatch(/too many or too large external resources/);
    });
  });

  it('rejects sections that page scripts nest into each other (the file passes the static scan)', async () => {
    // 10 sibling sections in the file; a script nests them and fills the innermost with 19,990
    // elements of 2,000 characters. Per section that was under the old per-section caps.
    const html = fixture('render-runtime-nesting.html');
    const error = await rejection(renderHtmlSections(html, requestsFor(html)));
    expect(error.code).toBe('html_rejected');
    expect(error.details?.join('\n')).toMatch(/nested/);
  });

  it.each([
    ['adds a section', '<script>const d = document.createElement("div"); d.setAttribute("data-design", "Extra"); document.body.append(d)</script>', /2 \[data-design\] sections.*the file has 1/],
    ['relabels a section', '<script>document.querySelector("[data-design]").dataset.design = "Other"</script>', /"Other"/],
  ])('rejects a page whose script %s', async (_what, script, reason) => {
    const html = `<section data-design="A"><p>x</p></section>${script}`;
    const error = await rejection(renderHtmlSections(html, [{ index: 0, label: 'A', width: 800 }]));
    expect(error.code).toBe('html_rejected');
    expect(error.details?.join('\n')).toMatch(reason);
  });

  /** `sections` sibling sections, each filled at runtime with `perSection` <p>s of `chars` characters. */
  const filled = (sections: number, perSection: number, chars: number) =>
    Array.from({ length: sections }, (_, i) => `<div data-design="S${i}" class="s"></div>`).join('') +
    `<style>body{margin:0} .s{position:relative;height:20px} p{position:absolute;top:0;left:0;width:4px;height:4px;overflow:hidden;margin:0}</style>` +
    `<script>const t = 'x'.repeat(${chars}); for (const s of document.querySelectorAll('.s')) for (let i = 0; i < ${perSection}; i++) { const p = document.createElement('p'); p.textContent = t; s.appendChild(p); }</script>`;
  const allOf = (count: number) => Array.from({ length: count }, (_, i) => ({ index: i, label: `S${i}`, width: 800 }));

  it(`rejects a render whose sections together pass ${HTML_MAX_RENDER_ELEMENTS} elements`, async () => {
    const error = await rejection(renderHtmlSections(filled(5, 4100, 1), allOf(5)));
    expect(error.code).toBe('html_rejected');
    expect(error.details?.join('\n')).toMatch(/more than/);
  });

  it(`rejects a render whose sections together pass ${HTML_MAX_RENDER_CHARS} characters`, async () => {
    const error = await rejection(renderHtmlSections(filled(3, 400, 2000), allOf(3)));
    expect(error.code).toBe('html_rejected');
    expect(error.details?.join('\n')).toMatch(/characters/);
  });

  it(`rejects, before capturing it, a section that would take the screenshots past ${HTML_MAX_RENDER_DEVICE_PIXELS} device px`, async () => {
    // 2560 × 8000 CSS px at 2x = 81.9M device px each: the first fits, the second would not.
    const html = '<style>body{margin:0} div{height:8000px}</style><div data-design="A"></div><div data-design="B"></div>';
    const error = await rejection(
      renderHtmlSections(html, [
        { index: 0, label: 'A', width: 2560 },
        { index: 1, label: 'B', width: 2560 },
      ]),
    );
    expect(error.code).toBe('html_rejected');
    expect(error.details).toEqual([SCREENSHOT_BUDGET_DETAIL]);
  });

  it(`rejects once the screenshots pass ${HTML_MAX_RENDER_PNG_BYTES} bytes of PNG`, async () => {
    // One 1440 × 4000 section (23M device px, well within the pixel budget) painted with noise,
    // which PNG cannot compress: the capture alone is over the byte budget.
    const html =
      '<style>body{margin:0} canvas{display:block}</style><div data-design="Noise"><canvas id="c" width="2880" height="8000" style="width:1440px;height:4000px"></canvas></div>' +
      '<script>const c = document.getElementById("c").getContext("2d"); const img = c.createImageData(2880, 8000); const d = img.data;' +
      ' let x = 12345; for (let i = 0; i < d.length; i++) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; d[i] = (i & 3) === 3 ? 255 : x & 255; } c.putImageData(img, 0, 0);</script>';
    const error = await rejection(renderHtmlSections(html, [{ index: 0, label: 'Noise', width: 1440 }]));
    expect(error.code).toBe('html_rejected');
    expect(error.details).toEqual([SCREENSHOT_BUDGET_DETAIL]);
  });

  it('settles with render_timeout on a page that never yields, and the next render still works', async () => {
    const html = '<section data-design="A"><p>x</p></section><script>setTimeout(() => { for (;;) {} }, 0)</script>';
    const started = Date.now();
    const error = await rejection(renderHtmlSections(html, [{ index: 0, label: 'A', width: 800 }], { timeoutMs: 3000 }));
    expect(error.code).toBe('render_timeout');
    expect(Date.now() - started).toBeLessThan(3000 + 1500);

    const [ok] = await renderHtmlSections('<section data-design="B"><p>fine</p></section>', [{ index: 0, label: 'B', width: 800 }]);
    expect(ok.label).toBe('B');
  });

  it('reports renderer_unavailable when nothing listens at the renderer URL', async () => {
    const error = await rejection(renderHtmlSections('<p>x</p>', [{ index: null, label: 'A', width: 800 }], { wsUrl: 'ws://127.0.0.1:9' }));
    expect(error.code).toBe('renderer_unavailable');
  });
});
