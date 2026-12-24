import { test, expect, chromium, type Browser, type Locator, type Page } from '@playwright/test';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CUSTOMER_SHARED_REF_LABEL, type SpecBundle } from '@canonspec/shared';
import { renderExportHtml } from '../render-html';
import { specMarkdownToHtml } from '../render-flow-html';
import { INDEX_CSS } from '../render-index-html';

// Markdown tables in a customer's exported screen: every viewer mode that shows spec text draws a
// real table. No database: the bundle is hand-built, like stage-navigation.test.ts.
const VIEWER_IIFE_PATH = path.join(process.cwd(), 'node_modules', '@canonspec', 'viewer', 'dist', 'viewer.iife.js');

const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

// The ref as a customer bundle carries it: label already scrubbed, no code or name in the target.
const ITEM_TABLE = `| Role | Rule |\n|---|---|\n| <b>Admin</b> | [@${CUSTOMER_SHARED_REF_LABEL}](spec:shared/cs1) |\n| Guest |`;
const RULE_TABLE = '| Code | Meaning |\n|---|---|\n| E1 | a \\| b |';

function makeBundle(): SpecBundle {
  return {
    screen: { id: 's', name: 'Tables Fixture', meta: {} },
    designs: [{ id: 'd', label: 'Main', imageUrl: TINY_PNG_DATA_URI, width: 800, height: 600, order: 0 }],
    sections: [],
    nodes: [{ id: 'n1', bbox: { x: 0.1, y: 0.1, w: 0.2, h: 0.1 }, designId: 'd', zOrder: 0, badge: 1, itemType: 'Textbox', name: { en: 'Field 1' } }],
    specs: { n1: { required: true, logic: { en: ITEM_TABLE } } },
    logic: [{ id: 'r1', badge: 2, ruleNumber: 1, name: { en: 'Error codes' }, logic: { en: RULE_TABLE } }],
    refs: { targets: { 'shared:cs1': { kind: 'shared', label: {}, broken: false, exported: false } }, incoming: {} },
    languages: [{ code: 'en', label: 'English' }],
    lang: 'en',
    chrome: 'en',
    mode: 'explore',
  };
}

let browser: Browser;
test.beforeAll(async () => {
  browser = await chromium.launch();
});
test.afterAll(async () => {
  await browser.close();
});

test('spec tables render in Explore, Table mode and the business-rule panel', async () => {
  const viewerScript = await readFile(VIEWER_IIFE_PATH, 'utf-8');
  const dir = await mkdtemp(path.join(tmpdir(), 'export-tables-'));
  const filePath = path.join(dir, 'tables.html');
  await writeFile(filePath, renderExportHtml(makeBundle(), viewerScript), 'utf-8');
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(pathToFileURL(filePath).href);

    const rule = page.locator('.sv-logic table');
    await expect(rule.locator('th')).toHaveText(['Code', 'Meaning']);
    await expect(rule.locator('td')).toHaveText(['E1', 'a | b']);

    await page.getByRole('button', { name: '1. Field 1', exact: true }).click();
    const callout = page.locator('.sv-callout-card table');
    await expect(callout.locator('th')).toHaveText(['Role', 'Rule']);
    // Author markup stays text, the ref reads as the neutral label, a short row is padded.
    await expect(callout.locator('td').first()).toHaveText('<b>Admin</b>');
    await expect(callout.locator('td .sv-ref')).toHaveText(/shared rule/i);
    await expect(callout.locator('tbody tr').nth(1).locator('td')).toHaveText(['Guest', '']);
    await expect(callout.locator('td').first()).toHaveCSS('border-top-style', 'solid');

    await page.getByRole('tab', { name: 'Table' }).click();
    await expect(page.locator('.sv-row table th')).toHaveText(['Role', 'Rule']);
  } finally {
    await context.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a spec table on a static page keeps the author's header text and has cell borders", async () => {
  const page = await browser.newPage();
  try {
    const body = specMarkdownToHtml('| Role |\n|---|\n| Admin |', () => undefined, (_kind, _id, label) => label);
    await page.setContent(`<!doctype html>${INDEX_CSS}<div class="prose">${body}</div>`);
    // The index's own table rules upper-case headers and draw only row lines.
    await expect(page.locator('th')).toHaveCSS('text-transform', 'none');
    await expect(page.locator('td')).toHaveCSS('border-left-style', 'solid');
  } finally {
    await page.close();
  }
});

// Eight columns with one long word each, plus a Japanese column (which may break between any two
// characters): far wider than the callout card.
const HEADS = ['Administrator', 'Permissions', 'Description', 'Validation', 'Localization', 'Dependencies', 'Notification', '権限の説明'];
const row = (cells: string[]) => `| ${cells.join(' | ')} |`;
const WIDE_TABLE = [row(HEADS), row(HEADS.map(() => '---')), row([...HEADS.slice(0, 7), '管理者だけが変更できます'])].join('\n');
const PEEK_TABLE = `| Role | Rule |\n|---|---|\n| Admin | [@${CUSTOMER_SHARED_REF_LABEL}](spec:shared/cs1) |`;

async function openExport(logic: string): Promise<{ page: Page; close(): Promise<void> }> {
  const bundle = makeBundle();
  bundle.specs.n1.logic = { en: logic };
  bundle.logic = [{ ...bundle.logic![0], logic: { en: logic } }];
  bundle.refs!.targets['shared:cs1'].sharedLogic = { en: 'Only an admin may change a locked order.' };
  const viewerScript = await readFile(VIEWER_IIFE_PATH, 'utf-8');
  const dir = await mkdtemp(path.join(tmpdir(), 'export-tables-'));
  const filePath = path.join(dir, 'tables.html');
  await writeFile(filePath, renderExportHtml(bundle, viewerScript), 'utf-8');
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.goto(pathToFileURL(filePath).href);
  return {
    page,
    close: async () => {
      await context.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test('a wide table scrolls sideways instead of splitting words', async () => {
  const { page, close } = await openExport(WIDE_TABLE);
  try {
    await page.getByRole('button', { name: '1. Field 1', exact: true }).click();
    const wrap = page.locator('.sv-callout-card .sv-md-table');
    await expect(wrap).toBeVisible();
    expect(await wrap.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
    // One line box per English word.
    const lines = await wrap.locator('th, td').evaluateAll((cells) =>
      cells
        .filter((c) => /^[A-Za-z]+$/.test(c.textContent ?? ''))
        .map((c) => {
          const range = document.createRange();
          range.selectNodeContents(c);
          return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
        }),
    );
    expect(lines).toHaveLength(14);
    expect(new Set(lines)).toEqual(new Set([1]));
    // Japanese may wrap, but not down to a character or two per line.
    const jaWidth = await wrap.locator('td').last().evaluate((el) => el.getBoundingClientRect().width / parseFloat(getComputedStyle(el).fontSize));
    expect(jaWidth).toBeGreaterThanOrEqual(6);
  } finally {
    await close();
  }
});

/** True when the whole popover is inside the viewport and nothing covers or clips it. */
function peekUncovered(peek: Locator): Promise<boolean> {
  return peek.evaluate((el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 50 || r.height < 10 || r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) return false;
    return [
      [r.left + r.width / 2, r.top + r.height / 2],
      [r.left + 3, r.top + 3],
      [r.right - 3, r.bottom - 3],
    ].every(([x, y]) => el.contains(document.elementFromPoint(x, y)));
  });
}

test('a shared-rule popover opened inside a table cell is not clipped by the table', async () => {
  const { page, close } = await openExport(PEEK_TABLE);
  try {
    const chipIn = (scope: string) => page.locator(`${scope} td button.sv-ref`);
    const peek = page.locator('.sv-ref-peek');
    const check = async (scope: string, how: 'hover' | 'focus') => {
      await chipIn(scope)[how]();
      await expect(peek).toBeVisible();
      await expect(peek).toContainText('Only an admin');
      expect(await peekUncovered(peek), `${scope} ${how}`).toBe(true);
      if (how === 'hover') await page.mouse.move(0, 0);
      else await chipIn(scope).blur();
      await expect(peek).toHaveCount(0);
    };

    await check('.sv-logic', 'hover');
    await check('.sv-logic', 'focus');
    await page.getByRole('button', { name: '1. Field 1', exact: true }).click();
    await check('.sv-callout-card', 'hover');
    await check('.sv-callout-card', 'focus');
    await page.getByRole('tab', { name: 'Table' }).click();
    await check('.sv-row', 'hover');
    await check('.sv-row', 'focus');

    // The pointer can travel from the chip into the popover, and a page scroll takes it along.
    await chipIn('.sv-logic').hover();
    const box = (await peek.boundingBox())!;
    await page.mouse.move(box.x + 10, box.y + box.height / 2, { steps: 8 });
    await expect(peek).toBeVisible();
    await chipIn('.sv-logic').focus();
    const gap = () =>
      peek.evaluate((el) => {
        const chip = el.parentElement!.querySelector('.sv-ref')!.getBoundingClientRect();
        return Math.round(el.getBoundingClientRect().top - chip.bottom);
      });
    // Going from hover to focus may reopen the popover, and it follows a scroll only once it is
    // painted: let it settle, or the scroll below lands in between.
    await page.waitForTimeout(400);
    const before = await gap();
    await page.evaluate(() => {
      document.body.style.paddingBottom = '2000px';
      window.scrollBy(0, 40);
    });
    await expect.poll(gap).toBe(before);
  } finally {
    await close();
  }
});

test('quote, italic, strikethrough and <br> render as such, required marks as written', async () => {
  const viewerScript = await readFile(VIEWER_IIFE_PATH, 'utf-8');
  const dir = await mkdtemp(path.join(tmpdir(), 'export-marks-'));
  const filePath = path.join(dir, 'marks.html');
  const bundle = makeBundle();
  bundle.specs.n1.logic = { en: '> Shared *(draft)*\n\n~~`E1`~~ Name *必須\n\n| a |\n|---|\n| x<br>y |' };
  await writeFile(filePath, renderExportHtml(bundle, viewerScript), 'utf-8');
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(pathToFileURL(filePath).href);
    await page.getByRole('button', { name: '1. Field 1', exact: true }).click();
    const text = page.locator('.sv-callout-card .sv-md').first();
    await expect(text.locator('blockquote')).toHaveText('Shared (draft)');
    await expect(text.locator('blockquote')).toHaveCSS('border-left-style', 'solid');
    await expect(text.locator('blockquote em')).toHaveCSS('font-style', 'italic');
    await expect(text.locator('del code')).toHaveText('E1');
    await expect(text.locator('> p')).toHaveText('E1 Name *必須');
    await expect(text.locator('td br')).toHaveCount(1);
  } finally {
    await context.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a Mermaid diagram is its code in an export, which carries no drawing library', async () => {
  const source = 'flowchart LR\n  A["x<br/>y"] --> B\n\n  B --> C';
  const markdown = `a\n\n\`\`\`mermaid\n${source}\n\`\`\``;
  const bundle = makeBundle();
  bundle.logic![0].logic = { en: markdown };
  const page = await browser.newPage();
  try {
    await page.setContent(renderExportHtml(bundle, await readFile(VIEWER_IIFE_PATH, 'utf-8')));
    await expect(page.locator('.sv-logic pre')).toHaveText(source, { useInnerText: true });
    await page.setContent(`<style>${INDEX_CSS}</style><div class="prose">${specMarkdownToHtml(markdown, () => undefined, (_kind, _id, label) => label)}</div>`);
    await expect(page.locator('.md-code')).toHaveText(source, { useInnerText: true });
  } finally {
    await page.close();
  }
});
