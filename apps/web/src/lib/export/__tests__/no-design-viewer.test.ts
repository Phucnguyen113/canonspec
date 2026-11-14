import { test, expect, chromium, type Browser, type Page } from '@playwright/test';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { SpecBundle } from '@screen-spec/shared';
import { renderExportHtml } from '../render-html';

// A screen can carry spec items (often written by an agent over MCP) before it has any design.
// buildBundle then hands the viewer `designs: []`; the viewer must still show the screen's
// business logic and say plainly that there is no design, instead of mounting an empty stage.

const VIEWER_IIFE_PATH = path.join(process.cwd(), 'node_modules', '@screen-spec', 'viewer', 'dist', 'viewer.iife.js');

const RULE_TEXT = 'Quarterly cut-off is the 25th';
const NO_DESIGN_NOTE = 'This screen has no design yet.';

function makeBundle(withLogic: boolean): SpecBundle {
  return {
    screen: { id: 'no-design-screen', name: 'No-design fixture', meta: {} },
    designs: [],
    sections: [],
    nodes: [],
    specs: {},
    ...(withLogic
      ? {
          logic: [
            {
              id: 'logic-1',
              badge: 1,
              ruleNumber: 1,
              name: { vi: 'Chốt quý', en: 'Quarter cut-off', ja: '四半期締め' },
              logic: { vi: 'Chốt quý vào ngày 25', en: RULE_TEXT, ja: '四半期の締めは25日' },
            },
          ],
        }
      : {}),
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

let browser: Browser;
let dir: string;

test.beforeAll(async () => {
  browser = await chromium.launch();
  dir = await mkdtemp(path.join(tmpdir(), 'export-no-design-'));
});

test.afterAll(async () => {
  await browser.close();
  await rm(dir, { recursive: true, force: true });
});

async function open(bundle: SpecBundle, query = ''): Promise<{ page: Page; errors: string[] }> {
  const viewerScript = await readFile(VIEWER_IIFE_PATH, 'utf-8');
  // A nav block makes the export read `?item=` at mount, the way a project-export page does.
  const html = renderExportHtml(bundle, viewerScript, { indexHref: 'index.html', indexLabel: 'Index' });
  const filePath = path.join(dir, `${Math.random().toString(36).slice(2)}.html`);
  await writeFile(filePath, html, 'utf-8');
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(pathToFileURL(filePath).href + query);
  await expect(page.locator('.sv-root')).toBeVisible();
  return { page, errors };
}

test('renders business logic and the no-design note', async () => {
  const { page, errors } = await open(makeBundle(true));
  await expect(page.getByText(RULE_TEXT)).toBeVisible();
  await expect(page.getByText(NO_DESIGN_NOTE)).toBeVisible();
  // Mode switch and "reveal hotspots" both act on a design image; with none they are noise.
  await expect(page.getByRole('tab', { name: 'Explore' })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Table' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Show hotspots' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('renders the no-design note when there is nothing else', async () => {
  const { page, errors } = await open(makeBundle(false));
  await expect(page.getByText(NO_DESIGN_NOTE)).toBeVisible();
  expect(errors).toEqual([]);
});

test('highlights a linked logic item', async () => {
  const { page, errors } = await open(makeBundle(true), '?item=logic-1');
  await expect(page.locator('[data-sv-item="logic-1"]')).toHaveClass(/\bactive\b/);
  expect(errors).toEqual([]);
});
