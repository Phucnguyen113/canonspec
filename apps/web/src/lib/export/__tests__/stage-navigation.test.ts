import { test, expect, chromium, type Browser, type Page } from '@playwright/test';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { SpecBundle, SpecNode } from '@screen-spec/shared';
import { renderExportHtml } from '../render-html';

// Same cwd-relative lookup as self-contained.test.ts, kept independent of build-html.ts for
// the same reason: importing it would drag in the Prisma chain and this must run with no DB.
const VIEWER_IIFE_PATH = path.join(process.cwd(), 'node_modules', '@screen-spec', 'viewer', 'dist', 'viewer.iife.js');

const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

// Smaller than the stage frame at the 1400x1000 viewport the "1:1" test below opens, which
// is why that test opens its own explicit context instead of reusing this suite's default
// (Playwright's 1280x720, where --sv-stage-h = min(72vh, 900px) = 518.4px -- 72% of 720 wins
// over the 900px cap at that viewport height, so this design is 560 tall, so Bound 3 would
// bind there and it would be scaled DOWN, not rendered at 1:1).
const SMALL_DESIGN = { id: 'design-small', label: 'Modal', width: 420, height: 560 };

// Taller than the frame at every viewport this suite opens, so Bound 3 -- the height-bound
// term `calc((var(--sv-stage-h) - 2px) * var(--sv-design-w) / var(--sv-design-h))` -- is what
// actually binds for it. Neither of the other two fixtures above can exercise that term: the
// dense 1200x400 design hits its own 1200px cap (Bound 2) in the ~1368px column this suite's
// default viewport gives it, and the 420x560 modal renders 1:1 (also Bound 2). Without this
// one, deleting the `- 2px`, flipping the w/h operands, or losing the --sv-stage-h reference
// entirely would all still leave the whole suite green.
const TALL_DESIGN = { id: 'design-tall', label: 'Tall', width: 900, height: 1600 };

// The densest real design in this project carries ~75 items, and that density is what the
// stage behaviours have to survive -- a handful of nodes would not exercise the badge
// de-collision, the bottom-row tooltip flip, or a tour long enough to have a middle.
const COLS = 15;
const ROWS = 5;
const DENSE_COUNT = COLS * ROWS;

// Laid out as a non-overlapping grid on purpose: hit resolution is topmost-smallest, so
// overlapping fixtures would make "which node did that click select" a second question on
// top of the one each assertion is actually asking. The last row sits past 0.85 of the
// height, which is what makes the tooltip flip above rather than below.
function denseNodes(): SpecNode[] {
  const nodes: SpecNode[] = [];
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      const i = row * COLS + col;
      nodes.push({
        id: `node-${i + 1}`,
        bbox: { x: 0.02 + col * 0.065, y: 0.03 + row * 0.19, w: 0.055, h: 0.14 },
        designId: 'design-1',
        zOrder: i,
        badge: i + 1,
        itemType: 'Textbox',
        name: { vi: `Trường ${i + 1}`, en: `Field ${i + 1}`, ja: `項目${i + 1}` },
      });
    }
  }
  return nodes;
}

// The one item on SMALL_DESIGN, used only by the frame-resize test below: that test needs a
// node to select on a design that renders at 1:1, which none of denseNodes()'s 75 items are
// (they all belong to the 1200x400 design). Placed in the stage's left half so the card lands
// on the right and the anchor sits on the node's right edge -- the same layout the existing
// "sits on the active hotspot" test below already exercises, so this reuses that geometry
// rather than inventing a new one to reason about. Exported as a constant (not inlined into
// modalNode() below) because the frame-resize test needs these exact fractions again, to
// compute the anchor's expected position independently of modalNode() itself.
const MODAL_NODE_BBOX = { x: 0.1, y: 0.4, w: 0.15, h: 0.1 };

function modalNode(): SpecNode {
  return {
    id: 'node-modal-1',
    bbox: MODAL_NODE_BBOX,
    designId: 'design-small',
    zOrder: 0,
    badge: DENSE_COUNT + 1,
    itemType: 'Button',
    name: { vi: 'Nút modal', en: 'Modal Button', ja: 'モーダルボタン' },
  };
}

// Two items on TALL_DESIGN for the focus-state test. Tall renders heavily scaled down (its
// height bound binds), so a 0.01 x 0.006 bbox is ~3px on screen -- the case that used to get
// a 3px focus cue. The corner item sits in the top-right with no name in 'en', which forces
// the tag below + right and number-only at once.
function tallNodes(): SpecNode[] {
  return [
    {
      id: 'node-tiny',
      bbox: { x: 0.3, y: 0.5, w: 0.01, h: 0.006 },
      designId: 'design-tall',
      zOrder: 0,
      badge: DENSE_COUNT + 2,
      itemType: 'Button',
      name: { vi: 'Icon nhỏ', en: 'Tiny icon', ja: '小アイコン' },
    },
    {
      id: 'node-corner',
      bbox: { x: 0.9, y: 0, w: 0.1, h: 0.03 },
      designId: 'design-tall',
      zOrder: 1,
      badge: DENSE_COUNT + 3,
      itemType: 'Button',
      name: { vi: 'Góc', en: '', ja: '角' },
    },
  ];
}

function makeBundle(): SpecBundle {
  const nodes = [...denseNodes(), modalNode(), ...tallNodes()];
  const specs: SpecBundle['specs'] = {};
  for (const n of nodes) {
    specs[n.id] = { required: true, logic: { vi: 'Logic', en: 'Logic', ja: 'ロジック' } };
  }
  return {
    screen: { id: 'dense-screen', name: 'Stage Navigation Fixture', meta: {} },
    designs: [
      { id: 'design-1', label: 'Dense', imageUrl: TINY_PNG_DATA_URI, width: 1200, height: 400, order: 0 },
      { ...SMALL_DESIGN, imageUrl: TINY_PNG_DATA_URI, order: 1 },
      { ...TALL_DESIGN, imageUrl: TINY_PNG_DATA_URI, order: 2 },
    ],
    sections: [],
    nodes,
    specs,
    languages: [
      { code: 'vi', label: 'Tiếng Việt' },
      { code: 'en', label: 'English' },
      { code: 'ja', label: '日本語' },
    ],
    lang: 'en',
    chrome: 'en',
    mode: 'explore',
  };
}

async function writeExport(): Promise<{ url: string; dir: string }> {
  const viewerScript = await readFile(VIEWER_IIFE_PATH, 'utf-8');
  const html = renderExportHtml(makeBundle(), viewerScript);
  const dir = await mkdtemp(path.join(tmpdir(), 'export-stage-nav-'));
  const filePath = path.join(dir, 'dense-screen.html');
  await writeFile(filePath, html, 'utf-8');
  return { url: pathToFileURL(filePath).href, dir };
}

let browser: Browser;
test.beforeAll(async () => {
  browser = await chromium.launch();
});
test.afterAll(async () => {
  await browser.close();
});

test('tour, tooltip and spotlight dim all work inside the offline export', async () => {
  const { url, dir } = await writeExport();
  const context = await browser.newContext();
  const externalRequests: string[] = [];
  context.on('request', (r) => {
    if (/^https?:\/\//.test(r.url())) externalRequests.push(r.url());
  });
  await context.route(/^https?:\/\//, (route) => route.abort());

  try {
    const page = await context.newPage();
    await page.goto(url);
    await expect(page.locator('.sv-root')).toBeVisible();
    await expect(page.locator('.sv-hotspot')).toHaveCount(DENSE_COUNT);

    // --- Dim: one brightness-based scrim, no per-scheme fork, driven by --sv-dim.
    await expect(page.locator('.sv-bg-blur')).toHaveCSS('filter', /brightness\(0\.5\)/);
    // Nothing dimmed until a spotlight is actually open.
    await expect(page.locator('.sv-bg-blur')).toHaveCSS('opacity', '0');

    // --- Tour: opening the first item.
    await page.getByRole('button', { name: '1. Field 1', exact: true }).click();
    await expect(page.locator('.sv-tour-count')).toHaveText(`1 / ${DENSE_COUNT}`);
    await expect(page.getByRole('button', { name: /Previous/ })).toBeDisabled();
    await expect(page.getByRole('button', { name: /Next/ })).toBeEnabled();
    // The scrim is now covering the surround.
    await expect(page.locator('.sv-bg-blur')).toHaveCSS('opacity', '1');

    // --- Tour: arrow keys step it, and focus follows the selection so they keep working
    // without the reader having to re-aim at anything.
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('.sv-tour-count')).toHaveText(`2 / ${DENSE_COUNT}`);
    await expect(page.locator('.sv-callout-card h2')).toContainText('Field 2');
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('.sv-tour-count')).toHaveText(`1 / ${DENSE_COUNT}`);

    // --- Tour: no wrap at the near end. Pressing past it must stay put, not jump to the far
    // end -- a reader must be able to tell they have reached the edge of the design.
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('.sv-tour-count')).toHaveText(`1 / ${DENSE_COUNT}`);

    // --- Tour: the buttons drive the same step the keys do.
    await page.getByRole('button', { name: /Next/ }).click();
    await expect(page.locator('.sv-tour-count')).toHaveText(`2 / ${DENSE_COUNT}`);

    // --- Tour: far end disables Next and likewise refuses to wrap.
    await page.getByRole('button', { name: `${DENSE_COUNT}. Field ${DENSE_COUNT}`, exact: true }).click();
    await expect(page.locator('.sv-tour-count')).toHaveText(`${DENSE_COUNT} / ${DENSE_COUNT}`);
    await expect(page.getByRole('button', { name: /Next/ })).toBeDisabled();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('.sv-tour-count')).toHaveText(`${DENSE_COUNT} / ${DENSE_COUNT}`);

    // --- Tooltip: hovering a node that is not the open one names it without opening it.
    await page.getByRole('button', { name: '10. Field 10', exact: true }).hover();
    await expect(page.locator('.sv-tip')).toHaveText(/10\s*Field 10/);
    // Still on the same item -- hovering must not select.
    await expect(page.locator('.sv-tour-count')).toHaveText(`${DENSE_COUNT} / ${DENSE_COUNT}`);

    // --- Tooltip: suppressed for the open item, whose full spec is already on screen.
    await page.getByRole('button', { name: `${DENSE_COUNT}. Field ${DENSE_COUNT}`, exact: true }).hover();
    await expect(page.locator('.sv-tip')).toHaveCount(0);

    // --- Tooltip: a bottom-row node flips above so the stage's overflow:hidden cannot clip
    // it, and it stays inside the stage box on every side.
    await page.getByRole('button', { name: '70. Field 70', exact: true }).hover();
    await expect(page.locator('.sv-tip')).toBeVisible();
    const clipped = await page.evaluate(() => {
      const stage = document.querySelector('.sv-stage')!.getBoundingClientRect();
      const tip = document.querySelector('.sv-tip')!.getBoundingClientRect();
      return {
        left: tip.left < stage.left - 0.5,
        right: tip.right > stage.right + 0.5,
        top: tip.top < stage.top - 0.5,
        bottom: tip.bottom > stage.bottom + 0.5,
      };
    });
    expect(clipped).toEqual({ left: false, right: false, top: false, bottom: false });

    // --- Every spec row is marked with an icon, and each icon is hidden from assistive
    // tech: the label beside it already names the field, so announcing both says it twice.
    const fieldIcons = await page.evaluate(() => {
      const fields = [...document.querySelectorAll('.sv-callout-card .sv-field')];
      return {
        fields: fields.length,
        withIcon: fields.filter((f) => f.querySelector(':scope > svg.sv-field-icon')).length,
        allHidden: fields
          .map((f) => f.querySelector('svg.sv-field-icon'))
          .every((s) => s?.getAttribute('aria-hidden') === 'true'),
      };
    });
    expect(fieldIcons.fields).toBeGreaterThan(0);
    expect(fieldIcons.withIcon).toBe(fieldIcons.fields);
    expect(fieldIcons.allHidden).toBe(true);

    // --- Escape still closes, and closing takes the tour footer with it.
    await page.keyboard.press('Escape');
    await expect(page.locator('.sv-callout-card')).toHaveCount(0);
    await expect(page.locator('.sv-tour')).toHaveCount(0);

    // --- Previously shipped behaviour that shares these files: the reveal-all toggle.
    await page.getByRole('button', { name: 'Show hotspots' }).click();
    await expect(page.locator('.sv-hotspot').first()).toHaveCSS('opacity', '0.55');

    // --- Table mode has no tour buttons (its row list is the item list) but still steps
    // with the keyboard.
    await page.getByRole('tab', { name: 'Table' }).click();
    await page.getByRole('button', { name: '3. Field 3', exact: true }).click();
    await expect(page.locator('.sv-tour')).toHaveCount(0);
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('.sv-row.active')).toContainText('Field 4');

    expect(externalRequests).toEqual([]);
  } finally {
    await context.close();
    await rm(dir, { recursive: true, force: true });
  }
});

// Relative luminance / contrast ratio per WCAG 2.x, measured in the page against whatever
// the browser actually resolved -- these colours come out of color-mix() and light-dark(),
// so asserting on a colour string would pin the serialisation format rather than the result.
function textContrast(page: Page, selector: string): Promise<number> {
  return page.evaluate((sel) => {
    const cs = getComputedStyle(document.querySelector(sel)!);
    const lum = (c: string) => {
      const [r, g, b] = c
        .match(/[\d.]+/g)!
        .slice(0, 3)
        .map(Number)
        .map((v) => {
          v /= 255;
          return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
        });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const a = lum(cs.color);
    const b = lum(cs.backgroundColor);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }, selector);
}

test('the filled tour button stays readable on hover', async () => {
  const { url, dir } = await writeExport();
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(url);
    await page.getByRole('button', { name: '1. Field 1', exact: true }).click();

    const next = page.getByRole('button', { name: /Next/ });
    await expect(next).toBeEnabled();
    expect(await textContrast(page, '.sv-tour-btn.primary')).toBeGreaterThanOrEqual(4.5);

    // Kill transitions before hovering. The button animates background-color over .15s from
    // its resting indigo, so a retrying assertion would sample a passing frame on the way to
    // a failing resting state and report green for a broken button. What has to hold is the
    // SETTLED hover state, so make it observable immediately and assert exactly once.
    await page.addStyleTag({ content: '.sv-root, .sv-root * { transition: none !important; }' });

    // The generic .sv-tour-btn hover rule outranks .sv-tour-btn.primary on specificity, so
    // without an equally specific hover rule the filled button takes the pale surface
    // background while keeping white text and disappears. Assert the contrast, not the
    // colour: that is the property that actually has to hold.
    await next.hover();
    await expect(next).toBeVisible();
    expect(await textContrast(page, '.sv-tour-btn.primary')).toBeGreaterThanOrEqual(4.5);

    // And it must still read as the filled/primary control, not silently become the same
    // surface as the secondary button beside it.
    const [primaryBg, secondaryBg] = await page.evaluate(() => [
      getComputedStyle(document.querySelector('.sv-tour-btn.primary')!).backgroundColor,
      getComputedStyle(document.querySelector('.sv-tour-btn:not(.primary)')!).backgroundColor,
    ]);
    expect(primaryBg).not.toBe(secondaryBg);
  } finally {
    await context.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('the callout connector paints a gradient along its own axis and marks both endpoints', async () => {
  const { url, dir } = await writeExport();
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(url);
    await page.getByRole('button', { name: '1. Field 1', exact: true }).click();

    // The line crosses the dimmed surround, so it is painted with a gradient rather than a
    // translucent neutral stroke. Check the gradient actually resolves: a url() pointing at
    // a missing def, or stops that fail to resolve, paints nothing at all.
    const gradient = await page.evaluate(() => {
      const line = document.querySelector('.sv-callout-svg line')!;
      const stroke = getComputedStyle(line).stroke;
      const id = stroke.match(/url\(["']?#([^"')]+)/)?.[1];
      const def = id ? document.getElementById(id) : null;
      const stops = def ? [...def.querySelectorAll('stop')] : [];
      const n = (el: Element, a: string) => Number(el.getAttribute(a));
      return {
        usesGradient: !!id,
        defExists: !!def,
        stopColours: stops.map((s) => getComputedStyle(s).stopColor),
        // Must follow the line's own endpoints. The default objectBoundingBox would be
        // degenerate here: this line is near-horizontal, so its bounding box has almost no
        // height and the gradient would collapse.
        userSpace: def?.getAttribute('gradientUnits') === 'userSpaceOnUse',
        vectorMatchesLine:
          !!def &&
          n(def, 'x1') === n(line, 'x1') &&
          n(def, 'y1') === n(line, 'y1') &&
          n(def, 'x2') === n(line, 'x2') &&
          n(def, 'y2') === n(line, 'y2'),
      };
    });
    expect(gradient.usesGradient).toBe(true);
    expect(gradient.defExists).toBe(true);
    expect(gradient.userSpace).toBe(true);
    expect(gradient.vectorMatchesLine).toBe(true);
    expect(gradient.stopColours).toHaveLength(2);
    // Both stops must resolve to real, different colours -- an unresolved var() would leave
    // them equal (or black), which is a gradient in name only.
    expect(gradient.stopColours[0]).not.toBe(gradient.stopColours[1]);
    for (const c of gradient.stopColours) {
      expect(c).toMatch(/^(rgb|color)\(/);
      expect(c).not.toBe('rgb(0, 0, 0)');
    }

    await expect(page.locator('.sv-callout-svg .sv-callout-anchor')).toHaveCount(1);
    await expect(page.locator('.sv-callout-svg .sv-callout-cap')).toHaveCount(1);

    // Endpoints must sit on the line's actual ends, not at the SVG origin -- the layout is
    // measured after render, so a null layout would silently park both at 0,0.
    const geom = await page.evaluate(() => {
      const line = document.querySelector('.sv-callout-svg line')!;
      const anchor = document.querySelector('.sv-callout-anchor')!;
      const cap = document.querySelector('.sv-callout-cap')!;
      const n = (el: Element, a: string) => Number(el.getAttribute(a));
      return {
        spans: Math.abs(n(line, 'x2') - n(line, 'x1')) > 20,
        anchorOnStart: n(anchor, 'cx') === n(line, 'x1') && n(anchor, 'cy') === n(line, 'y1'),
        capOnEnd: n(cap, 'cx') === n(line, 'x2') && n(cap, 'cy') === n(line, 'y2'),
      };
    });
    expect(geom).toEqual({ spans: true, anchorOnStart: true, capOnEnd: true });
  } finally {
    await context.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('the callout anchor sits on the active hotspot, not offset by the stage sitting inside its frame', async () => {
  const { url, dir } = await writeExport();
  // Default viewport (no explicit size): the 1200x400 dense design does not fill the ~1248px
  // column here, so the stage sits inset within .sv-stage-frame -- exactly the situation the
  // previous version of this suite could not see, because before this task .sv-stage WAS
  // the wrap's whole box and the two coordinate spaces this test tells apart didn't exist.
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(url);
    await page.getByRole('button', { name: '1. Field 1', exact: true }).click();

    const geom = await page.evaluate(() => {
      const svg = document.querySelector('.sv-callout-svg')!.getBoundingClientRect();
      const anchor = document.querySelector('.sv-callout-anchor')!;
      const hotspot = document.querySelector('.sv-hotspot[aria-pressed="true"]')!.getBoundingClientRect();
      return {
        // .sv-callout-svg has no viewBox and spans .sv-stage-wrap exactly (inset:0, 100%),
        // so its own boundingClientRect's top-left is what cx/cy are offset from -- the
        // page-space position the anchor ring actually paints at.
        anchorX: svg.left + Number(anchor.getAttribute('cx')),
        anchorY: svg.top + Number(anchor.getAttribute('cy')),
        hotspotLeft: hotspot.left,
        hotspotRight: hotspot.right,
        hotspotMidY: (hotspot.top + hotspot.bottom) / 2,
      };
    });

    // Field 1 sits in the stage's left half, so the card goes on the right and the anchor
    // ring is drawn on the node's RIGHT edge, vertically centred on it. If calloutLayout's
    // `origin` translation were missing or wrong, this would land ~24px left and ~59px above
    // the hotspot at this viewport (the stage's own offset inside the frame) -- clear of the
    // hotspot entirely, not merely a rounding error.
    expect(geom.anchorX).toBeCloseTo(geom.hotspotRight, 0);
    expect(geom.anchorX).not.toBeCloseTo(geom.hotspotLeft, 0);
    expect(geom.anchorY).toBeCloseTo(geom.hotspotMidY, 0);
  } finally {
    await context.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('the callout anchor follows a frame-only resize, where the stage itself does not move', async () => {
  const { url, dir } = await writeExport();
  // Wide enough that the 420px-wide modal design sits inset in a much wider frame/column.
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(url);
    await page.getByRole('tab', { name: /Modal/ }).click();
    await page.getByRole('button', { name: /Modal Button/, exact: true }).click();

    // Ground truth computed straight from the STAGE's own (unscaled) rect and the node's raw
    // bbox fractions -- exactly the inputs calloutLayout itself works from. Deliberately NOT
    // the active hotspot element's own getBoundingClientRect(): the active node's hotspot
    // carries the spotlight's 5% pop-out scale on itself (.sv-hotspot.nested, self-inclusive --
    // see nestedHotspotOrigin's doc comment), which calloutLayout's anchor math never accounts
    // for either, so the two are expected to differ by that scale once its .32s transition
    // settles. Comparing against the stage rect instead isolates the one thing this test is
    // actually about -- whether `origin` (the stage's offset inside the frame) is current --
    // from that unrelated, pre-existing cosmetic offset.
    async function anchorVsExpected(bbox: typeof MODAL_NODE_BBOX) {
      return page.evaluate((b) => {
        const svg = document.querySelector('.sv-callout-svg')!.getBoundingClientRect();
        const anchor = document.querySelector('.sv-callout-anchor')!;
        const stage = document.querySelector('.sv-stage')!.getBoundingClientRect();
        return {
          anchorX: svg.left + Number(anchor.getAttribute('cx')),
          anchorY: svg.top + Number(anchor.getAttribute('cy')),
          // Node is in the stage's left half, so the card goes right and the anchor sits on
          // the node's RIGHT edge (x + w), vertically centred (y + h / 2).
          expectedX: stage.left + (b.x + b.w) * stage.width,
          expectedLeftEdgeX: stage.left + b.x * stage.width,
          expectedY: stage.top + (b.y + b.h / 2) * stage.height,
        };
      }, bbox);
    }

    const stageBefore = (await page.locator('.sv-stage').boundingBox())!;
    // The modal is 420px wide and Bound 2 (the design's own pixel size) is what's binding at
    // this viewport, so this is genuinely the 1:1 case the bug report reproduced against.
    expect(stageBefore.width).toBeCloseTo(420, 0);
    const before = await anchorVsExpected(MODAL_NODE_BBOX);
    expect(before.anchorX).toBeCloseTo(before.expectedX, 0);
    expect(before.anchorY).toBeCloseTo(before.expectedY, 0);

    // Narrow the viewport without touching the spotlight: the column -- and so .sv-stage-frame,
    // which has no width of its own and simply fills it -- shrinks well below its start width,
    // while .sv-stage stays pinned at 420px (Bound 2 still binds; the frame is still wider than
    // 420px). This is exactly "frame resizes, stage does not": the failure mode CRITICAL 1
    // describes, and the one useBadgeLayout's stage-only ResizeObserver cannot see.
    await page.setViewportSize({ width: 600, height: 900 });

    const stageAfter = (await page.locator('.sv-stage').boundingBox())!;
    expect(stageAfter.width).toBeCloseTo(420, 0);
    expect(stageAfter.x).not.toBeCloseTo(stageBefore.x, 0);

    // ResizeObserver callbacks land after layout, on their own turn of the event loop -- the
    // frame's new box isn't necessarily readable the instant setViewportSize resolves, so this
    // retries rather than asserting once. That is about the observer's own async delivery, not
    // about tolerating the bug: a stale `origin` fails this on every retry until timeout
    // (verified by reverting the explore.tsx fix locally and re-running this test -- it then
    // fails consistently, off by ~300px, matching the bug report's magnitude, not by timeout).
    await expect(async () => {
      const after = await anchorVsExpected(MODAL_NODE_BBOX);
      // If `origin` had gone stale (never recomputed because `stageSize` didn't change), the
      // anchor would still sit at its PRE-resize page position -- offset from the node by
      // however far the frame moved, off in bare background rather than on the node's edge.
      expect(after.anchorX).toBeCloseTo(after.expectedX, 0);
      expect(after.anchorX).not.toBeCloseTo(after.expectedLeftEdgeX, 0);
      expect(after.anchorY).toBeCloseTo(after.expectedY, 0);
    }).toPass({ timeout: 2000 });
  } finally {
    await context.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('reduced motion suppresses the stage transitions, including the new ones', async () => {
  const { url, dir } = await writeExport();
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    await page.goto(url);
    await page.getByRole('button', { name: '1. Field 1', exact: true }).click();
    await expect(page.locator('.sv-tour-count')).toHaveText(`1 / ${DENSE_COUNT}`);

    for (const selector of ['.sv-stage-frame', '.sv-bg-blur', '.sv-bg-sharp', '.sv-spot-frame', '.sv-tour-bar span']) {
      await expect(page.locator(selector).first()).toHaveCSS('transition-duration', '0s');
    }
  } finally {
    await context.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a design smaller than the frame renders at 1:1 instead of being stretched to fit', async () => {
  const { url, dir } = await writeExport();
  const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
  try {
    const page = await context.newPage();
    await page.goto(url);
    await expect(page.locator('.sv-root')).toBeVisible();

    // This test only cares about the design's own box, not the one node it now carries (added
    // for the frame-resize test below) -- so it is reached by its tab, not by clicking a node.
    await page.getByRole('tab', { name: /Modal/ }).click();

    const box = (await page.locator('.sv-stage').boundingBox())!;
    // The bug this pins: .sv-stage used to be width:100% of its column, so a 420px-wide
    // design was blown up to whatever the column happened to be. Half a pixel of slack for
    // sub-pixel layout rounding.
    expect(box.width).toBeLessThanOrEqual(SMALL_DESIGN.width + 0.5);
    expect(box.height).toBeLessThanOrEqual(SMALL_DESIGN.height + 0.5);
    // ...and it is genuinely at 1:1, not merely under the cap.
    expect(box.width).toBeCloseTo(SMALL_DESIGN.width, 0);

    // The frame around it still fills the column -- the design is centred in it, not
    // shrink-wrapped, so switching tabs cannot move the rest of the page.
    const frame = (await page.locator('.sv-stage-frame').boundingBox())!;
    expect(frame.width).toBeGreaterThan(box.width);

    // The wide design does not overflow its frame either. At this viewport the frame is
    // ~1368px and the 1200x400 design hits its OWN 1:1 cap (Bound 2) before it would ever
    // reach the column-width cap (Bound 1) -- so this does not prove a design ever gets
    // scaled down from something larger, only that the frame still bounds the stage.
    await page.getByRole('tab', { name: /Dense/ }).click();
    const wide = (await page.locator('.sv-stage').boundingBox())!;
    expect(wide.width).toBeLessThanOrEqual(frame.width + 0.5);

    // The property --sv-stage-h actually exists to guarantee: the FRAME's height does not
    // move when the design on it does, even though the design's own box does. `frame.width`
    // above only pins that the frame doesn't shrink-wrap horizontally; this is the one that
    // pins the "no layout jump when switching tabs" claim the whole rule is for.
    const wideFrame = (await page.locator('.sv-stage-frame').boundingBox())!;
    expect(wideFrame.height).toBeCloseTo(frame.height, 0);
  } finally {
    await context.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a design taller than the frame is capped by the height bound (Bound 3), not stretched past it', async () => {
  const { url, dir } = await writeExport();
  // Same explicit viewport as the 1:1 test above, so --sv-stage-h = min(72vh, 900px) = 720px
  // (72% of 1000 wins over the 900px cap here) is known exactly rather than left to whatever
  // Playwright's default viewport happens to be.
  const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
  try {
    const page = await context.newPage();
    await page.goto(url);
    await expect(page.locator('.sv-root')).toBeVisible();

    await page.getByRole('tab', { name: /Tall/ }).click();

    const frame = (await page.locator('.sv-stage-frame').boundingBox())!;
    const box = (await page.locator('.sv-stage').boundingBox())!;

    // Bound 3 measures against the frame's CONTENT box (styles.ts's comment on .sv-stage
    // explains why: .sv-root's global border-box sizing means --sv-stage-h already counts
    // the frame's 1px+1px border, so the rule subtracts 2px before comparing). TALL_DESIGN
    // (900x1600) is far taller than that content height at this viewport, and neither Bound 1
    // (the column width) nor Bound 2 (the design's own 900px width) comes close to binding
    // before Bound 3 does, so this is the one assertion in the suite that a broken Bound 3
    // term -- a deleted `- 2px`, a flipped w/h, or a lost --sv-stage-h reference -- cannot
    // pass by accident.
    expect(box.height).toBeCloseTo(frame.height - 2, 0);
    // The width has to follow from the design's own aspect ratio, not the frame's -- a
    // flipped w/h in Bound 3's calc would still produce SOME height-bound width, just the
    // wrong one, and only this comparison catches that.
    expect(box.width).toBeCloseTo(box.height * (TALL_DESIGN.width / TALL_DESIGN.height), 0);
  } finally {
    await context.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('each anchor has its own colour, and pointing at a chip acts on that chip’s node', async () => {
  const { url, dir } = await writeExport();
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(url);
    await page.addStyleTag({ content: '.sv-root, .sv-root * { transition: none !important; }' });
    await page.getByRole('button', { name: 'Show hotspots' }).click();

    // Side-by-side neighbours never share a colour -- on either the chip or the box outline,
    // since matching one to the other is the whole point.
    const colours = await page.evaluate(() =>
      ['node-1', 'node-2', 'node-3'].map((id) => {
        const chip = document.querySelector<HTMLElement>(`[data-sv-chip="${id}"]`)!;
        return {
          chip: getComputedStyle(chip).backgroundColor,
          box: getComputedStyle(chip.parentElement!).borderTopColor,
        };
      }),
    );
    // (node-1 and node-3 are far enough apart to reuse a hue, so only adjacent pairs.)
    for (const [a, b] of [[0, 1], [1, 2]]) {
      expect(colours[a].chip).not.toBe(colours[b].chip);
      expect(colours[a].box).not.toBe(colours[b].box);
    }

    // Every hue's chip still carries readable white numbers.
    for (let i = 1; i <= 8; i++) {
      expect(await textContrast(page, `[data-sv-chip="node-${i}"]`)).toBeGreaterThanOrEqual(4.5);
    }

    // The chip is centred on its box's top-left corner, so its own top-left quarter lies
    // outside every box: a hit-test there finds nothing. Pointing at the chip must still
    // resolve to the chip's node rather than to whatever (if anything) lies under it.
    const chip = page.locator('[data-sv-chip="node-2"]');
    await chip.hover({ position: { x: 4, y: 4 } });
    await expect(page.locator('.sv-tip')).toContainText('Field 2');
    await expect(page.locator('.sv-stage-wrap')).toHaveClass(/has-hover/);
    // Every other anchor steps back so the hovered one stands out.
    await expect(page.getByRole('button', { name: '3. Field 3', exact: true })).toHaveCSS('opacity', '0.22');
    await expect(page.getByRole('button', { name: '2. Field 2', exact: true })).toHaveCSS('opacity', '1');

    await chip.click({ position: { x: 4, y: 4 } });
    await expect(page.getByRole('button', { name: '2. Field 2', exact: true })).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await context.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('the open item gets a min-size frame and a name tag flush to it, at any size and zoom', async () => {
  const { url, dir } = await writeExport();
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(url);
    await page.addStyleTag({ content: '.sv-root, .sv-root * { transition: none !important; }' });
    await page.getByRole('tab', { name: /Tall/ }).click();

    const geometry = () =>
      page.evaluate(() => {
        const r = (sel: string) => {
          const b = document.querySelector(sel)!.getBoundingClientRect();
          return { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height };
        };
        return { frame: r('.sv-spot-frame'), tag: r('.sv-focus-tag'), stage: r('.sv-stage') };
      });

    // --- Tiny item: a ~3px bbox still gets a frame of at least 32px, with its tag on top.
    await page.getByRole('button', { name: `${DENSE_COUNT + 2}. Tiny icon`, exact: true }).click();
    const tag = page.locator('.sv-focus-tag');
    await expect(tag).toHaveClass(/\babove\b/);
    await expect(tag).toHaveClass(/\bleft\b/);
    await expect(page.locator('.sv-focus-tag-num')).toHaveText(String(DENSE_COUNT + 2));
    await expect(page.locator('.sv-focus-tag-name')).toHaveText('Tiny icon');
    await expect(page.locator('.sv-spot-frame')).toHaveClass(/tag-above-left/);
    const g = await geometry();
    expect(g.frame.width).toBeGreaterThanOrEqual(32);
    expect(g.frame.height).toBeGreaterThanOrEqual(32);
    // Flush: the tag's bottom edge sits on the frame's top edge, left edges aligned.
    expect(Math.abs(g.tag.bottom - g.frame.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(g.tag.left - g.frame.left)).toBeLessThanOrEqual(1);
    expect(g.tag.height).toBeGreaterThan(18);
    expect(g.tag.height).toBeLessThan(22);
    expect(await textContrast(page, '.sv-focus-tag')).toBeGreaterThanOrEqual(4.5);

    // --- Zoom: the tag keeps its screen size and the frame stays at least 32px.
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await page.getByRole('button', { name: 'Zoom in' }).click();
    const zoomed = await geometry();
    expect(Math.abs(zoomed.tag.height - g.tag.height)).toBeLessThanOrEqual(0.5);
    expect(zoomed.frame.width).toBeGreaterThanOrEqual(32);
    expect(zoomed.frame.height).toBeGreaterThanOrEqual(32);

    // --- Corner + nameless: top-right item flips below and aligns right, stays inside the
    // stage, and shows the number alone.
    await page.reload();
    await page.addStyleTag({ content: '.sv-root, .sv-root * { transition: none !important; }' });
    await page.getByRole('tab', { name: /Tall/ }).click();
    await page.locator('[data-sv-item="node-corner"]').click();
    await expect(tag).toHaveClass(/\bbelow\b/);
    await expect(tag).toHaveClass(/\bright\b/);
    await expect(page.locator('.sv-focus-tag-name')).toHaveCount(0);
    await expect(tag).toHaveText(String(DENSE_COUNT + 3));
    const c = await geometry();
    // 2px slack: a frame shifted flush to the stage edge still grows ~1px past it under the
    // 1.05 pop-out, and .sv-stage's overflow:hidden clips that sliver. What this rules out is
    // a tag running its full width off the stage.
    expect(c.tag.left).toBeGreaterThanOrEqual(c.stage.left - 2);
    expect(c.tag.right).toBeLessThanOrEqual(c.stage.right + 2);
    expect(Math.abs(c.tag.top - c.frame.bottom)).toBeLessThanOrEqual(1);

    // --- Table mode gets the same treatment.
    await page.getByRole('tab', { name: 'Table' }).click();
    await page.locator('.sv-row', { hasText: 'Tiny icon' }).click();
    await expect(page.locator('.sv-focus-tag-name')).toHaveText('Tiny icon');
  } finally {
    await context.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('while an item is open every other anchor steps back to one neutral chip', async () => {
  const { url, dir } = await writeExport();
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(url);
    await page.addStyleTag({ content: '.sv-root, .sv-root * { transition: none !important; }' });

    const chipStyles = (ids: string[]) =>
      page.evaluate(
        (list) =>
          list.map((id) => {
            const chip = document.querySelector<HTMLElement>(`[data-sv-chip="${id}"]`)!;
            const cs = getComputedStyle(chip);
            return {
              bg: cs.backgroundColor,
              width: cs.width,
              visibility: cs.visibility,
              border: getComputedStyle(chip.parentElement!).borderTopColor,
            };
          }),
        ids,
      );
    const others = ['node-2', 'node-3', 'node-4', 'node-5', 'node-6', 'node-7', 'node-8', 'node-9'];

    // --- Browse state first: the hues are there and distinct.
    await page.getByRole('button', { name: 'Show hotspots' }).click();
    const browse = await chipStyles(others);
    expect(new Set(browse.map((c) => c.bg)).size).toBeGreaterThan(1);
    await page.getByRole('button', { name: 'Show hotspots' }).click();

    // --- Focus state: open #1 and move the pointer off the stage.
    await page.getByRole('button', { name: '1. Field 1', exact: true }).click();
    await page.mouse.move(0, 0);
    const focus = await chipStyles(others);
    // One neutral fill for all of them, and it is none of the hues.
    expect(new Set(focus.map((c) => c.bg)).size).toBe(1);
    for (const c of browse) expect(focus[0].bg).not.toBe(c.bg);
    for (const c of focus) {
      expect(c.width).toBe('14px');
      expect(c.border).toBe('rgba(0, 0, 0, 0)');
    }
    await expect(page.getByRole('button', { name: '2. Field 2', exact: true })).toHaveCSS('opacity', '0.85');
    // The chip must stay findable over a LIGHT design, where brightness(.5) leaves a mid-grey
    // surround that a grey fill alone melts into: it carries a white separating ring. Composite
    // the ring at the hotspot's opacity over that surround and require WCAG 1.4.11's 3:1.
    const ring = await page.evaluate(() => {
      const chip = document.querySelector<HTMLElement>('[data-sv-chip="node-2"]')!;
      return {
        shadow: getComputedStyle(chip).boxShadow,
        opacity: parseFloat(getComputedStyle(chip.parentElement!).opacity),
      };
    });
    expect(ring.shadow).toMatch(/rgb\(255, 255, 255\) 0px 0px 0px 1px/);
    const lin = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    const lum = (v: number) => lin(v) * 0.2126 + lin(v) * 0.7152 + lin(v) * 0.0722;
    const dimmedWhite = 255 * 0.5; // brightness(.5) of a white design
    const ringOver = dimmedWhite + (255 - dimmedWhite) * ring.opacity;
    expect((lum(ringOver) + 0.05) / (lum(dimmedWhite) + 0.05)).toBeGreaterThanOrEqual(3);
    expect(await textContrast(page, '[data-sv-chip="node-2"]')).toBeGreaterThanOrEqual(4.5);
    // The open item's own chip gives way to its tag.
    expect((await chipStyles(['node-1']))[0].visibility).toBe('hidden');
    await expect(page.locator('.sv-focus-tag')).toBeVisible();

    // --- Hover: the hovered anchor gets its hue, border and full size back; the rest stay neutral.
    await page.getByRole('button', { name: '10. Field 10', exact: true }).hover();
    const [hovered, still] = await chipStyles(['node-10', 'node-2']);
    expect(hovered.bg).not.toBe(focus[0].bg);
    expect(hovered.width).toBe('18px');
    expect(hovered.border).not.toBe('rgba(0, 0, 0, 0)');
    expect(still.bg).toBe(focus[0].bg);
    await expect(page.locator('.sv-tip')).toContainText('Field 10');
  } finally {
    await context.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('opening or changing the item pulses a ring out from its number a few times, off under reduced motion', async () => {
  const { url, dir } = await writeExport();
  const context = await browser.newContext();
  const reduced = await browser.newContext({ reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    await page.goto(url);
    await page.getByRole('button', { name: '1. Field 1', exact: true }).click();
    const ping = page.locator('.sv-focus-tag-num .sv-focus-ping');
    await expect(ping).toHaveCount(1);
    await expect(ping).toHaveCSS('animation-name', 'sv-focus-ping');
    // A few pulses, then it stops: a ring that kept flashing would fight the spec text the
    // reader opened the item to read.
    await expect(ping).toHaveCSS('animation-iteration-count', '3');
    await expect(ping).toHaveCSS('pointer-events', 'none');

    // It replays on every item change: the ring is a fresh element per item, so its
    // animation starts over instead of having already finished on the previous one.
    await ping.evaluate((el) => el.setAttribute('data-seen', '1'));
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('.sv-tour-count')).toHaveText(`2 / ${DENSE_COUNT}`);
    await expect(ping).toHaveCount(1);
    await expect(ping).not.toHaveAttribute('data-seen', '1');

    const still = await reduced.newPage();
    await still.goto(url);
    await still.getByRole('button', { name: '1. Field 1', exact: true }).click();
    await expect(still.locator('.sv-focus-ping')).toHaveCSS('animation-name', 'none');
  } finally {
    await context.close();
    await reduced.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('the open item keeps its own anchor colour on its frame, tag and card number', async () => {
  const { url, dir } = await writeExport();
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(url);
    await page.addStyleTag({ content: '.sv-root, .sv-root * { transition: none !important; }' });

    // Each anchor's colour as the reader saw it while browsing: chip fill and box outline.
    await page.getByRole('button', { name: 'Show hotspots' }).click();
    const browse = await page.evaluate(() =>
      ['node-1', 'node-2'].map((id) => {
        const chip = document.querySelector<HTMLElement>(`[data-sv-chip="${id}"]`)!;
        return {
          fill: getComputedStyle(chip).backgroundColor,
          line: getComputedStyle(chip.parentElement!).borderTopColor,
        };
      }),
    );
    // Neighbours, so they never share a hue -- otherwise this test could pass on one colour.
    expect(browse[0].fill).not.toBe(browse[1].fill);
    await page.getByRole('button', { name: 'Show hotspots' }).click();

    const focus = () =>
      page.evaluate(() => ({
        frame: getComputedStyle(document.querySelector('.sv-spot-frame')!).borderTopColor,
        tag: getComputedStyle(document.querySelector('.sv-focus-tag')!).backgroundColor,
        num: getComputedStyle(document.querySelector('.sv-focus-tag-num')!).color,
        ping: getComputedStyle(document.querySelector('.sv-focus-ping')!).borderTopColor,
        card: getComputedStyle(document.querySelector('.sv-callout-card .sv-num')!).backgroundColor,
      }));

    for (const [i, name] of [[0, '1. Field 1'], [1, '2. Field 2']] as const) {
      await page.getByRole('button', { name, exact: true }).click();
      const f = await focus();
      expect(f.tag).toBe(browse[i].fill);
      expect(f.num).toBe(browse[i].fill);
      expect(f.card).toBe(browse[i].fill);
      expect(f.frame).toBe(browse[i].line);
      expect(f.ping).toBe(browse[i].line);
      expect(await textContrast(page, '.sv-focus-tag')).toBeGreaterThanOrEqual(4.5);
    }
  } finally {
    await context.close();
    await rm(dir, { recursive: true, force: true });
  }
});
