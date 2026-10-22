import { test, expect, chromium } from '@playwright/test';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { SpecBundle } from '@screen-spec/shared';
import { renderExportHtml } from '../render-html';

// Same cwd-relative lookup as build-html.ts's VIEWER_IIFE_PATH (kept independent rather than
// imported, since importing from build-html.ts would drag in its @/lib/prisma dependency
// chain -- this test must run without a live Postgres instance).
const VIEWER_IIFE_PATH = path.join(process.cwd(), 'node_modules', '@screen-spec', 'viewer', 'dist', 'viewer.iife.js');

// 1x1 transparent PNG -- a real dataURI so the exported page has an actual image to paint,
// without needing a design screenshot from disk (buildExportHtml's DB-backed half is
// deliberately not exercised here, see render-html.ts's doc comment).
const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function makeBundle(): SpecBundle {
  return {
    screen: { id: 'test-screen', name: 'Self-Containment Fixture', meta: {} },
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
        // Deliberately distinct from the viewer chrome's own "Name"/"Tên" column header text
        // (packages/viewer/src/i18n.ts) so assertions below can't accidentally pass by
        // matching the header instead of this node's actual name.
        name: { vi: 'Họ tên', en: 'Full name', ja: '氏名' },
        sectionId: 'section-1',
      },
    ],
    specs: {
      'node-1': {
        required: true,
        logic: { vi: 'Bắt buộc nhập', en: 'Required field', ja: '必須項目' },
      },
    },
    // A business-logic item: belongs to the screen, anchors to nothing on the design. Its
    // text is deliberately unlike any viewer chrome string so an assertion cannot pass by
    // matching a label instead of this item's own content (same reasoning as node-1's name).
    logic: [
      {
        id: 'logic-1',
        badge: 26,
        ruleNumber: 6,
        name: { vi: 'Múi giờ', en: 'Timezone rule', ja: 'タイムゾーン規則' },
        logic: { vi: 'Mọi mốc thời gian theo giờ Nhật', en: 'All timestamps are JST', ja: 'すべて日本時間' },
      },
    ],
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

test('exported HTML runs fully offline with zero external requests', async () => {
  const viewerScript = await readFile(VIEWER_IIFE_PATH, 'utf-8');
  const html = renderExportHtml(makeBundle(), viewerScript);

  const dir = await mkdtemp(path.join(tmpdir(), 'export-self-contained-'));
  const filePath = path.join(dir, 'test-screen.html');
  await writeFile(filePath, html, 'utf-8');

  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    const externalRequests: string[] = [];
    context.on('request', (request) => {
      const url = request.url();
      if (url.startsWith('http://') || url.startsWith('https://')) {
        externalRequests.push(url);
      }
    });
    // Defense in depth: actively abort any such request too, so the assertion below can't
    // pass merely because a stray request happened to fail silently on its own.
    await context.route(/^https?:\/\//, (route) => route.abort());

    const page = await context.newPage();
    // pathToFileURL, not `file://${filePath}` -- a Windows path like C:\...\x.html has
    // backslashes and a drive letter that a hand-built file:// URL parses as a host.
    await page.goto(pathToFileURL(filePath).href);

    await expect(page.locator('.sv-root')).toBeVisible();

    // Mode switch: Explore (default) -> Table.
    // Table mode is a spec-sheet list, not a <table>, so the row name is a `.sv-row-name`
    // paragraph rather than a `cell` role -- there is no table semantics to query.
    await page.getByRole('tab', { name: 'Table' }).click();
    await expect(page.locator('.sv-row-name', { hasText: 'Full name' })).toBeVisible();

    // Language switch, in place (no reload) -- both the node's own Loc text and the
    // viewer's chrome dictionary should update.
    await page.getByRole('button', { name: 'Switch to Tiếng Việt' }).click();
    await expect(page.locator('.sv-row-name', { hasText: 'Họ tên' })).toBeVisible();

    // Back to Explore -- the hotspot must reflect the language switch too, proving lang
    // state survived the mode change (single mounted instance, not a remount).
    await page.getByRole('tab', { name: 'Khám phá' }).click();
    await expect(page.getByRole('button', { name: /Họ tên/ })).toBeVisible();

    // Business logic must reach the customer, in the file, offline -- it is the whole point of
    // the feature and the one thing that used to be silently dropped by buildBundle's anchor
    // filter. The panel is mounted outside the mode branch in App.tsx, so it is structurally
    // shared rather than duplicated; what is worth asserting is that it survives a language
    // switch like everything else, and renders in both modes.
    await expect(page.getByText('Mọi mốc thời gian theo giờ Nhật')).toBeVisible();
    // Codes are hidden by default (bundle.showCodesDefault absent); the toggle reveals BR-n.
    await expect(page.getByText('BR-6')).toHaveCount(0);
    await page.getByRole('button', { name: 'Hiện mã' }).click();
    await expect(page.getByText('BR-6')).toBeVisible();
    // Vietnamese label: the chrome switched language earlier in this test, so the button that
    // switches BACK is named in Vietnamese by then.
    await page.getByRole('button', { name: 'Đổi sang English' }).click();
    await expect(page.getByText('All timestamps are JST')).toBeVisible();
    // Third locale too -- the panel has its own dictionary entries (title, hint, placeholder),
    // and a missing one would render `undefined` rather than fail loudly.
    await page.getByRole('button', { name: 'Switch to 日本語' }).click();
    await expect(page.getByText('すべて日本時間')).toBeVisible();
    await page.getByRole('button', { name: '切り替え: English' }).click();

    // Table mode: the panel is mounted outside the mode branch, and the summary line must
    // report business logic as its own figure rather than folding it into the design total
    // (which would send a reader hunting the image for a badge that is not on it).
    await page.getByRole('tab', { name: 'Table' }).click();
    await expect(page.getByText('All timestamps are JST')).toBeVisible();
    await expect(page.getByText('On the designs: 1')).toBeVisible();
    await expect(page.getByText('Business rules: 1')).toBeVisible();

    expect(externalRequests).toEqual([]);
  } finally {
    await browser.close();
    await rm(dir, { recursive: true, force: true });
  }
});

// Two rules that mention each other, and one that mentions itself. A peek's body renders chips
// too; before the depth cap every such chip mounted its own (hidden) popover, so a cycle
// recursed until "Maximum call stack size exceeded" and the page never rendered.
function makeCycleBundle(): SpecBundle {
  const base = makeBundle();
  const textA = 'A needs [@Rule B ·BR-2](spec:node/rule-b) and itself [@Rule A ·BR-1](spec:node/rule-a).';
  const textB = 'B goes back to [@Rule A ·BR-1](spec:node/rule-a).';
  const rule = (n: number, name: string) => ({
    kind: 'node' as const,
    label: { en: `BR-${n} ${name}` },
    name: { en: name },
    code: `BR-${n}`,
    broken: false,
    exported: true,
    isRule: true,
    screenId: 'test-screen',
  });
  return {
    ...base,
    lang: 'en',
    logic: [
      { id: 'rule-a', badge: 30, ruleNumber: 1, name: { en: 'Rule A' }, logic: { en: textA } },
      { id: 'rule-b', badge: 31, ruleNumber: 2, name: { en: 'Rule B' }, logic: { en: textB } },
    ],
    refs: {
      targets: {
        // No `peek` copies: both rules are in this bundle, so (like buildSpecBundleRefs) the
        // targets carry none and the viewer reads each rule's text from bundle.logic.
        'node:rule-a': rule(1, 'Rule A'),
        'node:rule-b': rule(2, 'Rule B'),
      },
      incoming: {},
    },
  };
}

test('a reference cycle and a self-reference render, and their peeks open one level deep', async () => {
  const viewerScript = await readFile(VIEWER_IIFE_PATH, 'utf-8');
  const html = renderExportHtml(makeCycleBundle(), viewerScript);
  const dir = await mkdtemp(path.join(tmpdir(), 'export-ref-cycle-'));
  const filePath = path.join(dir, 'cycle.html');
  await writeFile(filePath, html, 'utf-8');

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(pathToFileURL(filePath).href);

    await expect(page.locator('.sv-root')).toBeVisible();
    const ruleA = page.locator('[data-sv-item="rule-a"]');
    await expect(ruleA.getByText('A needs')).toBeVisible();
    // Popover bodies are mounted lazily: none exist until a chip is hovered or focused.
    await expect(page.locator('.sv-ref-peek')).toHaveCount(0);

    // Hover "Rule B" inside rule A: its popover shows B's text, whose own chip is plain.
    const chipB = ruleA.locator('button.sv-ref', { hasText: 'Rule B' });
    await chipB.hover();
    const peek = ruleA.locator('.sv-ref-peek');
    await expect(peek).toBeVisible();
    await expect(peek).toContainText('B goes back to');
    await expect(peek.locator('.sv-ref-wrap')).toHaveCount(0);
    await expect(peek.locator('.sv-ref-peek')).toHaveCount(0);

    // Click expands in place; the expansion's chips are plain too.
    await chipB.click();
    const expand = ruleA.locator('.sv-ref-expand');
    await expect(expand).toContainText('B goes back to');
    await expect(expand.locator('.sv-ref-wrap')).toHaveCount(0);
    await expect(expand.locator('button.sv-ref', { hasText: 'Rule A' })).toBeVisible();

    // The self-reference expands once and stops there.
    const self = ruleA.locator('.sv-logic-text > p > .sv-ref-wrap > button.sv-ref', { hasText: /^Rule A$/ });
    await self.click();
    await expect(ruleA.locator('.sv-ref-expand', { hasText: 'A needs' })).toBeVisible();

    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await rm(dir, { recursive: true, force: true });
  }
});
