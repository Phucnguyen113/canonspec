import { test, expect, chromium, type Browser, type BrowserContext } from '@playwright/test';
import { readFile, writeFile, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { unzipSync, strFromU8 } from 'fflate';
import type { SpecBundle } from '@screen-spec/shared';
import { renderExportHtml, type ExportNav } from '../render-html';
import { renderFlowHtml } from '../render-flow-html';
import { renderIndexHtml, type IndexLabels } from '../render-index-html';
import { assignScreenSlugs } from '../screen-slug';
import { createZipStream, type ZipEntry } from '../zip-stream';

// End-to-end over the bundle a project export actually produces: every pure piece composed the
// same way build-project-zip.ts composes them, written to a real zip, extracted to disk, and
// walked in a browser with the network cut. Everything below the Prisma line is covered here;
// the DB half is verified against real data (see this phase's implementation log).

const VIEWER_IIFE_PATH = path.join(process.cwd(), 'node_modules', '@screen-spec', 'viewer', 'dist', 'viewer.iife.js');

const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

const SCREENS = [
  { screenId: 'Ad_CL_001', name: 'Candidate list', status: 'approved', itemLabel: 'Full name' },
  { screenId: 'Ad_CL_002', name: 'Candidate profile', status: 'draft', itemLabel: 'Email' },
  { screenId: 'Ad_CL_003', name: 'Offer letter', status: 'review', itemLabel: 'Start date' },
];

const LABELS: IndexLabels = {
  heading: 'Screen list',
  exportedAt: 'Exported',
  screenCount: 'Screens',
  colScreenId: 'Screen ID',
  colName: 'Screen',
  colStatus: 'Status',
  colItems: 'Items',
  skippedHeading: 'Not exported',
  skippedNoDesign: 'No design yet',
  skippedBuildFailed: 'Export failed',
  emptyState: 'No screen could be exported.',
  offlineNote: 'Every file in this bundle opens offline.',
  overview: 'Project overview',
  actors: 'Actors',
  flows: 'Business flows',
  flowColCode: 'Code',
  flowColName: 'Flow',
  flowColPurpose: 'Purpose',
  flowColActors: 'Actors',
  flowColStatus: 'Status',
};

// FL-01 walks the first and the last screen with an off-screen step between them.
const FLOW_SCREENS = new Map([
  ['Ad_CL_001', 1],
  ['Ad_CL_003', 3],
]);

function makeBundle(name: string, itemLabel: string): SpecBundle {
  return {
    screen: { id: name, name, meta: {} },
    designs: [{ id: 'design-1', label: 'Main', imageUrl: TINY_PNG_DATA_URI, width: 400, height: 300, order: 0 }],
    sections: [{ id: 'section-1', code: 'S1', name: { vi: 'Phần 1', en: 'Section 1', ja: 'セクション1' }, order: 0 }],
    nodes: [
      {
        id: 'node-1',
        bbox: { x: 0.1, y: 0.1, w: 0.3, h: 0.1 },
        designId: 'design-1',
        zOrder: 0,
        badge: 1,
        itemType: 'Textbox',
        name: { vi: `${itemLabel} VI`, en: itemLabel, ja: `${itemLabel} JA` },
        sectionId: 'section-1',
      },
    ],
    specs: { 'node-1': { required: true, logic: { vi: 'Bắt buộc', en: 'Required', ja: '必須' } } },
    languages: [
      { code: 'vi', label: 'Tiếng Việt' },
      { code: 'en', label: 'English' },
      { code: 'ja', label: '日本語' },
    ],
    chrome: 'en',
    lang: 'en',
    mode: 'explore',
  };
}

async function buildBundleZip(viewerScript: string): Promise<Uint8Array> {
  const slugged = assignScreenSlugs(SCREENS);

  const entries: ZipEntry[] = slugged.map((screen, index) => {
    const prev = slugged[index - 1];
    const next = slugged[index + 1];
    const nav: ExportNav = {
      indexHref: '../index.html',
      indexLabel: 'Screen list',
      position: `Screen ${index + 1} / ${slugged.length}`,
      prev: prev ? { href: `./${prev.slug}.html`, label: prev.name } : undefined,
      next: next ? { href: `./${next.slug}.html`, label: next.name } : undefined,
      ...(FLOW_SCREENS.has(screen.slug)
        ? { flowsLabel: 'In flows', flows: [{ href: '../flows/FL-01.html', label: `FL-01 Hiring — ${FLOW_SCREENS.get(screen.slug)}/3` }] }
        : {}),
    };
    return {
      name: `screens/${screen.slug}.html`,
      content: renderExportHtml(makeBundle(screen.name, screen.itemLabel), viewerScript, nav),
    };
  });

  entries.push({
    name: 'flows/FL-01.html',
    content: renderFlowHtml({
      code: 'FL-01',
      name: 'Hiring',
      purposeHtml: '<p>Bring a candidate from list to offer.</p>',
      status: 'review',
      lang: 'en',
      labels: { stepN: 'Step {n}', external: 'No screen', broken: 'Screen deleted', backToIndex: 'Contents', purpose: 'Purpose' },
      steps: [
        { n: 1, kind: 'screen', actor: 'Recruiter', screenHref: '../screens/Ad_CL_001.html', screenLabel: 'Ad_CL_001 Candidate list', title: null, targetLabel: null, noteHtml: '' },
        { n: 2, kind: 'external', actor: null, screenHref: null, screenLabel: null, title: 'Interview call', targetLabel: null, noteHtml: '' },
        { n: 3, kind: 'screen', actor: 'Recruiter', screenHref: '../screens/Ad_CL_003.html', screenLabel: 'Ad_CL_003 Offer letter', title: null, targetLabel: null, noteHtml: '' },
      ],
    }),
  });

  entries.push({
    name: 'index.html',
    content: renderIndexHtml({
      projectName: 'Recruit Portal',
      exportedAt: '2026-08-28',
      lang: 'en',
      screens: slugged.map((s, i) => ({ slug: s.slug, screenId: s.screenId, name: s.name, status: s.status, itemCount: i + 1 })),
      skipped: [{ screenId: 'Ad_CL_009', name: 'Settings', reason: 'no-design' }],
      overview: { bodyHtml: '<p>A hiring portal.</p>', actors: [{ name: 'Recruiter', descriptionHtml: '' }] },
      flows: [{ slug: 'FL-01', code: 'FL-01', name: 'Hiring', purpose: 'Bring a candidate from list to offer.', actors: ['Recruiter'], status: 'review' }],
      labels: LABELS,
    }),
  });

  const stream = createZipStream(async function* () {
    for (const entry of entries) yield entry;
  });
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  const out = new Uint8Array(chunks.reduce((sum, c) => sum + c.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

test('an extracted project bundle browses offline, index to screens and back', async () => {
  const viewerScript = await readFile(VIEWER_IIFE_PATH, 'utf-8');
  const archive = unzipSync(await buildBundleZip(viewerScript));

  const dir = await mkdtemp(path.join(tmpdir(), 'export-project-'));
  await mkdir(path.join(dir, 'screens'));
  await mkdir(path.join(dir, 'flows'));
  for (const [name, bytes] of Object.entries(archive)) {
    await writeFile(path.join(dir, name), strFromU8(bytes), 'utf-8');
  }

  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();
    const context: BrowserContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const externalRequests: string[] = [];
    context.on('request', (request) => {
      const url = request.url();
      if (url.startsWith('http://') || url.startsWith('https://')) externalRequests.push(url);
    });
    await context.route(/^https?:\/\//, (route) => route.abort());

    const page = await context.newPage();
    await page.goto(pathToFileURL(path.join(dir, 'index.html')).href);

    // Index lists what was exported and, separately, what was not.
    await expect(page.getByRole('link', { name: 'Candidate list' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Offer letter' })).toBeVisible();
    await expect(page.getByText('Settings')).toBeVisible();
    await expect(page.getByText(LABELS.skippedNoDesign)).toBeVisible();

    // Index -> second screen.
    await page.getByRole('link', { name: 'Candidate profile' }).click();
    await expect(page).toHaveURL(/screens\/Ad_CL_002\.html$/);
    await expect(page.locator('.sv-root')).toBeVisible();
    await expect(page.getByRole('button', { name: /Email/ })).toBeVisible();

    // The viewer still works with the nav present: mode switch, then language switch in place.
    // Table mode is a spec-sheet list, not a <table>, so the row name is a `.sv-row-name`
    // paragraph rather than a `cell` role -- there is no table semantics to query.
    await page.getByRole('tab', { name: 'Table' }).click();
    await expect(page.locator('.sv-row-name', { hasText: 'Email' })).toBeVisible();
    await page.getByRole('button', { name: 'Switch to Tiếng Việt' }).click();
    await expect(page.locator('.sv-row-name', { hasText: 'Email VI' })).toBeVisible();

    // Next -> third screen, which is the last one and so offers no next link.
    await page.locator('.sv-export-nav-next').click();
    await expect(page).toHaveURL(/screens\/Ad_CL_003\.html$/);
    await expect(page.locator('.sv-export-nav-prev')).toBeVisible();
    await expect(page.locator('.sv-export-nav-next')).toHaveCount(0);

    // Back to the index, then into the first screen, which offers no previous link.
    await page.locator('.sv-export-nav-index').click();
    await expect(page).toHaveURL(/index\.html$/);
    await page.getByRole('link', { name: 'Candidate list' }).click();
    await expect(page.locator('.sv-export-nav-prev')).toHaveCount(0);
    await expect(page.locator('.sv-export-nav-next')).toBeVisible();

    // A screen that is a step of a flow says so, and links to the flow page; the flow page links
    // its screen steps back into screens/ and returns to the index.
    await page.getByRole('link', { name: 'FL-01 Hiring — 1/3' }).click();
    await expect(page).toHaveURL(/flows\/FL-01\.html$/);
    await expect(page.getByText('Interview call')).toBeVisible();
    await page.getByRole('link', { name: 'Ad_CL_003 Offer letter' }).click();
    await expect(page).toHaveURL(/screens\/Ad_CL_003\.html$/);
    await expect(page.locator('.sv-export-nav-flows a')).toHaveText('FL-01 Hiring — 3/3');
    await page.goBack();
    await page.getByRole('link', { name: /Contents/ }).click();
    await expect(page).toHaveURL(/index\.html$/);
    await expect(page.getByText('A hiring portal.')).toBeVisible();
    await page.getByRole('link', { name: 'Hiring' }).click();
    await expect(page).toHaveURL(/flows\/FL-01\.html$/);
    // Middle screen is in no flow: no flows block on its page.
    await page.goto(pathToFileURL(path.join(dir, 'screens', 'Ad_CL_002.html')).href);
    await expect(page.locator('.sv-root')).toBeVisible();
    await expect(page.locator('.sv-export-nav-flows')).toHaveCount(0);
    await page.goto(pathToFileURL(path.join(dir, 'screens', 'Ad_CL_001.html')).href);

    // The nav must not sit on top of the viewer's own toolbar, at wide and narrow widths alike
    // -- the language switch lives at that toolbar's right end.
    for (const width of [1440, 768]) {
      await page.setViewportSize({ width, height: 900 });
      const nav = await page.locator('.sv-export-nav').boundingBox();
      const toolbar = await page.locator('.sv-toolbar').boundingBox();
      expect(nav!.y + nav!.height, `nav overlaps the viewer toolbar at ${width}px`).toBeLessThanOrEqual(toolbar!.y);
    }

    expect(externalRequests).toEqual([]);
  } finally {
    await browser?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
