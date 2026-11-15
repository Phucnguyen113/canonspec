// createDesignsFromHtml with a fake renderer (the real one is in tests/render/create.test.ts):
// section choice, labels, all-or-nothing writes, the stored HTML source file and its cleanup
// when the last design pointing at it is deleted.
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HtmlRawElement, HtmlRect } from '@screen-spec/shared';

const actorRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  requireSession: async () => actorRef.current!,
  getOptionalSession: async () => actorRef.current,
}));

const { prisma } = await import('@/lib/prisma');
const { createDesignsFromHtml, logHtmlRejection, IngestError } = await import('@/lib/design-ingest');
const { HTML_DEVICE_SCALE, HTML_LABEL_MAX } = await import('@/lib/design-ingest/html/limits');
const { ScreenLockedError } = await import('@/lib/screen-editable');
const { deleteDesign } = await import('@/lib/actions/designs');
const { actorFor, createTestDesign, createTestNode, createTestProject, createTestScreen, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

type RenderFn = NonNullable<NonNullable<Parameters<typeof createDesignsFromHtml>[1]>['render']>;
type Request = Parameters<RenderFn>[1][number];

let uploads: string;

beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-ingest-html-'));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});
beforeEach(async () => {
  await resetUnitTestDb();
  actorRef.current = actorFor(await createTestUser({ role: 'admin' }));
});

const THREE_SECTIONS = Buffer.from(`<!doctype html>
<html><head><meta charset="utf-8"><title>Shop</title></head>
<body>
  <section data-design="Home"><button>Buy</button><p>Welcome</p></section>
  <section data-design="Cart"><p>Your cart</p></section>
  <section data-design="  "><button>Pay</button><p>Total</p></section>
</body></html>
`);
const NO_SECTIONS = Buffer.from('<!doctype html><html><head><meta charset="utf-8"></head><body><p>Hello</p></body></html>');
const ui = () => ({ userId: actorRef.current!.id, via: 'ui' as const });
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function element(pathText: string, tag: string, rect: HtmlRect, directText = ''): HtmlRawElement {
  return {
    path: pathText,
    tag,
    role: null,
    inputType: null,
    hasHref: false,
    directText,
    fullText: directText,
    placeholder: null,
    value: null,
    specId: null,
    ariaLabel: null,
    specName: null,
    specType: null,
    rect,
    visible: true,
    ignored: false,
    docOrder: Number(pathText.split('.').pop()),
  };
}

const SECTION_HEIGHT = 300;

interface FakeOptions {
  /** Elements per section (default: a button and a text). */
  elements?: (request: Request, rect: HtmlRect) => HtmlRawElement[];
  /** Device pixels the PNG is off by. */
  pngSkew?: number;
  before?: () => Promise<void>;
  throws?: (requests: readonly Request[]) => Error | null;
  warnings?: string[];
}

/** A stand-in for renderHtmlSections: one PNG of rect × HTML_DEVICE_SCALE per request. */
function fakeRender(options: FakeOptions = {}) {
  const calls: { html: string; requests: Request[] }[] = [];
  const render: RenderFn = async (html, requests, opts) => {
    calls.push({ html, requests: [...requests] });
    await options.before?.();
    const error = options.throws?.(requests);
    if (error) throw error;
    for (const message of options.warnings ?? []) opts?.onWarning?.(message);
    const sections = await Promise.all(
      requests.map(async (request, at) => {
        const rect: HtmlRect = { x: 0, y: at * SECTION_HEIGHT, w: request.width, h: SECTION_HEIGHT };
        const png = await sharp({
          create: { width: rect.w * HTML_DEVICE_SCALE + (options.pngSkew ?? 0), height: rect.h * HTML_DEVICE_SCALE, channels: 3, background: '#fff' },
        })
          .png()
          .toBuffer();
        const elements = options.elements?.(request, rect) ?? [
          element('0', 'button', { x: 10, y: rect.y + 10, w: 120, h: 40 }, 'Go'),
          element('1', 'p', { x: 10, y: rect.y + 80, w: 200, h: 20 }, 'Text'),
        ];
        return { index: request.index, label: request.label, png, rect, elements };
      }),
    );
    // Arrives after the render settled: must not show up in the result.
    setTimeout(() => opts?.onWarning?.('late warning'), 0);
    return sections;
  };
  return { render, calls };
}

async function setup(status = 'draft') {
  const project = await createTestProject();
  const screen = await createTestScreen(project.id, { status });
  return { project, screen, target: { kind: 'existing' as const, screenId: screen.id } };
}

const filesIn = async (dir: string): Promise<string[]> => {
  const entries = await readdir(path.join(uploads, dir), { withFileTypes: true }).catch(() => []);
  const out: string[] = [];
  for (const e of entries) {
    if (e.isDirectory()) out.push(...(await filesIn(path.join(dir, e.name))).map((f) => `${e.name}/${f}`));
    else out.push(e.name);
  }
  return out.sort();
};

/** The image files of the screen's design revisions, as filesIn names them. */
const revisionFiles = async (screenId: string) =>
  (await prisma.designRevision.findMany({ where: { screenId }, select: { id: true } })).map((r) => `rev/${r.id}.png`);

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected a rejection');
}

async function expectNothingCreated(screenId: string) {
  expect(await prisma.design.count({ where: { screenId } })).toBe(0);
  expect(await filesIn(screenId)).toEqual([]);
}

describe('createDesignsFromHtml', () => {
  it('creates one html design per chosen section, all sharing the source hash', async () => {
    const { screen, target } = await setup();
    const { render, calls } = fakeRender({ warnings: ['Could not load https://cdn.jsdelivr.net/x.css: timeout'] });

    const result = await createDesignsFromHtml({ actor: ui(), target, html: THREE_SECTIONS, fileName: 'shop.html', width: 390, sectionIndexes: [2, 0] }, { render });

    // The renderer gets the decoded file as analyzeHtml saw it, and the chosen sections in file order.
    expect(calls).toHaveLength(1);
    expect(calls[0].html).toBe(THREE_SECTIONS.toString('utf8'));
    expect(calls[0].requests).toEqual([
      { index: 0, label: 'Home', width: 390 },
      { index: 2, label: 'Design 3', width: 390 },
    ]);

    expect(result.screenId).toBe(screen.id);
    expect(result.designs.map((d) => [d.label, d.width, d.height, d.candidateCount])).toEqual([
      ['Home', 780, 600, 2],
      ['Design 3', 780, 600, 2],
    ]);
    expect(result.warnings).toContain('Could not load https://cdn.jsdelivr.net/x.css: timeout');
    expect(result.warnings).not.toContain('late warning');

    const designs = await prisma.design.findMany({
      where: { screenId: screen.id },
      orderBy: { order: 'asc' },
      include: { figmaSnapshot: { include: { candidates: true } } },
    });
    expect(designs.map((d) => d.id)).toEqual(result.designs.map((d) => d.id));
    expect(designs.map((d) => d.order)).toEqual([0, 1]);
    for (const d of designs) {
      expect(d).toMatchObject({ source: 'html', sourceHash: sha256(THREE_SECTIONS), figmaFileKey: null, figmaNodeId: null, width: 780, height: 600 });
      expect(d.figmaSnapshot).toMatchObject({ fileKey: null, frameNodeId: null });
      expect(d.figmaSnapshot!.candidates.map((c) => c.figmaNodeId).sort()).toEqual(['html:0', 'html:1']);
    }

    expect(await filesIn(screen.id)).toEqual(
      [...designs.map((d) => `${d.id}.png`), `html/${sha256(THREE_SECTIONS)}.html`, ...(await revisionFiles(screen.id))].sort(),
    );
    const pngMeta = await sharp(path.join(uploads, screen.id, `${designs[0].id}.png`)).metadata();
    expect([pngMeta.format, pngMeta.width, pngMeta.height]).toEqual(['png', 780, 600]);
  });

  it('creates every section when none are chosen, after the screen’s existing designs', async () => {
    const { screen, target } = await setup();
    const { render } = fakeRender();
    await createDesignsFromHtml({ actor: ui(), target, html: NO_SECTIONS, fileName: null, width: 390, sectionIndexes: null }, { render });

    const result = await createDesignsFromHtml({ actor: ui(), target, html: THREE_SECTIONS, fileName: null, width: 390, sectionIndexes: null }, { render });

    expect(result.designs.map((d) => d.label)).toEqual(['Home', 'Cart', 'Design 3']);
    const orders = await prisma.design.findMany({ where: { screenId: screen.id }, orderBy: { order: 'asc' }, select: { label: true, order: true } });
    expect(orders).toEqual([
      { label: 'HTML design', order: 0 },
      { label: 'Home', order: 1 },
      { label: 'Cart', order: 2 },
      { label: 'Design 3', order: 3 },
    ]);
  });

  it('uses the section’s own data-width over the form width', async () => {
    const { target } = await setup();
    const { render, calls } = fakeRender();
    const html = Buffer.from('<!doctype html><body><section data-design="Phone" data-width="390"><p>a</p></section><section data-design="Desk"><p>b</p></section></body>');

    const result = await createDesignsFromHtml({ actor: ui(), target, html, fileName: null, width: 1024, sectionIndexes: null }, { render });

    expect(calls[0].requests.map((r) => r.width)).toEqual([390, 1024]);
    expect(result.designs.map((d) => d.width)).toEqual([780, 2048]);
  });

  describe('whole page (no [data-design])', () => {
    it('renders the page as one design labelled by its title', async () => {
      const { target } = await setup();
      const { render, calls } = fakeRender();
      const html = Buffer.from('<!doctype html><html><head><title> Landing page </title></head><body><p>Hi</p></body></html>');

      const result = await createDesignsFromHtml({ actor: ui(), target, html, fileName: 'x.html', width: 390, sectionIndexes: [0] }, { render });

      expect(calls[0].requests).toEqual([{ index: null, label: 'Landing page', width: 390 }]);
      expect(result.designs.map((d) => d.label)).toEqual(['Landing page']);
    });

    it('falls back to the file name without its extension, then to "HTML design"', async () => {
      const { target } = await setup();
      const { render } = fakeRender();

      const named = await createDesignsFromHtml({ actor: ui(), target, html: NO_SECTIONS, fileName: 'checkout-v2.html', width: 390, sectionIndexes: null }, { render });
      const unnamed = await createDesignsFromHtml({ actor: ui(), target, html: NO_SECTIONS, fileName: '  ', width: 390, sectionIndexes: null }, { render });

      expect(named.designs[0].label).toBe('checkout-v2');
      expect(unnamed.designs[0].label).toBe('HTML design');
    });
  });

  it(`stores and returns the label capped at ${HTML_LABEL_MAX} characters, and renders with the exact one`, async () => {
    const { screen, target } = await setup();
    const { render, calls } = fakeRender({ elements: () => [] });
    const long = 'Checkout '.repeat(40).trim();
    const html = Buffer.from(`<!doctype html><body><section data-design="${long}"><p>a</p></section></body>`);

    const result = await createDesignsFromHtml({ actor: ui(), target, html, fileName: null, width: 390, sectionIndexes: null }, { render });

    const capped = long.slice(0, HTML_LABEL_MAX);
    expect(calls[0].requests[0].label).toBe(long);
    expect(result.designs[0].label).toBe(capped);
    expect((await prisma.design.findFirstOrThrow({ where: { screenId: screen.id } })).label).toBe(capped);
    for (const w of result.warnings) expect(w).not.toContain(long);
  });

  it('caps a whole-page label taken from a long file name', async () => {
    const { target } = await setup();
    const result = await createDesignsFromHtml(
      { actor: ui(), target, html: NO_SECTIONS, fileName: `${'n'.repeat(HTML_LABEL_MAX + 20)}.html`, width: 390, sectionIndexes: null },
      fakeRender(),
    );
    expect(result.designs[0].label).toBe('n'.repeat(HTML_LABEL_MAX));
  });

  it('creates a design with an empty snapshot when nothing is suggested, with a warning', async () => {
    const { screen, target } = await setup();
    const { render } = fakeRender({ elements: () => [] });

    const result = await createDesignsFromHtml({ actor: ui(), target, html: THREE_SECTIONS, fileName: null, width: 390, sectionIndexes: [1] }, { render });

    expect(result.designs).toMatchObject([{ label: 'Cart', candidateCount: 0 }]);
    expect(result.warnings.some((w) => w.includes('Cart') && w.includes('anchor by dragging a box'))).toBe(true);
    const design = await prisma.design.findFirstOrThrow({ where: { screenId: screen.id }, include: { figmaSnapshot: { include: { candidates: true } } } });
    expect(design.figmaSnapshot).not.toBeNull();
    expect(design.figmaSnapshot!.candidates).toEqual([]);
  });

  it('reports unknown data-spec-type values and analysis warnings', async () => {
    const { target } = await setup();
    const { render } = fakeRender({
      elements: (_, rect) => [{ ...element('0', 'div', { x: 0, y: rect.y, w: 50, h: 50 }, 'x'), specType: 'Widget' }],
    });
    const html = Buffer.from('<!doctype html><body><section data-design="A"><p>a</p></section><section data-design="A"><p>b</p></section></body>');

    const result = await createDesignsFromHtml({ actor: ui(), target, html, fileName: null, width: 390, sectionIndexes: [0] }, { render });

    expect(result.warnings.some((w) => w.includes('2 sections share the label "A"'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('"Widget"'))).toBe(true);
  });

  describe('data-spec-id warnings', () => {
    const html = Buffer.from('<!doctype html><body><section data-design="A"><p>a</p></section></body>');
    const withId = (pathText: string, specId: string, visible: boolean, y: number): HtmlRawElement => ({
      ...element(pathText, 'button', { x: 0, y, w: 50, h: 20 }, 'x'),
      specId,
      visible,
    });
    async function warningsFor(make: (rect: HtmlRect) => HtmlRawElement[]): Promise<string[]> {
      const { target } = await setup();
      const { render } = fakeRender({ elements: (_, rect) => make(rect) });
      const result = await createDesignsFromHtml({ actor: ui(), target, html, fileName: null, width: 390, sectionIndexes: [0] }, { render });
      return result.warnings.filter((w) => w.includes('data-spec-id'));
    }

    it('says nothing about an id dropped as hidden when a later copy was kept', async () => {
      const warnings = await warningsFor((r) => [withId('0', 'k', false, r.y), withId('1', 'k', true, r.y + 30)]);
      expect(warnings).toEqual([]);
    });

    it('warns once for an id dropped twice and never kept', async () => {
      const warnings = await warningsFor((r) => [withId('0', 'h', false, r.y), withId('1', 'h', false, r.y + 30)]);
      expect(warnings).toEqual(['Section "A": data-spec-id "h" was not extracted (hidden).']);
    });

    it('warns about a duplicate id, the first being used', async () => {
      const warnings = await warningsFor((r) => [withId('0', 'd', true, r.y), withId('1', 'd', true, r.y + 30)]);
      expect(warnings).toEqual(['Section "A": data-spec-id "d" appears more than once after scripts ran; the first is used.']);
    });
  });

  describe('auto-anchor from data-spec-id', () => {
    const html = Buffer.from('<!doctype html><body><section data-design="A"><p>a</p></section></body>');
    const withId = (pathText: string, specId: string, y: number): HtmlRawElement => ({
      ...element(pathText, 'button', { x: 10, y, w: 50, h: 20 }, 'Pay now'),
      specId,
    });
    async function run(screenId: string, ids: string[]) {
      const { render } = fakeRender({ elements: (_, rect) => ids.map((id, i) => withId(String(i), id, rect.y + 10 + i * 30)) });
      return createDesignsFromHtml(
        { actor: ui(), target: { kind: 'existing', screenId }, html, fileName: null, width: 390, sectionIndexes: [0] },
        { render },
      );
    }

    it('anchors suggested and returns newFingerprint', async () => {
      const { screen } = await setup();
      const node = await createTestNode(screen.id);
      const r = await run(screen.id, [node.id]);
      const design = r.designs[0];
      expect(r.anchoring.anchored).toEqual([{ nodeId: node.id, designId: design.id }]);
      expect(r.anchoring.skipped).toEqual([]);
      expect(r.newFingerprint).toEqual(expect.any(String));
      const row = await prisma.node.findUniqueOrThrow({ where: { id: node.id } });
      expect(row).toMatchObject({ designId: design.id, anchorStatus: 'suggested', figmaNodeId: `html:node:${node.id}`, textContent: 'Pay now' });
      expect(row.figmaName).toEqual(expect.any(String));
      expect(row.zOrder).toEqual(expect.any(Number));
      expect(row.bbox).toMatchObject({ x: expect.any(Number), w: expect.any(Number) });
    });

    it('skips an item already anchored elsewhere', async () => {
      const { screen } = await setup();
      const other = await createTestDesign(screen.id);
      const node = await createTestNode(screen.id, { designId: other.id, bbox: { x: 0, y: 0, w: 0.1, h: 0.1 }, anchorStatus: 'confirmed' });
      const r = await run(screen.id, [node.id]);
      expect(r.anchoring.skipped).toEqual([{ nodeId: node.id, reason: 'already_anchored' }]);
      expect((await prisma.node.findUniqueOrThrow({ where: { id: node.id } })).designId).toBe(other.id);
    });

    it('skips a screen-scope item', async () => {
      const { screen } = await setup();
      const node = await createTestNode(screen.id, { specScope: 'screen' });
      const r = await run(screen.id, [node.id]);
      expect(r.anchoring.skipped).toEqual([{ nodeId: node.id, reason: 'screen_scope' }]);
    });

    it('treats an id from another screen, or unknown, as not_on_screen', async () => {
      const { project, screen } = await setup();
      const otherScreen = await createTestScreen(project.id, { screenId: 'OTHER' });
      const foreign = await createTestNode(otherScreen.id);
      const r = await run(screen.id, [foreign.id, 'no-such-id']);
      expect(r.anchoring.anchored).toEqual([]);
      expect(r.anchoring.skipped).toEqual([
        { nodeId: foreign.id, reason: 'not_on_screen' },
        { nodeId: 'no-such-id', reason: 'not_on_screen' },
      ]);
      expect((await prisma.node.findUniqueOrThrow({ where: { id: foreign.id } })).designId).toBeNull();
    });
  });

  describe('refusals: nothing rendered, nothing written', () => {
    it('a static-scan violation is html_rejected with the reasons', async () => {
      const { screen, target } = await setup();
      const { render, calls } = fakeRender();
      const html = Buffer.from('<!doctype html><body><section data-design="A"><script src="https://evil.example/x.js"></script><p>a</p></section></body>');

      const error = await rejection(createDesignsFromHtml({ actor: ui(), target, html, fileName: null, width: 390, sectionIndexes: null }, { render }));

      expect(error).toBeInstanceOf(IngestError);
      expect(error).toMatchObject({ code: 'html_rejected' });
      expect((error as InstanceType<typeof IngestError>).details?.some((d) => d.includes('evil.example'))).toBe(true);
      expect(calls).toHaveLength(0);
      await expectNothingCreated(screen.id);
    });

    it('an approved screen is refused before rendering', async () => {
      const { screen, target } = await setup('approved');
      const { render, calls } = fakeRender();

      const error = await rejection(createDesignsFromHtml({ actor: ui(), target, html: THREE_SECTIONS, fileName: null, width: 390, sectionIndexes: null }, { render }));

      expect(error).toBeInstanceOf(ScreenLockedError);
      expect(calls).toHaveLength(0);
      await expectNothingCreated(screen.id);
    });

    it.each([
      ['an index that does not exist', [0, 3]],
      ['no section at all', []],
      ['a negative index', [-1]],
    ])('sectionIndexes with %s', async (_, sectionIndexes) => {
      const { screen, target } = await setup();
      const { render, calls } = fakeRender();

      const error = await rejection(createDesignsFromHtml({ actor: ui(), target, html: THREE_SECTIONS, fileName: null, width: 390, sectionIndexes }, { render }));

      expect(error).toMatchObject({ code: 'html_rejected' });
      expect(calls).toHaveLength(0);
      await expectNothingCreated(screen.id);
    });

    it.each([319, 2561, 390.5, Number.NaN])('width %s', async (width) => {
      const { screen, target } = await setup();
      const { render, calls } = fakeRender();

      const error = await rejection(createDesignsFromHtml({ actor: ui(), target, html: THREE_SECTIONS, fileName: null, width, sectionIndexes: null }, { render }));

      expect(error).toMatchObject({ code: 'html_rejected' });
      expect(calls).toHaveLength(0);
      await expectNothingCreated(screen.id);
    });
  });

  describe('all or nothing', () => {
    it('a render failure at the second section creates nothing', async () => {
      const { screen, target } = await setup();
      const { render, calls } = fakeRender({
        throws: (requests) => new IngestError('section_empty', `Section "${requests[1].label}" renders to nothing.`, [requests[1].label]),
      });

      const error = await rejection(createDesignsFromHtml({ actor: ui(), target, html: THREE_SECTIONS, fileName: null, width: 390, sectionIndexes: null }, { render }));

      expect(error).toMatchObject({ code: 'section_empty', details: ['Cart'] });
      expect(calls).toHaveLength(1);
      await expectNothingCreated(screen.id);
    });

    it('a screenshot whose size does not match its box is html_rejected', async () => {
      const { screen, target } = await setup();
      const { render } = fakeRender({ pngSkew: 3 });

      const error = await rejection(createDesignsFromHtml({ actor: ui(), target, html: THREE_SECTIONS, fileName: null, width: 390, sectionIndexes: null }, { render }));

      expect(error).toMatchObject({ code: 'html_rejected' });
      await expectNothingCreated(screen.id);
    });

    it('tolerates a screenshot off by up to 2 device pixels', async () => {
      const { target } = await setup();
      const { render } = fakeRender({ pngSkew: 2 });

      const result = await createDesignsFromHtml({ actor: ui(), target, html: THREE_SECTIONS, fileName: null, width: 390, sectionIndexes: [0] }, { render });

      expect(result.designs[0].width).toBe(782);
    });

    it('a transaction failure removes the PNGs and the HTML file it wrote', async () => {
      const { screen, target } = await setup();
      // The screen gets approved while the render runs: the pre-check passed, the in-transaction one refuses.
      const { render } = fakeRender({ before: () => prisma.screen.update({ where: { id: screen.id }, data: { status: 'approved' } }).then(() => {}) });

      const error = await rejection(createDesignsFromHtml({ actor: ui(), target, html: THREE_SECTIONS, fileName: null, width: 390, sectionIndexes: null }, { render }));

      expect(error).toBeInstanceOf(ScreenLockedError);
      await expectNothingCreated(screen.id);
    });

    it('a transaction failure keeps an HTML file that other designs already use', async () => {
      const { screen, target } = await setup();
      const first = await createDesignsFromHtml({ actor: ui(), target, html: THREE_SECTIONS, fileName: null, width: 390, sectionIndexes: [0] }, fakeRender());
      const { render } = fakeRender({ before: () => prisma.screen.update({ where: { id: screen.id }, data: { status: 'approved' } }).then(() => {}) });

      await rejection(createDesignsFromHtml({ actor: ui(), target, html: THREE_SECTIONS, fileName: null, width: 390, sectionIndexes: null }, { render }));

      expect(await filesIn(screen.id)).toEqual(
        [`${first.designs[0].id}.png`, `html/${sha256(THREE_SECTIONS)}.html`, ...(await revisionFiles(screen.id))].sort(),
      );
      expect(await revisionFiles(screen.id)).toHaveLength(1);
    });
  });

  it('a new screen target creates the screen with its designs', async () => {
    const { project } = await setup();
    const { render } = fakeRender();

    const result = await createDesignsFromHtml(
      { actor: ui(), target: { kind: 'new', projectId: project.id, code: 'NEW-1', name: 'New' }, html: THREE_SECTIONS, fileName: null, width: 390, sectionIndexes: [1] },
      { render },
    );

    const screen = await prisma.screen.findUniqueOrThrow({ where: { id: result.screenId }, include: { designs: true } });
    expect(screen).toMatchObject({ screenId: 'NEW-1', projectId: project.id });
    expect(screen.designs.map((d) => d.label)).toEqual(['Cart']);
  });
});

describe('the stored HTML source', () => {
  it('is stored once per content and removed with the last design that points at it', async () => {
    const { screen, target } = await setup();
    const input = { actor: ui(), target, html: THREE_SECTIONS, fileName: null, width: 390, sectionIndexes: [0, 1] };
    const htmlFile = `html/${sha256(THREE_SECTIONS)}.html`;
    const htmlFiles = async () => (await filesIn(screen.id)).filter((f) => f.startsWith('html/'));

    const first = await createDesignsFromHtml(input, fakeRender());
    const second = await createDesignsFromHtml(input, fakeRender());
    expect(await prisma.design.count({ where: { screenId: screen.id } })).toBe(4);
    // Revisions referencing the file keep it too (tests/unit/design-revisions); this is about designs.
    await prisma.designRevision.deleteMany({ where: { screenId: screen.id } });
    expect(await htmlFiles()).toEqual([htmlFile]);

    const ids = [...first.designs, ...second.designs].map((d) => d.id);
    for (const id of ids.slice(0, 3)) {
      expect(await deleteDesign(id)).toMatchObject({ success: true });
      expect(await htmlFiles()).toEqual([htmlFile]);
    }
    expect(await deleteDesign(ids[3])).toMatchObject({ success: true });
    expect(await htmlFiles()).toEqual([]);
    // Revision images are not deleteDesign's business here (tests/unit/design-revisions).
    expect((await filesIn(screen.id)).filter((f) => !f.startsWith('rev/'))).toEqual([]);
  });

  it('counts only the designs of the same screen', async () => {
    const a = await setup();
    const b = await setup();
    const one = await createDesignsFromHtml({ actor: ui(), target: a.target, html: THREE_SECTIONS, fileName: null, width: 390, sectionIndexes: [0] }, fakeRender());
    await createDesignsFromHtml({ actor: ui(), target: b.target, html: THREE_SECTIONS, fileName: null, width: 390, sectionIndexes: [0] }, fakeRender());
    await prisma.designRevision.deleteMany({ where: { screenId: a.screen.id } });

    expect(await deleteDesign(one.designs[0].id)).toMatchObject({ success: true });

    expect((await filesIn(a.screen.id)).filter((f) => !f.startsWith('rev/'))).toEqual([]);
    expect((await filesIn(b.screen.id)).filter((f) => f.startsWith('html/'))).toEqual([`html/${sha256(THREE_SECTIONS)}.html`]);
  });
});

describe('logHtmlRejection', () => {
  it('writes one JSON line tagged [html-design] rejected', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      logHtmlRejection({ userId: 'u1', projectId: 'p1', screenId: null, via: 'mcp', reasons: ['request to https://evil.example/: host not allowed'] });
      expect(warn).toHaveBeenCalledTimes(1);
      const [tag, line] = warn.mock.calls[0];
      expect(tag).toBe('[html-design] rejected');
      expect(JSON.parse(line as string)).toMatchObject({
        userId: 'u1',
        projectId: 'p1',
        screenId: null,
        via: 'mcp',
        reasons: ['request to https://evil.example/: host not allowed'],
      });
    } finally {
      warn.mockRestore();
    }
  });
});
