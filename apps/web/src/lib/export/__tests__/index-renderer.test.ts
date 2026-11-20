import { test, expect, chromium } from '@playwright/test';
import { writeFile, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { toScreenSlug, assignScreenSlugs, screenExportFilename } from '../screen-slug';
import { renderIndexHtml, type IndexModel } from '../render-index-html';

test.describe('toScreenSlug', () => {
  test('keeps filename-safe business ids untouched', () => {
    expect(toScreenSlug('Ad_CL_001')).toBe('Ad_CL_001');
    expect(toScreenSlug('screen-01.v2')).toBe('screen-01.v2');
  });

  test('replaces everything a filesystem or zip reader could misread', () => {
    expect(toScreenSlug('Ad/CL 001')).toBe('Ad_CL_001');
    expect(toScreenSlug('màn hình')).toBe('m_n_h_nh');
    const traversal = toScreenSlug('../../etc/passwd');
    expect(traversal).not.toContain('/');
    expect(traversal).not.toContain('..');
  });

  test('never returns a name that is empty, hidden, or a directory reference', () => {
    expect(toScreenSlug('')).toBe('screen');
    expect(toScreenSlug('画面')).toBe('screen');
    expect(toScreenSlug('.')).toBe('screen');
    expect(toScreenSlug('..')).toBe('screen');
    expect(toScreenSlug('.hidden')).not.toMatch(/^\./);
  });

  test('bounds the length so the extracted filename stays under filesystem limits', () => {
    // 255 bytes is the per-name limit on ext4/APFS, and '.html' plus a '-2' collision suffix
    // is appended after this.
    const slug = toScreenSlug('A'.repeat(400));
    expect(slug.length).toBe(120);
  });
});

test.describe('assignScreenSlugs', () => {
  test('suffixes collisions in input order', () => {
    const out = assignScreenSlugs([{ screenId: 'A/1' }, { screenId: 'A_1' }, { screenId: 'A 1' }]);
    expect(out.map((s) => s.slug)).toEqual(['A_1', 'A_1-2', 'A_1-3']);
  });

  test('treats case-only differences as collisions', () => {
    // Extracting on macOS or Windows lands both files in one case-insensitive directory,
    // where 'a_1.html' would silently overwrite 'A_1.html'.
    const out = assignScreenSlugs([{ screenId: 'A_1' }, { screenId: 'a_1' }]);
    expect(out.map((s) => s.slug)).toEqual(['A_1', 'a_1-2']);
  });

  test('leaves distinct ids alone', () => {
    const out = assignScreenSlugs([{ screenId: 'Ad_CL_001' }, { screenId: 'Ad_CL_002' }]);
    expect(out.map((s) => s.slug)).toEqual(['Ad_CL_001', 'Ad_CL_002']);
  });
});

test.describe('screenExportFilename', () => {
  test('names the file after the screen code', () => {
    expect(screenExportFilename('Ad_CL_001')).toBe('Ad_CL_001.html');
  });
  test('reuses the slug rules for hostile input', () => {
    expect(screenExportFilename('../../etc/passwd')).toBe('etc_passwd.html');
  });
});

const LABELS: IndexModel['labels'] = {
  heading: 'Screen specifications',
  exportedAt: 'Exported',
  screenCount: 'Screens',
  colScreenId: 'ID',
  colName: 'Screen',
  colStatus: 'Status',
  colItems: 'Items',
  skippedHeading: 'Not exported',
  skippedBuildFailed: 'Export failed',
  emptyState: 'No screen in this project can be exported yet.',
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

function makeModel(overrides: Partial<IndexModel> = {}): IndexModel {
  return {
    projectName: 'Recruit Portal',
    exportedAt: '2026-08-28',
    lang: 'en',
    screens: [
      { slug: 'Ad_CL_001', screenId: 'Ad_CL_001', name: 'Login', status: 'approved', itemCount: 12 },
      { slug: 'Ad_CL_002', screenId: 'Ad_CL_002', name: 'Candidate profile', status: 'draft', itemCount: 31 },
    ],
    skipped: [],
    overview: null,
    flows: [],
    labels: LABELS,
    ...overrides,
  };
}

test.describe('renderIndexHtml', () => {
  test('lists every exported screen with a working relative link', () => {
    const html = renderIndexHtml(makeModel());

    expect(html).toContain('href="./screens/Ad_CL_001.html"');
    expect(html).toContain('href="./screens/Ad_CL_002.html"');
    expect(html).toContain('Candidate profile');
    expect(html).toContain('Recruit Portal');
    expect(html).toContain('2026-08-28');
    expect(html).toContain('>12<');
    expect(html).toContain('<html lang="en">');
    // No skipped section when nothing was skipped -- an empty "Not exported" heading reads
    // as a defect to whoever opens the bundle.
    expect(html).not.toContain(LABELS.skippedHeading);
  });

  test('index row shows the CR code tag and escapes it', () => {
    const base = makeModel();
    const html = renderIndexHtml(makeModel({ screens: [{ ...base.screens[0], changeRequest: 'CR-<7>' }, ...base.screens.slice(1)] }));
    expect(html).toContain('<span class="tag cr">CR-&lt;7&gt;</span>');
    expect(renderIndexHtml(base)).not.toContain('tag cr');
  });

  test('reports skipped screens with their reason and no link', () => {
    const html = renderIndexHtml(
      makeModel({
        skipped: [
          { screenId: 'Ad_CL_003', name: 'Offer letter', reason: 'build-failed' },
          { screenId: 'Ad_CL_004', name: 'Settings', reason: 'build-failed' },
        ],
      }),
    );

    expect(html).toContain(LABELS.skippedHeading);
    expect(html).toContain('Offer letter');
    expect(html).toContain('Settings');
    expect(html).toContain(LABELS.skippedBuildFailed);
    expect(html).not.toContain('href="./screens/Ad_CL_003.html"');
  });

  test('renders a valid page when nothing could be exported', () => {
    const html = renderIndexHtml(makeModel({ screens: [], skipped: [{ screenId: 'X', name: 'X', reason: 'build-failed' }] }));

    expect(html).toContain('<!doctype html>');
    expect(html).toContain(LABELS.emptyState);
    expect(html).not.toContain('href="./screens/');
  });

  test('escapes project and screen names taken from user input', () => {
    const html = renderIndexHtml(
      makeModel({
        projectName: '"><script>alert(1)</script>',
        screens: [{ slug: 'a', screenId: 'A&B', name: '<img src=x onerror=alert(1)>', status: 'draft', itemCount: 0 }],
      }),
    );

    expect(html).not.toContain('<script>alert(1)');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;alert(1)');
    expect(html).toContain('A&amp;B');
  });

  test('never emits an external request', () => {
    const html = renderIndexHtml(makeModel());
    // Cheap static guard; the browser test below is the real proof.
    expect(html).not.toMatch(/(?:src|href)="https?:\/\//);
  });
});

test('index links resolve to the real screen files in a browser, offline', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'export-index-'));
  await mkdir(path.join(dir, 'screens'));
  await writeFile(path.join(dir, 'index.html'), renderIndexHtml(makeModel()), 'utf-8');
  for (const slug of ['Ad_CL_001', 'Ad_CL_002']) {
    await writeFile(path.join(dir, 'screens', `${slug}.html`), `<!doctype html><title>${slug}</title><p id="who">${slug}</p>`, 'utf-8');
  }

  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    const externalRequests: string[] = [];
    context.on('request', (request) => {
      const url = request.url();
      if (url.startsWith('http://') || url.startsWith('https://')) externalRequests.push(url);
    });
    await context.route(/^https?:\/\//, (route) => route.abort());

    const page = await context.newPage();
    await page.goto(pathToFileURL(path.join(dir, 'index.html')).href);
    await expect(page.getByRole('link', { name: /Candidate profile/ })).toBeVisible();

    await page.getByRole('link', { name: /Candidate profile/ }).click();
    await expect(page.locator('#who')).toHaveText('Ad_CL_002');

    expect(externalRequests).toEqual([]);
  } finally {
    await browser.close();
    await rm(dir, { recursive: true, force: true });
  }
});
