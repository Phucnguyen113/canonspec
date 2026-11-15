// The three web upload routes: auth, permission, size caps, rate limit, error mapping, audit.
// The renderer is stubbed; the real one is covered in tests/render.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const session: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };
const renderState: { error: Error | null; calls: number; during: (() => Promise<void>) | null; element: { text: string; id: string } | null } = {
  error: null,
  calls: 0,
  during: null,
  element: null,
};

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  getOptionalSession: async () => session.current,
}));
vi.mock('@/lib/design-ingest/html/render', async () => {
  const sharp = (await import('sharp')).default;
  return {
    renderHtmlSections: async (_html: string, requests: { index: number | null; label: string; width: number }[]) => {
      renderState.calls += 1;
      await renderState.during?.();
      if (renderState.error) throw renderState.error;
      return Promise.all(
        requests.map(async (r) => ({
          index: r.index,
          label: r.label,
          png: await sharp({ create: { width: r.width * 2, height: 600, channels: 3, background: '#fff' } }).png().toBuffer(),
          rect: { x: 0, y: 0, w: r.width, h: 300 },
          elements: renderState.element
            ? [
                {
                  path: '0', tag: 'button', role: null, inputType: null, hasHref: false, directText: renderState.element.text, fullText: renderState.element.text,
                  placeholder: null, value: null, specId: renderState.element.id, ariaLabel: null, specName: null, specType: null,
                  rect: { x: 10, y: 10, w: 120, h: 30 }, visible: true, ignored: false, docOrder: 0,
                },
              ]
            : [],
        })),
      );
    },
  };
});

const { prisma } = await import('@/lib/prisma');
const { revalidatePath } = await import('next/cache');
const { IngestError } = await import('@/lib/design-ingest');
const { HTML_MAX_BYTES } = await import('@/lib/design-ingest/html/limits');
const { resetRateLimits } = await import('@/lib/rate-limit');
const { POST: analyze } = await import('@/app/api/screens/[screenId]/designs/html/analyze/route');
const { POST: createHtml } = await import('@/app/api/screens/[screenId]/designs/html/route');
const { POST: replaceHtml } = await import('@/app/api/screens/[screenId]/designs/html/replace/route');
const { GET: download } = await import('@/app/api/screens/[screenId]/designs/[designId]/html/route');
const { POST: uploadImage } = await import('@/app/api/screens/[screenId]/designs/image/route');
const { actorFor, createTestNode, createTestDesign, createTestProject, createTestScreen, createTestUser, grantProject } = await import('../support/fixtures');
const { designHtmlPath } = await import('@/lib/uploads-path');
const { resetUnitTestDb } = await import('../support/reset-db');

let uploads: string;
beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-web-routes-'));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  await resetUnitTestDb();
  resetRateLimits();
  renderState.error = null;
  renderState.calls = 0;
  renderState.during = null;
  renderState.element = null;
  vi.mocked(revalidatePath).mockClear();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  session.current = actorFor(await createTestUser({ role: 'editor' }));
});
afterEach(() => {
  warn.mockRestore();
  vi.unstubAllEnvs();
});

const GOOD_HTML = '<!doctype html><html><head><meta charset="utf-8"><title>Shop</title></head><body><section data-design="Home"><button>Buy</button></section><section data-design="Cart"><p>Cart</p></section></body></html>';
const BAD_HTML = '<!doctype html><html><body><script>alert(1)</script></body></html>';

async function seed() {
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  return { project, screen, params: { params: Promise.resolve({ screenId: screen.id }) } };
}

function formRequest(fields: Record<string, string | File>, headers: HeadersInit = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return new Request('http://localhost/x', { method: 'POST', body: form, headers });
}
const htmlFile = (text = GOOD_HTML, name = 'page.html') => new File([text], name, { type: 'text/html' });
const png = () => sharp({ create: { width: 40, height: 30, channels: 3, background: '#f00' } }).png().toBuffer();

describe('auth and permission (every upload route)', () => {
  const routes = [
    ['analyze', analyze],
    ['create', createHtml],
    ['replace', replaceHtml],
    ['image', uploadImage],
  ] as const;

  it.each(routes)('%s: no session -> 401, params never read', async (_n, route) => {
    session.current = null;
    const params = { get params(): Promise<{ screenId: string }> { throw new Error('params read'); } };
    const res = await route(formRequest({ file: htmlFile() }), params as never);
    expect(res.status).toBe(401);
  });

  it.each(routes)('%s: reviewer -> 404', async (_n, route) => {
    const { project, params } = await seed();
    const reviewer = await createTestUser({ role: 'reviewer', grantExisting: false });
    await grantProject(reviewer.id, project.id, ['reviewer']);
    session.current = actorFor(reviewer);
    const res = await route(formRequest({ file: htmlFile() }), params);
    expect(res.status).toBe(404);
  });

  it.each(routes)('%s: unknown screen -> 404', async (_n, route) => {
    const res = await route(formRequest({ file: htmlFile() }), { params: Promise.resolve({ screenId: 'nope' }) });
    expect(res.status).toBe(404);
  });
});

describe('analyze', () => {
  it('returns the sections of a good file', async () => {
    const { params } = await seed();
    const res = await analyze(formRequest({ file: htmlFile() }), params);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, wholePage: false, title: 'Shop' });
    expect(body.sections.map((s: { label: string }) => s.label)).toEqual(['Home', 'Cart']);
    expect(renderState.calls).toBe(0);
  });

  it('a file with a script -> 422 with violations, and the rejection is logged', async () => {
    const { params, project, screen } = await seed();
    const res = await analyze(formRequest({ file: htmlFile(BAD_HTML) }), params);
    const body = await res.json();
    expect(res.status).toBe(422);
    expect(body.ok).toBe(false);
    expect(body.violations.length).toBeGreaterThan(0);
    expect(warn).toHaveBeenCalledWith('[html-design] rejected', expect.stringContaining(`"projectId":"${project.id}"`));
    expect(warn.mock.calls[0][1]).toContain(`"screenId":"${screen.id}"`);
    expect(warn.mock.calls[0][1]).toContain('"via":"web"');
  });

  it('returns capped labels and never the exact ones', async () => {
    const { params } = await seed();
    const long = 'Q'.repeat(400);
    const res = await analyze(formRequest({ file: htmlFile(`<!doctype html><html><body><section data-design="${long}"><p>x</p></section></body></html>`) }), params);
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(JSON.parse(text).sections[0].label).toBe('Q'.repeat(200));
    expect(text).not.toContain(long);
  });

  it('a .txt file -> 422', async () => {
    const { params } = await seed();
    const res = await analyze(formRequest({ file: htmlFile(GOOD_HTML, 'page.txt') }), params);
    expect(res.status).toBe(422);
    expect(warn).not.toHaveBeenCalled();
  });

  it('accepts .HTM by name, case-insensitively', async () => {
    const { params } = await seed();
    expect((await analyze(formRequest({ file: htmlFile(GOOD_HTML, 'PAGE.HTM') }), params)).status).toBe(200);
  });
});

describe('create HTML designs', () => {
  it('creates the chosen sections as designs of the screen', async () => {
    const { params, screen } = await seed();
    const res = await createHtml(formRequest({ file: htmlFile(), width: '1440', sections: '[1]' }), params);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.screenId).toBe(screen.id);
    expect(body.designs).toHaveLength(1);
    const rows = await prisma.design.findMany({ where: { screenId: screen.id } });
    expect(rows.map((d) => [d.label, d.source])).toEqual([['Cart', 'html']]);
    expect(revalidatePath).toHaveBeenCalledWith('/', 'layout');
  });

  it.each(['100', '3000', 'abc', '1440.5'])('width %s -> 422 before rendering', async (width) => {
    const { params } = await seed();
    const res = await createHtml(formRequest({ file: htmlFile(), width, sections: '[0]' }), params);
    expect(res.status).toBe(422);
    expect(renderState.calls).toBe(0);
  });

  it('malformed sections -> 422', async () => {
    const { params } = await seed();
    const res = await createHtml(formRequest({ file: htmlFile(), width: '1440', sections: 'x' }), params);
    expect(res.status).toBe(422);
  });

  it('a .txt file -> 422', async () => {
    const { params } = await seed();
    const res = await createHtml(formRequest({ file: htmlFile(GOOD_HTML, 'a.txt'), width: '1440' }), params);
    expect(res.status).toBe(422);
  });

  it('a refused file -> 422 { code, details } and a rejection log line', async () => {
    const { params } = await seed();
    const res = await createHtml(formRequest({ file: htmlFile(BAD_HTML), width: '1440' }), params);
    const body = await res.json();
    expect(res.status).toBe(422);
    expect(body.code).toBe('html_rejected');
    expect(body.details.length).toBeGreaterThan(0);
    expect(warn).toHaveBeenCalledWith('[html-design] rejected', expect.any(String));
  });

  it('the 11th create in 600s -> 429, even with RATE_LIMIT_MODE=log', async () => {
    vi.stubEnv('RATE_LIMIT_MODE', 'log');
    const { params } = await seed();
    for (let i = 0; i < 10; i++) {
      expect((await createHtml(formRequest({ file: htmlFile(), width: '1440', sections: '[0]' }), params)).status).toBe(200);
    }
    const res = await createHtml(formRequest({ file: htmlFile(), width: '1440', sections: '[0]' }), params);
    const body = await res.json();
    expect(res.status).toBe(429);
    expect(body.retryAfterSec).toBeGreaterThan(0);
    expect(res.headers.get('retry-after')).toBeTruthy();
  });

  it('analyze is not charged to the render limit', async () => {
    const { params } = await seed();
    for (let i = 0; i < 12; i++) expect((await analyze(formRequest({ file: htmlFile() }), params)).status).toBe(200);
    expect((await createHtml(formRequest({ file: htmlFile(), width: '1440', sections: '[0]' }), params)).status).toBe(200);
  });

  it('the 31st analyze in 600s -> 429 with Retry-After, even with RATE_LIMIT_MODE=off, and logged', async () => {
    vi.stubEnv('RATE_LIMIT_MODE', 'off');
    const { params } = await seed();
    for (let i = 0; i < 30; i++) expect((await analyze(formRequest({ file: htmlFile() }), params)).status).toBe(200);
    const res = await analyze(formRequest({ file: htmlFile() }), params);
    expect(res.status).toBe(429);
    expect((await res.json()).code).toBe('rate_limited');
    expect(res.headers.get('retry-after')).toBeTruthy();
    expect(warn).toHaveBeenCalledWith('[html-design] rejected', expect.stringContaining('analyze rate limit'));
  });

  it.each([
    ['renderer_unavailable', 503],
    ['renderer_busy', 503],
    ['render_timeout', 422],
    ['section_empty', 422],
    ['section_too_tall', 422],
  ] as const)('renderer %s -> %i', async (code, status) => {
    renderState.error = new IngestError(code, 'x', ['detail']);
    const { params, screen } = await seed();
    const res = await createHtml(formRequest({ file: htmlFile(), width: '1440', sections: '[0]' }), params);
    const body = await res.json();
    expect(res.status).toBe(status);
    expect(body.code).toBe(code);
    expect(await prisma.design.count({ where: { screenId: screen.id } })).toBe(0);
  });

  it.each([
    ['renderer_unavailable', 'The design renderer is unavailable. Try again later.'],
    ['renderer_busy', 'The design renderer is busy. Try again in a moment.'],
    ['render_timeout', 'Rendering the file took too long. Simplify it and try again.'],
    ['section_empty', 'Section "Home" renders to nothing.'],
    ['section_too_tall', 'Section "Home" is too tall.'],
  ] as const)('a %s refusal is logged as a rejection (fixed sentences for the renderer)', async (code, message) => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fixed = code.startsWith('render');
    renderState.error = new IngestError(code, fixed ? 'raw text ws://internal-host:3100' : message, ['Home']);
    const { params, project, screen } = await seed();
    await createHtml(formRequest({ file: htmlFile(), width: '1440', sections: '[0]' }), params);
    const line = warn.mock.calls.find((c) => c[0] === '[html-design] rejected')?.[1] as string | undefined;
    expect(line).toBeDefined();
    const logged = JSON.parse(line!);
    expect(logged).toMatchObject({ projectId: project.id, screenId: screen.id, via: 'web' });
    expect(logged.reasons[0]).toBe(message);
    if (fixed) expect(line).not.toContain('internal-host');
    err.mockRestore();
  });

  it('a screen approved while rendering -> 409 screen_locked, logged', async () => {
    const { params, screen } = await seed();
    renderState.during = async () => {
      await prisma.screen.update({ where: { id: screen.id }, data: { status: 'approved' } });
    };
    const res = await createHtml(formRequest({ file: htmlFile(), width: '1440', sections: '[0]' }), params);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('screen_locked');
    expect(warn).toHaveBeenCalledWith('[html-design] rejected', expect.stringContaining('approved'));
  });

  it('a file the scan rejects is not charged to the render limit', async () => {
    const { params } = await seed();
    for (let i = 0; i < 12; i++) {
      expect((await createHtml(formRequest({ file: htmlFile(BAD_HTML), width: '1440' }), params)).status).toBe(422);
    }
    for (let i = 0; i < 10; i++) {
      expect((await createHtml(formRequest({ file: htmlFile(), width: '1440', sections: '[0]' }), params)).status).toBe(200);
    }
    expect((await createHtml(formRequest({ file: htmlFile(), width: '1440', sections: '[0]' }), params)).status).toBe(429);
    expect(renderState.calls).toBe(10);
  });

  it('renderer failure text never reaches the response, only the server log', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    renderState.error = new IngestError('renderer_unavailable', 'The design renderer failed: connect ECONNREFUSED ws://internal-host:3100', ['ws://internal-host:3100']);
    const { params } = await seed();
    const res = await createHtml(formRequest({ file: htmlFile(), width: '1440', sections: '[0]' }), params);
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toContain('internal-host');
    expect(err).toHaveBeenCalledWith(expect.stringContaining('ws://internal-host:3100'), expect.anything());
    err.mockRestore();
  });

  it('the 429 is logged as a rejection', async () => {
    const { params } = await seed();
    for (let i = 0; i < 10; i++) await createHtml(formRequest({ file: htmlFile(), width: '1440', sections: '[0]' }), params);
    warn.mockClear();
    expect((await createHtml(formRequest({ file: htmlFile(), width: '1440', sections: '[0]' }), params)).status).toBe(429);
    expect(warn).toHaveBeenCalledWith('[html-design] rejected', expect.stringContaining('rate limit'));
  });

  describe('approved screen', () => {
    async function approved() {
      const project = await createTestProject();
      const screen = await createTestScreen(project.id, { status: 'approved' });
      return { screen, params: { params: Promise.resolve({ screenId: screen.id }) } };
    }
    it('analyze, create and image -> 409 screen_locked, logged', async () => {
      const { params } = await approved();
      const reqs = [
        analyze(formRequest({ file: htmlFile() }), params),
        createHtml(formRequest({ file: htmlFile(), width: '1440', sections: '[0]' }), params),
        uploadImage(formRequest({ file: new File([new Uint8Array(await png())], 'a.png') }), params),
      ];
      for (const res of await Promise.all(reqs)) {
        expect(res.status).toBe(409);
        expect((await res.json()).code).toBe('screen_locked');
      }
      expect(warn).toHaveBeenCalledWith('[html-design] rejected', expect.any(String));
      expect(renderState.calls).toBe(0);
    });

    it('does not consume a render token, and does not read the body', async () => {
      const locked = await approved();
      const req = formRequest({ file: htmlFile(), width: '1440', sections: '[0]' });
      expect((await createHtml(req, locked.params)).status).toBe(409);
      expect(req.bodyUsed).toBe(false);
      const { params } = await seed();
      for (let i = 0; i < 10; i++) {
        expect((await createHtml(formRequest({ file: htmlFile(), width: '1440', sections: '[0]' }), params)).status).toBe(200);
      }
    });
  });

  it('records usage', async () => {
    const { params } = await seed();
    await createHtml(formRequest({ file: htmlFile(), width: '1440', sections: '[0]' }), params);
    expect(await prisma.usageEvent.count({ where: { name: 'createHtmlDesigns', outcome: 'ok' } })).toBe(1);
  });
});

describe('replace HTML designs', () => {
  const V1 = GOOD_HTML;
  const V2 = GOOD_HTML.replace('Buy', 'Buy now');
  const sha = (text: string) => createHash('sha256').update(text).digest('hex');

  async function seedWithNode() {
    const s = await seed();
    const node = await createTestNode(s.screen.id, { itemName: { vi: 'Nút mua', en: 'Buy button', ja: '購入' } });
    renderState.element = { text: 'Buy', id: node.id };
    expect((await createHtml(formRequest({ file: htmlFile(V1), width: '1440', sections: '[0]' }), s.params)).status).toBe(200);
    await prisma.node.update({ where: { id: node.id }, data: { anchorStatus: 'confirmed' } });
    renderState.element = { text: 'Buy now', id: node.id };
    return { ...s, node };
  }
  const snapshot = async (screenId: string) =>
    JSON.stringify({
      designs: await prisma.design.findMany({ where: { screenId }, orderBy: { id: 'asc' } }),
      nodes: await prisma.node.findMany({ where: { screenId }, orderBy: { id: 'asc' } }),
    });

  it('a dry run returns the summary, the sourceHash it saw and the demoted item by name, and writes nothing', async () => {
    const { params, screen, node } = await seedWithNode();
    const before = await snapshot(screen.id);
    vi.mocked(revalidatePath).mockClear();
    const res = await replaceHtml(formRequest({ file: htmlFile(V2), width: '1440', dryRun: '1', locale: 'vi' }), params);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.sourceHash).toBe(sha(V1));
    expect(body.designs.map((d: { label: string; action: string }) => [d.label, d.action])).toEqual([['Home', 'replaced'], ['Cart', 'created']]);
    expect(body.reconcile[0].demoted).toEqual([expect.objectContaining({ nodeId: node.id, before: expect.objectContaining({ text: 'Buy' }), after: expect.objectContaining({ text: 'Buy now' }) })]);
    expect(body.names[node.id]).toBe('Nút mua');
    expect(body.pendingReview).toBe(1);
    expect(body.rendered).toBeUndefined();
    expect(await snapshot(screen.id)).toBe(before);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('apply replaces, answers the same shape and revalidates', async () => {
    const { params, screen, node } = await seedWithNode();
    const res = await replaceHtml(formRequest({ file: htmlFile(V2), width: '1440', expectedSourceHash: sha(V1), locale: 'en' }), params);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.names[node.id]).toBe('Buy button');
    expect(body.reconcile[0].demoted).toHaveLength(1);
    expect(body.pendingReview).toBe(1);
    const rows = await prisma.design.findMany({ where: { screenId: screen.id }, orderBy: { order: 'asc' } });
    expect(rows.map((d) => [d.label, d.sourceHash])).toEqual([['Home', sha(V2)], ['Cart', sha(V2)]]);
    expect(revalidatePath).toHaveBeenCalledWith('/', 'layout');
  });

  it('an expectedSourceHash that is out of date -> 409 source_changed', async () => {
    const { params } = await seedWithNode();
    const res = await replaceHtml(formRequest({ file: htmlFile(V2), width: '1440', expectedSourceHash: 'stale' }), params);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('source_changed');
  });

  it('a file matching no design -> 422 replace_no_match before any render, logged', async () => {
    const { params } = await seedWithNode();
    const calls = renderState.calls;
    const other = GOOD_HTML.replace('Home', 'Elsewhere').replace('Cart', 'Else');
    const res = await replaceHtml(formRequest({ file: htmlFile(other), width: '1440', dryRun: '1' }), params);
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.code).toBe('replace_no_match');
    // The explanation is said once (the panel shows message, then details).
    expect(body.details).toEqual([]);
    expect(renderState.calls).toBe(calls);
    expect(warn).toHaveBeenCalledWith('[html-design] rejected', expect.any(String));
  });

  it.each(['100', 'abc'])('width %s -> 422 before rendering', async (width) => {
    const { params } = await seed();
    expect((await replaceHtml(formRequest({ file: htmlFile(), width }), params)).status).toBe(422);
    expect(renderState.calls).toBe(0);
  });

  it('the 11th render in 600s -> 429 with Retry-After, even with RATE_LIMIT_MODE=log', async () => {
    vi.stubEnv('RATE_LIMIT_MODE', 'log');
    const { params } = await seedWithNode();
    // seedWithNode spent one render on the create.
    for (let i = 0; i < 9; i++) {
      expect((await replaceHtml(formRequest({ file: htmlFile(V2), width: '1440', dryRun: '1' }), params)).status).toBe(200);
    }
    const res = await replaceHtml(formRequest({ file: htmlFile(V2), width: '1440', dryRun: '1' }), params);
    expect(res.status).toBe(429);
    expect((await res.json()).retryAfterSec).toBeGreaterThan(0);
    expect(res.headers.get('retry-after')).toBeTruthy();
    expect(warn).toHaveBeenCalledWith('[html-design] rejected', expect.stringContaining('render rate limit'));
  });

  it('an approved screen -> 409 screen_locked', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { status: 'approved' });
    const res = await replaceHtml(formRequest({ file: htmlFile(), width: '1440' }), { params: Promise.resolve({ screenId: screen.id }) });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('screen_locked');
  });
});

describe('size caps', () => {
  it('Content-Length over the cap -> 413 without reading the body', async () => {
    const { params } = await seed();
    const req = formRequest({ file: htmlFile() }, { 'content-length': String(6 * 1024 * 1024) });
    const res = await createHtml(req, params);
    expect(res.status).toBe(413);
    expect(req.bodyUsed).toBe(false);
    expect(warn).toHaveBeenCalledWith('[html-design] rejected', expect.stringContaining('"via":"web"'));
  });

  it('a file just over the cap inside a body under it -> 413, logged', async () => {
    const { params } = await seed();
    const res = await createHtml(formRequest({ file: htmlFile(GOOD_HTML + ' '.repeat(HTML_MAX_BYTES)), width: '1440' }), params);
    expect(res.status).toBe(413);
    expect(warn).toHaveBeenCalledWith('[html-design] rejected', expect.stringContaining('"via":"web"'));
    expect(renderState.calls).toBe(0);
  });

  it('a 6MB body without Content-Length -> 413', async () => {
    const { params } = await seed();
    const big = htmlFile(GOOD_HTML + ' '.repeat(6 * 1024 * 1024));
    const form = new FormData();
    form.set('file', big);
    const multipart = new Response(form);
    const req = new Request('http://localhost/x', { method: 'POST', body: multipart.body, headers: { 'content-type': multipart.headers.get('content-type')! }, duplex: 'half' } as RequestInit);
    expect(req.headers.get('content-length')).toBeNull();
    expect((await createHtml(req, params)).status).toBe(413);
  });
});

describe('image upload', () => {
  it('a PNG -> 200 and a design', async () => {
    const { params, screen } = await seed();
    const res = await uploadImage(formRequest({ file: new File([new Uint8Array(await png())], 'shot.png', { type: 'image/png' }), label: 'Mine' }), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect([body.width, body.height]).toEqual([40, 30]);
    const row = await prisma.design.findUniqueOrThrow({ where: { id: body.designId } });
    expect([row.screenId, row.label, row.source]).toEqual([screen.id, 'Mine', 'image']);
    expect(revalidatePath).toHaveBeenCalledWith('/', 'layout');
  });

  it('a .txt file -> 422', async () => {
    const { params } = await seed();
    const res = await uploadImage(formRequest({ file: new File(['hi'], 'a.txt') }), params);
    expect(res.status).toBe(422);
  });

  it('bytes that are not an image -> 422', async () => {
    const { params } = await seed();
    const res = await uploadImage(formRequest({ file: new File(['not a png'], 'a.png') }), params);
    expect(res.status).toBe(422);
    expect((await res.json()).code).toBe('image_invalid');
  });
});

describe('GET designs/[designId]/html (download)', () => {
  const ctx = (screenId: string, designId: string) => ({ params: Promise.resolve({ screenId, designId }) });

  async function seedHtmlDesign() {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { screenId: 'Ad CL/001' });
    const html = '<html><body>hi</body></html>';
    const sourceHash = createHash('sha256').update(html).digest('hex');
    await mkdir(path.join(uploads, screen.id, 'html'), { recursive: true });
    await writeFile(designHtmlPath(screen.id, sourceHash), html);
    const design = await createTestDesign(screen.id, { source: 'html' });
    await prisma.design.update({ where: { id: design.id }, data: { sourceHash } });
    return { project, screen, design, html };
  }

  it('attachment headers, screen code as the file name, exact body', async () => {
    const { screen, design, html } = await seedHtmlDesign();
    const res = await download(new Request('http://localhost/x'), ctx(screen.id, design.id));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="Ad_CL_001.html"');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    // Opened in place instead of saved, the author's HTML runs in an opaque origin, without scripts.
    expect(res.headers.get('content-security-policy')).toBe('sandbox');
    expect(await res.text()).toBe(html);
  });

  it('a reviewer may download', async () => {
    const { project, screen, design } = await seedHtmlDesign();
    const reviewer = await createTestUser({ role: 'reviewer', grantExisting: false });
    await grantProject(reviewer.id, project.id, ['reviewer']);
    session.current = actorFor(reviewer);
    expect((await download(new Request('http://localhost/x'), ctx(screen.id, design.id))).status).toBe(200);
  });

  it('no session -> 401; no project access -> 404', async () => {
    const { screen, design } = await seedHtmlDesign();
    session.current = null;
    expect((await download(new Request('http://localhost/x'), ctx(screen.id, design.id))).status).toBe(401);
    const stranger = await createTestUser({ role: 'editor', grantExisting: false });
    session.current = actorFor(stranger);
    expect((await download(new Request('http://localhost/x'), ctx(screen.id, design.id))).status).toBe(404);
  });

  it("another screen's design -> 404", async () => {
    const { project, design } = await seedHtmlDesign();
    const other = await createTestScreen(project.id, { screenId: 'Other_001' });
    expect((await download(new Request('http://localhost/x'), ctx(other.id, design.id))).status).toBe(404);
  });

  it('a design that is not html, or whose file is gone -> 404', async () => {
    const { screen, design } = await seedHtmlDesign();
    const figma = await createTestDesign(screen.id, { source: 'figma' });
    expect((await download(new Request('http://localhost/x'), ctx(screen.id, figma.id))).status).toBe(404);
    await rm(path.join(uploads, screen.id, 'html'), { recursive: true, force: true });
    expect((await download(new Request('http://localhost/x'), ctx(screen.id, design.id))).status).toBe(404);
  });
});
