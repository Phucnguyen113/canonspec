import { test, expect, chromium } from '@playwright/test';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { SpecBundle } from '@canonspec/shared';
import { renderExportHtml, type ExportAcSection, type ExportNav } from '../render-html';

// Same cwd-relative lookup as build-html.ts's VIEWER_IIFE_PATH / self-contained.test.ts --
// see that file's header for why it is duplicated rather than imported.
const VIEWER_IIFE_PATH = path.join(process.cwd(), 'node_modules', '@canonspec', 'viewer', 'dist', 'viewer.iife.js');

const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function makeBundle(overrides: Partial<SpecBundle> = {}): SpecBundle {
  return {
    screen: { id: 'nav-screen', name: 'Nav Fixture', meta: {} },
    designs: [{ id: 'design-1', label: 'Main', imageUrl: TINY_PNG_DATA_URI, width: 400, height: 300, order: 0 }],
    sections: [{ id: 'section-1', code: 'S1', name: { vi: 'Phần 1', en: 'Section 1', ja: 'セクション1' }, order: 0 }],
    nodes: [
      {
        id: 'node-1',
        bbox: { x: 0.1, y: 0.1, w: 0.2, h: 0.1 },
        designId: 'design-1',
        zOrder: 0,
        badge: 1,
        itemType: 'Textbox',
        name: { vi: 'Họ tên', en: 'Full name', ja: '氏名' },
        sectionId: 'section-1',
      },
    ],
    specs: { 'node-1': { required: true, logic: { vi: 'Bắt buộc', en: 'Required', ja: '必須' } } },
    languages: [
      { code: 'vi', label: 'Tiếng Việt' },
      { code: 'en', label: 'English' },
      { code: 'ja', label: '日本語' },
    ],
    lang: 'en',
    chrome: 'en',
    mode: 'explore',
    ...overrides,
  };
}

function fullNav(): ExportNav {
  return {
    indexHref: '../index.html',
    indexLabel: 'All screens',
    position: 'Screen 2 / 3',
    prev: { href: './Ad_CL_001.html', label: 'Login' },
    next: { href: './Ad_CL_003.html', label: 'Profile' },
  };
}

// Counts real closing </script> tags. The template has exactly two (viewer + bootstrap); any
// extra one means embedded content broke out of its script block.
function countClosingScriptTags(html: string): number {
  return html.split('</script>').length - 1;
}

test.describe('renderExportHtml without nav', () => {
  // Locks the single-screen export byte-for-byte. It is the artifact shipped by the existing
  // /screens/{id}/export/download route, and adding project-wide export must not alter it.
  // Anyone deliberately changing the template updates this literal on purpose -- that is the
  // point of the test, not an obstacle to it.
  test('renders the exact same document as before the nav parameter existed', () => {
    const bundle = makeBundle();
    const html = renderExportHtml(bundle, '/*viewer*/');

    const expected =
      '<!doctype html>\n' +
      '<html lang="en">\n' +
      '<head>\n' +
      '<meta charset="utf-8">\n' +
      '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
      '<title>Nav Fixture — Spec</title>\n' +
      // The page needs its own styling even with no nav on it. Without this block the document
      // falls back to UA defaults -- white background, black text, an 8px margin -- and the dark
      // viewer renders as an island on a white sheet. color-scheme has to be set here rather than
      // relying on the viewer, which only sets it on .sv-root and so covers nothing outside itself.
      '<style>\n' +
      ':root{color-scheme:dark}\n' +
      'body{margin:0;padding:16px;background:#09090b;color:#f4f4f5;font:14px/1.5 -apple-system,"Segoe UI",Roboto,sans-serif}\n' +
      '@media print{body{padding:0;background:#fff;color:#18181b}}\n' +
      '</style>\n' +
      '</head>\n' +
      '<body>\n' +
      '<div id="root"></div>\n' +
      '<script>/*viewer*/</script>\n' +
      `<script>window.__BUNDLE__=${JSON.stringify(bundle)};SpecViewer.mountSpecViewer(document.getElementById('root'), window.__BUNDLE__);</script>\n` +
      '</body>\n' +
      '</html>\n';

    expect(html).toBe(expected);
  });

  test('keeps escaping bundle content that could terminate the inline script', () => {
    const bundle = makeBundle();
    bundle.screen.name = 'Break </script><script>alert(1)</script>';
    const html = renderExportHtml(bundle, '/*viewer*/');

    expect(countClosingScriptTags(html)).toBe(2);
    expect(html).toContain('\\u003c/script');
    // The <title> is escaped separately from the JSON payload -- both paths must hold.
    expect(html).not.toContain('<title>Break </script>');
  });

  test('no "<" or line separator of the content reaches the inline script; the value reads back unchanged', () => {
    const bundle = makeBundle();
    bundle.screen.name = 'a <!--<script> b </script> c \u2028 d \u2029 e';
    const html = renderExportHtml(bundle, '/*viewer*/');
    const json = html.slice(html.indexOf('window.__BUNDLE__=') + 'window.__BUNDLE__='.length, html.indexOf(';SpecViewer.mountSpecViewer'));
    expect(json).not.toContain('<');
    expect(json).not.toMatch(/[\u2028\u2029]/);
    expect(countClosingScriptTags(html)).toBe(2);
    expect(JSON.parse(json)).toEqual(bundle);
  });
});

// The nav-mode bootstrap legitimately says `||undefined`; these checks are about nav markup leaking one.
const withoutItemBootstrap = (html: string) => html.replace("get('item')||undefined", '');

test.describe('renderExportHtml with nav', () => {
  test('opens on the item a ?item= link names', () => {
    const html = renderExportHtml(makeBundle(), '/*viewer*/', fullNav());
    expect(html).toContain("{initialNodeId:new URLSearchParams(location.search).get('item')||undefined}");
  });

  test('renders index, position and both directions', () => {
    const html = renderExportHtml(makeBundle(), '/*viewer*/', fullNav());

    expect(html).toContain('href="../index.html"');
    expect(html).toContain('All screens');
    expect(html).toContain('Screen 2 / 3');
    expect(html).toContain('href="./Ad_CL_001.html"');
    expect(html).toContain('href="./Ad_CL_003.html"');
    // The nav must precede the mount point so it reads as page chrome above the viewer.
    expect(html.indexOf('sv-export-nav')).toBeLessThan(html.indexOf('<div id="root">'));
  });

  test('omits the missing direction on the first and last screen', () => {
    const first = renderExportHtml(makeBundle(), '/*viewer*/', { ...fullNav(), prev: undefined });
    expect(first).not.toContain('./Ad_CL_001.html');
    expect(first).toContain('./Ad_CL_003.html');

    const last = renderExportHtml(makeBundle(), '/*viewer*/', { ...fullNav(), next: undefined });
    expect(last).toContain('./Ad_CL_001.html');
    expect(last).not.toContain('./Ad_CL_003.html');

    // A missing direction must not leave a dead link behind.
    for (const html of [first, last]) {
      expect(html).not.toContain('href="undefined"');
      expect(withoutItemBootstrap(html)).not.toContain('undefined');
    }
  });

  test('escapes screen names taken from user input', () => {
    const html = renderExportHtml(makeBundle(), '/*viewer*/', {
      indexHref: '../index.html',
      indexLabel: 'All screens',
      position: 'Screen <1> / 3',
      next: { href: './x.html?a=1&b=2', label: '"><script>alert(1)</script>' },
    });

    expect(countClosingScriptTags(html)).toBe(2);
    expect(html).not.toContain('<script>alert(1)');
    expect(html).toContain('&lt;script&gt;alert(1)');
    // Attribute context: the quote must not be able to close href and add attributes.
    expect(html).toContain('href="./x.html?a=1&amp;b=2"');
    expect(html).toContain('Screen &lt;1&gt; / 3');
  });

  test('lists the flows this screen belongs to, linking each flow page', () => {
    const html = renderExportHtml(makeBundle(), '/*viewer*/', {
      ...fullNav(),
      flowsLabel: 'In flows',
      flows: [
        { href: '../flows/FL-01.html', label: 'FL-01 Order — 2/5' },
        { href: '../flows/FL-02.html', label: 'FL-02 <Refund> — 1/3' },
      ],
    });
    expect(html).toContain('In flows');
    expect(html).toContain('href="../flows/FL-01.html"');
    expect(html).toContain('FL-01 Order — 2/5');
    expect(html).toContain('FL-02 &lt;Refund&gt; — 1/3');
    expect(html.indexOf('sv-export-nav-flows')).toBeLessThan(html.indexOf('<div id="root">'));
  });

  test('renders no flows block for a screen in no flow', () => {
    const html = renderExportHtml(makeBundle(), '/*viewer*/', { ...fullNav(), flowsLabel: 'In flows', flows: [] });
    expect(html).not.toContain('In flows');
    expect(html).not.toContain('<div class="sv-export-nav-flows"');
  });

  test('omits the position line when the caller does not supply one', () => {
    const html = renderExportHtml(makeBundle(), '/*viewer*/', { indexHref: '../index.html', indexLabel: 'All screens' });
    expect(html).toContain('href="../index.html"');
    expect(withoutItemBootstrap(html)).not.toContain('undefined');
  });
});

test.describe('change request banner', () => {
  test('banner renders escaped above the viewer when given', () => {
    const html = renderExportHtml(makeBundle(), '/*viewer*/', undefined, {
      changeRequestBanner: 'This screen is being changed in CR-3 "<b>x</b> & y" and is not approved yet.',
    });
    expect(html).toContain('class="sv-export-cr-banner"');
    expect(html).toContain('CR-3 "&lt;b&gt;x&lt;/b&gt; &amp; y"');
    expect(html).not.toContain('<b>x</b>');
    expect(html.indexOf('sv-export-cr-banner"')).toBeLessThan(html.indexOf('<div id="root">'));
  });

  test('also shows with nav, and empty extras leave the document untouched', () => {
    const withNav = renderExportHtml(makeBundle(), '/*viewer*/', fullNav(), { changeRequestBanner: 'held' });
    expect(withNav).toContain('class="sv-export-cr-banner"');
    expect(renderExportHtml(makeBundle(), '/*viewer*/', undefined, {})).toBe(renderExportHtml(makeBundle(), '/*viewer*/'));
  });
});

function acSection(): ExportAcSection {
  return {
    heading: 'Acceptance criteria',
    labels: { given: 'Given', when: 'When', then: 'Then', targets: 'Checks' },
    rows: [
      { code: 'AC-1', givenHtml: '<p>a <strong>user</strong></p>', whenHtml: '<p>submits</p>', thenHtml: '<p>saved</p>', targets: ['1', '2.1<'] },
      { code: 'AC-2', givenHtml: '<p>g</p>', whenHtml: '<p>w</p>', thenHtml: '<p>t</p>', targets: [] },
    ],
  };
}

test.describe('acceptance criteria section', () => {
  test('AC section renders after the viewer with code, given/when/then and target codes (no verify line)', () => {
    const html = renderExportHtml(makeBundle(), '/*viewer*/', undefined, { acceptanceCriteria: acSection() });
    expect(html).toContain('class="sv-export-ac"');
    expect(html).toContain('Acceptance criteria');
    expect(html).toContain('AC-1');
    expect(html).toContain('<p>a <strong>user</strong></p>');
    expect(html).toContain('<p>submits</p>');
    expect(html).toContain('<p>saved</p>');
    expect(html).not.toContain('Verify');
    expect(html).toContain('2.1&lt;');
    expect(html).toContain('AC-2');
    expect(html.indexOf('sv-export-ac"')).toBeGreaterThan(html.indexOf('<div id="root">'));
    expect(countClosingScriptTags(html)).toBe(2);
  });

  test('a screen with no AC renders no section', () => {
    const bare = renderExportHtml(makeBundle(), '/*viewer*/');
    expect(renderExportHtml(makeBundle(), '/*viewer*/', undefined, { acceptanceCriteria: { ...acSection(), rows: [] } })).toBe(bare);
    expect(bare).not.toContain('sv-export-ac');
  });
});

test.describe('nav in a real browser', () => {
  test('stays offline and leaves the viewer stage geometry untouched', async () => {
    const viewerScript = await readFile(VIEWER_IIFE_PATH, 'utf-8');
    const bundle = makeBundle();

    const dir = await mkdtemp(path.join(tmpdir(), 'export-nav-'));
    const plainPath = path.join(dir, 'plain.html');
    const navPath = path.join(dir, 'nav.html');
    await writeFile(plainPath, renderExportHtml(bundle, viewerScript), 'utf-8');
    await writeFile(navPath, renderExportHtml(bundle, viewerScript, fullNav()), 'utf-8');

    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const externalRequests: string[] = [];
      context.on('request', (request) => {
        const url = request.url();
        if (url.startsWith('http://') || url.startsWith('https://')) externalRequests.push(url);
      });
      await context.route(/^https?:\/\//, (route) => route.abort());

      async function stageBox(filePath: string) {
        const page = await context.newPage();
        await page.goto(pathToFileURL(filePath).href);
        await expect(page.locator('.sv-root')).toBeVisible();
        const box = await page.locator('.sv-stage').boundingBox();
        return { page, box };
      }

      const plain = await stageBox(plainPath);
      const withNav = await stageBox(navPath);

      // The viewer sizes its hotspots off the stage element's own box (use-badge-layout.ts,
      // use-stage-interaction.ts, modes/explore.tsx) and expresses every rect as a CSS
      // percentage of it. The stage's own size MAY depend on the viewport (--sv-stage-h is
      // vh-based, as is the table pane's max-height), but must never depend on page chrome
      // above #root -- that is what this pair of assertions pins. So nav above the viewer may
      // shift the stage down, and must never change its size. If this ever fails, the nav is
      // competing with the viewer for layout and belongs somewhere else.
      expect(withNav.box!.width).toBeCloseTo(plain.box!.width, 1);
      expect(withNav.box!.height).toBeCloseTo(plain.box!.height, 1);

      // The nav sits above the viewer's own toolbar rather than overlapping it -- the
      // toolbar's right end holds the language switch, which must stay clickable.
      const navBox = await withNav.page.locator('.sv-export-nav').boundingBox();
      const toolbarBox = await withNav.page.locator('.sv-toolbar').boundingBox();
      expect(navBox!.y + navBox!.height).toBeLessThanOrEqual(toolbarBox!.y);

      // Navigation targets do not exist in this fixture dir, so only assert the links are
      // real anchors pointing where the caller asked.
      await expect(withNav.page.locator('.sv-export-nav a[href="../index.html"]')).toBeVisible();
      await expect(withNav.page.locator('.sv-export-nav a[href="./Ad_CL_003.html"]')).toBeVisible();

      expect(externalRequests).toEqual([]);
    } finally {
      await browser.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
