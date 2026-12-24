import { test, expect, chromium, type Browser, type Page } from '@playwright/test';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  ReadingAc,
  ReadingCard,
  ReadingMeta,
  ReadingPiece,
  ReadingQuestion,
  SpecBundle,
  SpecBundleReading,
  SpecNode,
} from '@canonspec/shared';
import { renderExportHtml } from '../render-html';

// Table over a bundle with a reading block, inside the offline export: the header, the collapsed
// sections, the state badges and a spec issue with its crop, over a screen of real size (120 cards). All data is invented.

const VIEWER_IIFE_PATH = path.join(process.cwd(), 'node_modules', '@canonspec', 'viewer', 'dist', 'viewer.iife.js');

const DESIGN_URI =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1200"><rect width="1200" height="1200" fill="#ddd"/></svg>');

const REPO = 'https://github.com/example/shop-spec';
const OLD = 'aaaaaaa1111111111111111111111111111111111';
const NEW = 'bbbbbbb2222222222222222222222222222222222';
const SPEC_PATH = 'docs/spec/order-list.md';

const COLS = 10;
const ROWS = 12;
const N = COLS * ROWS;

function meta(state: ReadingMeta['state'] = 'current', extra: Partial<ReadingMeta> = {}): ReadingMeta {
  return { state, sources: [], added: null, changes: [], acks: [], ...extra };
}

function bboxOf(i: number) {
  const row = Math.floor((i - 1) / COLS);
  const col = (i - 1) % COLS;
  return { x: 0.02 + col * 0.098, y: 0.02 + row * 0.081, w: 0.08, h: 0.06 };
}

function sectionOf(i: number): string {
  return i <= 40 ? 'sec-a' : i <= 80 ? 'sec-b' : 'sec-c';
}

const pieces: Record<string, ReadingPiece> = {
  'p-b7': {
    key: 'item:B7',
    scope: 'order-list',
    path: SPEC_PATH,
    lineStart: 10,
    lineEnd: 12,
    url: `${REPO}/blob/${NEW}/${SPEC_PATH}?plain=1#L10-L12`,
    text: '| B7 | Mã đơn | Textbox | bắt buộc |',
    removed: false,
  },
  'p-b7-data': {
    key: 'data:B7',
    scope: 'order-list',
    path: SPEC_PATH,
    lineStart: 40,
    lineEnd: 41,
    url: null,
    text: 'B7: tối đa 20 ký tự',
    removed: false,
  },
  'p-roles': {
    key: 'ROLES',
    scope: 'order-list',
    path: SPEC_PATH,
    lineStart: 80,
    lineEnd: 84,
    url: null,
    text: 'Chỉ quản lý được xem',
    removed: true,
  },
  'p-ac9': {
    key: 'AC-9',
    scope: 'order-list',
    path: SPEC_PATH,
    lineStart: 120,
    lineEnd: 123,
    url: `${REPO}/blob/${NEW}/${SPEC_PATH}?plain=1#L120-L123`,
    text: 'AC-9 nguyên văn',
    removed: false,
  },
  'p-b3-data': {
    key: 'data:B3',
    scope: 'order-list',
    path: SPEC_PATH,
    lineStart: 30,
    lineEnd: 30,
    url: null,
    text: 'B3: định dạng YYYY/MM/DD',
    removed: false,
  },
};

function ac(id: string, extra: Partial<ReadingAc> = {}): ReadingAc {
  return {
    ...meta(),
    id,
    key: id.toUpperCase(),
    title: `Kiểm tra ${id}`,
    given: 'Đã đăng nhập',
    when: 'Bấm Tìm',
    then: '- Hiện kết quả',
    wait: null,
    ...extra,
  };
}

function issueQuestion(): ReadingQuestion {
  return {
    ...meta(),
    id: 'q1',
    key: 'Q1',
    status: 'open',
    priority: 'high',
    body: { vi: 'Có cho sửa phân loại không? A) Có B) Không' },
    answer: {},
    issue: {
      title: 'Bấm nút Sửa cạnh tên: có sửa được phân loại không?',
      context: 'Màn danh sách đơn cho sửa tên ngay trên dòng.',
      sides: [
        { label: 'Bảng mục', quote: 'B2 chỉ đọc', url: `${REPO}/blob/${NEW}/${SPEC_PATH}?plain=1#L14-L14`, where: `${SPEC_PATH}:L14` },
        { label: 'Q&A số 3', quote: 'Cho sửa cả phân loại', url: `${REPO}/blob/${NEW}/${SPEC_PATH}?plain=1#L200-L201`, where: `${SPEC_PATH}:L200-L201` },
      ],
      impact: 'Dev không biết có làm ô chọn phân loại hay không.',
      crop: { designId: 'd1', bbox: bboxOf(2) },
    },
  };
}

function card(i: number, withDesign: boolean): ReadingCard {
  const id = `n${i}`;
  const base: ReadingCard = {
    ...meta(),
    id,
    kind: 'item',
    key: `B${i}`,
    name: { vi: `Mục ${i}`, ja: `項目${i}` },
    itemType: 'Textbox',
    sectionId: sectionOf(i),
    nodeId: withDesign ? id : null,
    noBoxReason: null,
    detail: { required: false },
    description: { vi: `Mô tả mục ${i}` },
    facts: {},
    gaps: {},
    acs: [],
    questions: [],
    closedQuestions: 0,
    unrewritten: [],
  };
  if (i === 2) base.questions = [issueQuestion()];
  if (i === 3) base.unrewritten = ['p-b3-data'];
  if (i === 7) {
    Object.assign(
      base,
      meta('stale', {
        sources: [
          { piece: 'p-b7', mode: 'rewritten', current: false },
          { piece: 'p-b7-data', mode: 'verbatim', current: true },
        ],
        changes: [
          { piece: 'p-b7', removed: false, oldText: 'B7 bản cũ', newText: 'B7 bản mới', oldCommit: OLD, newCommit: NEW },
          { piece: 'p-b7-data', removed: false, oldText: null, newText: 'B7 data mới', oldCommit: OLD, newCommit: NEW },
        ],
        acks: [{ pieceKey: 'item:B7', note: 'chỉ đổi chính tả', via: 'agent', at: '2026-12-21T09:00:00Z', reviewed: false }],
      }),
    );
  }
  if (i === 8) base.added = 'Bổ sung từ câu trả lời Q5';
  if (i === 9) {
    base.acs = [ac('ac-9', { ...meta('notRewritten', { sources: [{ piece: 'p-ac9', mode: 'verbatim', current: true }] }) })];
  }
  if (i % 15 === 0) base.acs = [ac(`ac-${i}`)];
  return base;
}

function makeBundle(opts: { design: boolean; reading?: boolean; noAcs?: boolean } = { design: true }): SpecBundle {
  const withReading = opts.reading ?? true;
  const nodes: SpecNode[] = [];
  for (let i = 1; i <= N; i++) {
    if (!opts.design) break;
    nodes.push({
      id: `n${i}`,
      bbox: bboxOf(i),
      designId: 'd1',
      zOrder: i,
      badge: i,
      externalKey: `B${i}`,
      itemType: 'Textbox',
      name: { vi: `Mục ${i}`, ja: `項目${i}` },
      sectionId: sectionOf(i),
    });
  }
  const cards = Array.from({ length: N }, (_, k) => card(k + 1, opts.design));
  cards.push({
    ...meta('removed', {
      sources: [{ piece: 'p-roles', mode: 'rewritten', current: false }],
      changes: [{ piece: 'p-roles', removed: true, oldText: 'Chỉ quản lý được xem', newText: null, oldCommit: OLD, newCommit: NEW }],
    }),
    id: 'part-roles',
    kind: 'part',
    key: 'ROLES',
    name: { vi: 'Vai trò và quyền' },
    itemType: null,
    sectionId: null,
    nodeId: null,
    noBoxReason: null,
    detail: null,
    description: { vi: 'Chỉ quản lý' },
    facts: {},
    gaps: {},
    acs: [],
    questions: [],
    closedQuestions: 0,
    unrewritten: [],
  });
  if (opts.noAcs) for (const c of cards) c.acs = [];
  const reading: SpecBundleReading = {
    owned: true,
    source: { ref: 'main', commit: NEW, syncedAt: '2026-12-20T08:00:00Z', repoUrl: REPO },
    counts: { acs: 9, acsTestableNow: 7, openQuestions: 1, stale: 2, notRewritten: 2, notShown: 3, acksWaitingReview: 1 },
    warnings: [{ check: 'stale', key: 'S-OLD', message: 'Đoạn nguồn đã đổi nhưng không có thẻ' }],
    acContext: { vi: 'Người dùng: quản lý. Hôm nay: 2026-12-23.' },
    cards,
    screenGroup: { acs: [], questions: [] },
    screenMeta: meta(),
    pieces,
  };
  return {
    screen: { id: 'scr-orders', name: 'Danh sách đơn', meta: { screenId: 'SCR-07' } },
    designs: opts.design ? [{ id: 'd1', label: 'Chính', imageUrl: DESIGN_URI, width: 1200, height: 1200, order: 0 }] : [],
    sections: [
      { id: 'sec-c', code: 'C', name: { vi: 'Chân trang' }, order: 3 },
      { id: 'sec-a', code: 'A', name: { vi: 'Tìm kiếm' }, order: 1 },
      { id: 'sec-b', code: 'B', name: { vi: 'Kết quả' }, order: 2 },
    ],
    nodes,
    specs: {},
    languages: [
      { code: 'vi', label: 'Tiếng Việt' },
      { code: 'ja', label: '日本語' },
    ],
    lang: 'vi',
    chrome: 'vi',
    mode: 'table',
    ...(withReading ? { reading } : {}),
  } as SpecBundle;
}

let browser: Browser;
let dir: string;
test.beforeAll(async () => {
  browser = await chromium.launch();
  dir = await mkdtemp(path.join(tmpdir(), 'export-table-cards-'));
});
test.afterAll(async () => {
  await browser.close();
  await rm(dir, { recursive: true, force: true });
});

const MOUNT = "SpecViewer.mountSpecViewer(document.getElementById('root'), window.__BUNDLE__)";

// `mountOptions`: viewer options as the app passes them (`?mode=table&filter=…` on the view page).
async function open(bundle: SpecBundle, mountOptions?: string): Promise<{ page: Page; errors: string[] }> {
  const viewerScript = await readFile(VIEWER_IIFE_PATH, 'utf-8');
  let html = renderExportHtml(bundle, viewerScript);
  if (mountOptions) {
    expect(html).toContain(MOUNT);
    html = html.replace(MOUNT, `${MOUNT.slice(0, -1)}, ${mountOptions})`);
  }
  const filePath = path.join(dir, `${Math.random().toString(36).slice(2)}.html`);
  await writeFile(filePath, html, 'utf-8');
  const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(pathToFileURL(filePath).href);
  await expect(page.locator('.sv-root')).toBeVisible();
  return { page, errors };
}

const section = (page: Page, cardId: string, kind: string) =>
  page.locator(`[data-sv-sections="${cardId}"] > .sv-section-row > [data-sv-section="${kind}"]`);
const openSection = (page: Page, cardId: string, kind: string) => section(page, cardId, kind).click();

function inPane(page: Page, selector: string): Promise<boolean> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel)!.getBoundingClientRect();
    const pane = document.querySelector('.sv-read-pane')!.getBoundingClientRect();
    return el.top >= pane.top - 1 && el.top < pane.bottom;
  }, selector);
}

test('header, badges, source and the spec issue', async () => {
  const { page, errors } = await open(makeBundle());
  await expect(page.getByRole('tab', { name: 'Bảng' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('[data-sv-card]')).toHaveCount(N + 1);

  // --- Header: the screen, the sync, and the counts from the block.
  const header = page.locator('.sv-read-header');
  await expect(header).toContainText('SCR-07');
  await expect(header).toContainText('Danh sách đơn');
  await expect(header).toContainText('main @ bbbbbbb');
  await expect(header).toContainText('2026-12-20');
  await expect(header).toContainText('AC test được ngay 7 / 9');

  // The short links are always in the heading; a piece with no URL has none.
  const cardLinks = page.locator('[data-sv-card="n7"] .sv-read-card-head .sv-source-links a');
  await expect(cardLinks).toHaveText(['L10–L12']);
  await expect(cardLinks).toHaveAttribute('href', pieces['p-b7'].url!);
  await expect(page.locator('[data-sv-card="part-roles"] .sv-source-links')).toHaveCount(0);

  // --- Badges.
  const stale = page.locator('[data-sv-card="n7"]');
  const badge = stale.locator('.sv-read-badge.is-stale');
  await expect(badge).toHaveText('Nguồn đã đổi (aaaaaaa → bbbbbbb)');
  await expect(stale).not.toContainText('B7 bản cũ');
  await badge.click();
  await expect(stale.locator('.sv-read-changes')).toContainText('B7 bản cũ');
  await expect(stale.locator('.sv-read-changes')).toContainText('B7 bản mới');
  await expect(stale.locator('.sv-read-changes')).toContainText('không còn bản cũ');
  await expect(page.locator('[data-sv-card="part-roles"] .sv-read-badge.is-removed')).toHaveText('Nguồn đã bị xoá');
  // A card with a piece the rewrite did not cover says so at rest; its text is in the source section.
  await expect(page.locator('[data-sv-card="n3"] .sv-read-card-head .sv-read-badge')).toHaveText('Chưa viết lại');
  await openSection(page, 'n3', 'source');
  await expect(page.locator('[data-sv-card="n3"] .sv-read-source-piece')).toContainText('Chưa viết lại');
  await expect(page.locator('[data-sv-card="n3"] .sv-read-source-piece pre')).toHaveText('B3: định dạng YYYY/MM/DD');

  // --- Source opens in one click: keys, path:lines, links at the commit, the verbatim text.
  await expect(section(page, 'n7', 'source')).toHaveText('Nguồn (2)');
  await expect(stale.locator('.sv-read-source')).toHaveCount(0);
  await openSection(page, 'n7', 'source');
  const source = stale.locator('.sv-read-source');
  await expect(source).toContainText('item:B7');
  const link = source.locator('a', { hasText: `${SPEC_PATH}:L10–L12` });
  const href = await link.getAttribute('href');
  expect(href?.startsWith(REPO)).toBe(true);
  expect(href).toContain(`/blob/${NEW}/`);
  await expect(source.locator('pre')).toHaveText(['| B7 | Mã đơn | Textbox | bắt buộc |', 'B7: tối đa 20 ký tự']);
  // The piece with no URL: its place as text, no link.
  await expect(source).toContainText(`${SPEC_PATH}:L40–L41`);
  await expect(source.locator('a', { hasText: `${SPEC_PATH}:L40–L41` })).toHaveCount(0);
  // Acks and the added reason travel with the source.
  await expect(source).toContainText('Đã xác nhận: chỉ đổi chính tả (agent) · chờ duyệt');
  await expect(section(page, 'n8', 'source')).toHaveText('Nguồn');
  await openSection(page, 'n8', 'source');
  await expect(page.locator('[data-sv-card="n8"] .sv-read-source')).toContainText('Bổ sung từ câu trả lời Q5');

  // --- The spec issue: title, crop, the parts, the question to the BrSE.
  await expect(section(page, 'n2', 'question')).toHaveText('Câu hỏi (1)');
  await openSection(page, 'n2', 'question');
  const q = page.locator('[data-sv-question="q1"]');
  await expect(q).toContainText('Bấm nút Sửa cạnh tên: có sửa được phân loại không?');
  const crop = q.locator('.sv-read-crop');
  await expect(crop).toHaveCount(1);
  expect(await crop.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain('data:image/svg+xml');
  const box = crop.locator('.sv-read-crop-box');
  await expect(box).toBeVisible();
  await expect(box).toHaveCSS('border-top-color', 'rgb(220, 38, 38)');
  await expect(q).toContainText('Bối cảnh');
  await expect(q).toContainText('Màn danh sách đơn cho sửa tên ngay trên dòng.');
  await expect(q).toContainText('Hai bên mâu thuẫn');
  const sides = q.locator('.sv-read-side');
  await expect(sides).toHaveCount(2);
  await expect(sides.nth(0)).toContainText('B2 chỉ đọc');
  await expect(sides.nth(0).locator('a')).toHaveAttribute('href', `${REPO}/blob/${NEW}/${SPEC_PATH}?plain=1#L14-L14`);
  await expect(sides.nth(1)).toContainText('Cho sửa cả phân loại');
  await expect(sides.nth(1).locator('a')).toHaveText(`${SPEC_PATH}:L200-L201`);
  await expect(q).toContainText('Ảnh hưởng');
  await expect(q.locator('.sv-read-issue-part', { hasText: 'Câu hỏi cho BrSE' })).toContainText('Có cho sửa phân loại không?');

  // --- Warnings: a count that opens `check key: message`.
  await header.locator('.sv-read-warnings > summary').click();
  await expect(header.locator('.sv-read-warnings')).toContainText('stale S-OLD: Đoạn nguồn đã đổi nhưng không có thẻ');

  expect(errors).toEqual([]);
});

test('header counts set the filter, which survives a mode switch only until cleared', async () => {
  const { page } = await open(makeBundle());
  await page.locator('.sv-read-header').getByRole('button', { name: /Nguồn đã đổi/ }).click();
  await expect(page.locator('[data-sv-card]')).toHaveCount(2);
  await page.getByRole('button', { name: 'Bỏ lọc' }).click();
  await expect(page.locator('[data-sv-card]')).toHaveCount(N + 1);
  await page.getByRole('tab', { name: 'Khám phá' }).click();
  await page.getByRole('tab', { name: 'Bảng' }).click();
  await expect(page.locator('[data-sv-card]')).toHaveCount(N + 1);
  await page.locator('.sv-read-header').getByRole('button', { name: /Chưa viết lại/ }).click();
  // n3 (unrewritten piece) and n9 (its AC is verbatim).
  await expect(page.locator('[data-sv-card]')).toHaveCount(2);
  await page.getByRole('tab', { name: 'Khám phá' }).click();
  await page.getByRole('tab', { name: 'Bảng' }).click();
  await expect(page.locator('[data-sv-card]')).toHaveCount(2);
});

test('a filter from the options, once cleared, stays cleared across a mode switch', async () => {
  const { page } = await open(makeBundle(), "{ initialMode: 'table', readFilter: 'stale' }");
  await expect(page.locator('[data-sv-card]')).toHaveCount(2);
  await page.getByRole('button', { name: 'Bỏ lọc' }).click();
  await expect(page.locator('[data-sv-card]')).toHaveCount(N + 1);
  await page.getByRole('tab', { name: 'Khám phá' }).click();
  await page.getByRole('tab', { name: 'Bảng' }).click();
  await expect(page.locator('[data-sv-card]')).toHaveCount(N + 1);
});

test('box click scrolls to its card; scrolling the cards moves the spotlight', async () => {
  const { page, errors } = await open(makeBundle());
  expect(await inPane(page, '[data-sv-card="n57"]')).toBe(false);
  await page.getByRole('button', { name: 'B57. Mục 57', exact: true }).click();
  await expect(page.locator('[data-sv-card="n57"]')).toHaveClass(/active/);
  await expect.poll(() => inPane(page, '[data-sv-card="n57"]')).toBe(true);

  await page.evaluate(() => document.querySelector('[data-sv-card="n100"]')!.scrollIntoView({ block: 'start' }));
  await expect(page.locator('.sv-hotspot[aria-pressed="true"]')).toHaveAttribute('aria-label', /^B(99|100|101)\./);
  expect(errors).toEqual([]);
});

test('no design: the cards still show', async () => {
  const { page, errors } = await open(makeBundle({ design: false }));
  await expect(page.locator('.sv-stage')).toHaveCount(0);
  await expect(page.locator('.sv-mode-switch')).toHaveCount(0);
  await expect(page.locator('[data-sv-card]')).toHaveCount(N + 1);
  await openSection(page, 'n2', 'question');
  // The issue has nothing to crop from.
  await expect(page.locator('.sv-read-crop')).toHaveCount(0);
  await expect(page.locator('[data-sv-question="q1"]')).toContainText('Bối cảnh');
  expect(errors).toEqual([]);
});

test('a screen with no ACs still shows the AC context', async () => {
  const { page } = await open(makeBundle({ design: true, noAcs: true }));
  await expect(page.locator('.sv-read-ac-list')).toHaveCount(0);
  await expect(page.locator('.sv-read-header')).toContainText('Bối cảnh chung của AC');
  await page.locator('.sv-read-header .sv-read-ac-context > summary').click();
  await expect(page.locator('.sv-read-header')).toContainText('Người dùng: quản lý. Hôm nay: 2026-12-23.');
});

test('Khám phá and Bảng link the selected item to its source', async () => {
  const bundle = makeBundle();
  // Four places: three links, the fourth behind "+1".
  for (const line of [51, 52, 53]) {
    bundle.reading!.pieces[`x${line}`] = { ...pieces['p-b7'], key: `BR-${line}`, lineStart: line, lineEnd: line, url: `${REPO}/blob/${NEW}/${SPEC_PATH}?plain=1#L${line}` };
    bundle.reading!.cards[6].sources.unshift({ piece: `x${line}`, mode: 'rewritten', current: true });
  }
  // A business rule: on no design, in the rules panel.
  bundle.logic = [{ id: 'part-br', badge: 200, ruleNumber: 1, externalKey: 'BR-1', name: { vi: 'Quy tắc' }, logic: { vi: 'Nội dung' } } as NonNullable<SpecBundle['logic']>[number]];
  bundle.reading!.cards.at(-1)!.id = 'part-br';
  bundle.reading!.cards.at(-1)!.sources = [{ piece: 'p-ac9', mode: 'rewritten', current: true }];
  const { page, errors } = await open(bundle);

  await page.getByRole('tab', { name: 'Khám phá' }).click();
  await expect(page.locator('.sv-logic-item .sv-source-links a')).toHaveText(['L120–L123']);
  await page.locator('.sv-hotspot[data-sv-item="n7"]').focus();
  await page.keyboard.press('Enter');
  const callout = page.locator('.sv-callout-card .sv-source-links');
  await expect(callout.locator('a')).toHaveText(['L10–L12', 'L53', 'L52']);
  await callout.getByRole('button').click();
  await expect(callout.locator('a')).toHaveText(['L10–L12', 'L53', 'L52', 'L51']);

  await page.getByRole('tab', { name: 'Bảng' }).click();
  const link = page.locator('[data-sv-card="n7"] .sv-read-card-head .sv-source-links a').first();
  await expect(link).toHaveAttribute('href', pieces['p-b7'].url!);
  // The card's own Enter handler must not swallow the link's.
  await page.context().route('https://github.com/**', (route) => route.fulfill({ body: 'ok' }));
  await link.focus();
  const popup = page.waitForEvent('popup');
  await page.keyboard.press('Enter');
  expect((await popup).url()).toBe(pieces['p-b7'].url!);
  expect(errors).toEqual([]);
});

test('a bundle with no reading block (a customer export) has no source link in any mode', async () => {
  const { page } = await open(makeBundle({ design: true, reading: false }));
  await page.getByRole('tab', { name: 'Khám phá' }).click();
  await page.locator('.sv-hotspot[data-sv-item="n7"]').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.sv-callout-card')).toBeVisible();
  await expect(page.locator('.sv-source-links')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Bảng' }).click();
  await expect(page.locator('.sv-row.active')).toHaveCount(1);
  await expect(page.locator('.sv-source-links')).toHaveCount(0);
});

test('two modes only, with or without a reading block', async () => {
  for (const reading of [true, false]) {
    const { page } = await open(makeBundle({ design: true, reading }));
    await expect(page.locator('.sv-mode-switch').getByRole('tab')).toHaveText(['Khám phá', 'Bảng']);
  }
});

test('a link that is not http(s) never becomes an href (issue sides and source pieces)', async () => {
  const bundle = makeBundle();
  const reading = bundle.reading!;
  const q = reading.cards[1].questions[0];
  q.issue!.sides = [
    { label: 'Xấu', quote: 'bên một', url: 'javascript:alert(1)', where: null },
    { label: 'Dữ liệu', quote: 'bên hai', url: 'data:text/html,<script>alert(1)</script>', where: 'nơi khác' },
  ];
  reading.pieces['p-b7'] = { ...reading.pieces['p-b7'], url: 'JavaScript:alert(1)' };
  const { page, errors } = await open(bundle);
  await openSection(page, 'n2', 'question');
  await openSection(page, 'n7', 'source');
  const sides = page.locator('[data-sv-question="q1"] .sv-read-side');
  await expect(sides).toHaveCount(2);
  await expect(sides.nth(0)).toContainText('bên một');
  // No link at all; a side with a place keeps it as text.
  await expect(sides.locator('a')).toHaveCount(0);
  await expect(sides.nth(1)).toContainText('nơi khác');
  await expect(page.locator('[data-sv-card="n7"]')).toContainText(`${SPEC_PATH}:L10–L12`);
  const hrefs = await page.locator('a[href]').evaluateAll((as) => as.map((a) => a.getAttribute('href') ?? ''));
  expect(hrefs.filter((h) => /^\s*(javascript|data):/i.test(h))).toEqual([]);
  expect(errors).toEqual([]);
});

test('an AC waits visibly only on an open question', async () => {
  const bundle = makeBundle();
  const c = bundle.reading!.cards[14];
  c.acs = [
    ac('ac-open', { wait: { key: 'Q4', status: 'open' } }),
    ac('ac-answered', { wait: { key: 'Q5', status: 'answered' } }),
    ac('ac-closed', { wait: { key: 'Q6', status: 'closed' } }),
  ];
  const { page } = await open(bundle);
  await openSection(page, 'n15', 'ac');
  await expect(page.locator('[data-sv-ac="ac-open"] .sv-read-wait')).toHaveText('Chờ Q4');
  await expect(page.locator('[data-sv-ac="ac-answered"] .sv-read-wait')).toHaveCount(0);
  await expect(page.locator('[data-sv-ac="ac-closed"] .sv-read-wait')).toHaveCount(0);
  await expect(page.locator('[data-sv-ac="ac-closed"]')).not.toContainText('Chờ');
});

test('source text with `<!--<script>` and `</script>` inside still mounts', async () => {
  const bundle = makeBundle();
  const text = 'a <!--<script>x</script> b \u2028 c \u2029 d';
  bundle.reading!.pieces['p-b3-data'] = { ...bundle.reading!.pieces['p-b3-data'], text };
  const { page, errors } = await open(bundle);
  await openSection(page, 'n3', 'source');
  await expect(page.locator('[data-sv-card="n3"] .sv-read-source-piece pre')).toHaveText(text);
  expect(errors).toEqual([]);
});

test('sections are closed at rest and open one by one', async () => {
  const { page, errors } = await open(makeBundle());
  await expect(page.locator('[data-sv-ac]')).toHaveCount(0);
  await expect(page.locator('[data-sv-question]')).toHaveCount(0);
  // An item with nothing to say has no section at all.
  await expect(page.locator('[data-sv-sections="n10"]')).toHaveCount(0);
  const btn = section(page, 'n15', 'ac');
  await expect(btn).toHaveText('AC (1)');
  await expect(btn).toHaveAttribute('aria-expanded', 'false');
  await btn.click();
  await expect(btn).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('[data-sv-ac="ac-15"]')).toContainText('Đã đăng nhập');
  await expect(page.locator('[data-sv-ac]')).toHaveCount(1);
  // Opening a section is not picking the item.
  await expect(page.locator('[data-sv-card="n15"]')).not.toHaveClass(/active/);
  expect(errors).toEqual([]);
});

test('a changed AC marks its closed section, an open question marks its own', async () => {
  const { page } = await open(makeBundle());
  await expect(section(page, 'n9', 'ac')).toHaveClass(/is-changed/);
  await expect(section(page, 'n15', 'ac')).not.toHaveClass(/is-changed/);
  await expect(section(page, 'n2', 'question')).toHaveClass(/is-waiting/);
  await openSection(page, 'n9', 'ac');
  await expect(page.locator('[data-sv-ac="ac-9"] .sv-read-badge.is-not-rewritten')).toHaveText('Chưa viết lại');
  await expect(page.locator('[data-sv-ac="ac-9"] .sv-read-ac-head .sv-source-links a')).toHaveText(['L120–L123']);
  // The AC's own source, one level down.
  await page.locator('[data-sv-ac="ac-9"] .sv-read-own-source > summary').click();
  await expect(page.locator('[data-sv-ac="ac-9"] .sv-read-source-piece pre')).toHaveText('AC-9 nguyên văn');
});

test('an AC on two items shows on both', async () => {
  const bundle = makeBundle();
  bundle.reading!.cards[14].acs[0].alsoOn = ['n16'];
  const { page } = await open(bundle);
  await openSection(page, 'n15', 'ac');
  await openSection(page, 'n16', 'ac');
  await expect(page.locator('[data-sv-card="n15"] [data-sv-ac="ac-15"]')).toContainText('Cũng áp dụng cho B16');
  await expect(page.locator('[data-sv-card="n16"] [data-sv-ac="ac-15"]')).toContainText('Cũng áp dụng cho B15');
});

test('a suggested AC says so', async () => {
  const bundle = makeBundle();
  bundle.reading!.cards[14].acs[0].suggested = true;
  const { page } = await open(bundle);
  await openSection(page, 'n15', 'ac');
  await expect(page.locator('[data-sv-ac="ac-15"] .sv-read-ac-head')).toContainText('Đề xuất, chưa xác nhận');
});

test('Mở hết opens all, one section closes alone, the button resets, a reload remembers', async () => {
  const { page, errors } = await open(makeBundle());
  const all = page.locator('.sv-open-all');
  await expect(all).toHaveText('Mở hết');
  await all.click();
  await expect(all).toHaveText('Thu gọn hết');
  await expect(page.locator('[data-sv-section][aria-expanded="false"]')).toHaveCount(0);
  const acs = await page.locator('[data-sv-ac]').count();
  expect(acs).toBeGreaterThan(5);
  await openSection(page, 'n15', 'ac');
  await expect(page.locator('[data-sv-ac]')).toHaveCount(acs - 1);
  await all.click();
  await expect(page.locator('[data-sv-section][aria-expanded="true"]')).toHaveCount(0);
  await all.click();
  await expect(page.locator('[data-sv-ac]')).toHaveCount(acs);
  await page.reload();
  await expect(page.locator('.sv-open-all')).toHaveText('Thu gọn hết');
  await expect(page.locator('[data-sv-ac]')).toHaveCount(acs);
  // It stays in reach while reading.
  await page.evaluate(() => document.querySelector('[data-sv-card="n100"]')!.scrollIntoView({ block: 'start' }));
  expect(await inPane(page, '.sv-open-all')).toBe(true);
  expect(errors).toEqual([]);
});

test('Mở hết works with storage blocked', async () => {
  const { page, errors } = await open(makeBundle());
  await page.addInitScript(() => Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked'); } }));
  await page.reload();
  await page.locator('.sv-open-all').click();
  await expect(page.locator('[data-sv-ac="ac-15"]')).toBeVisible();
  expect(errors).toEqual([]);
});

test('a filter opens the sections it matches', async () => {
  const { page } = await open(makeBundle(), "{ initialMode: 'table', readFilter: 'notRewritten' }");
  await expect(page.locator('[data-sv-card]')).toHaveCount(2);
  await expect(section(page, 'n3', 'source')).toHaveAttribute('aria-expanded', 'true');
  await expect(section(page, 'n9', 'ac')).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('button', { name: 'Bỏ lọc' }).click();
  await expect(section(page, 'n9', 'ac')).toHaveAttribute('aria-expanded', 'false');
});

function withRules(bundle: SpecBundle): SpecBundle {
  const rule = (id: string, n: number) => ({ id, badge: 200 + n, ruleNumber: n, name: { vi: `Quy tắc ${n}` }, logic: { vi: `Nội dung quy tắc ${n}` } });
  bundle.logic = [rule('r1', 1), rule('r2', 2)];
  const target = (n: number) => ({ kind: 'node' as const, label: { vi: `BR-${n}` }, name: { vi: `Quy tắc ${n}` }, code: `BR-${n}`, broken: false, exported: true, screenId: 'scr-orders', isRule: true });
  bundle.refs = {
    targets: { 'node:r1': target(1), 'node:r2': target(2) },
    outgoing: { 'node:n5': ['node:r1'] },
    incoming: { 'node:n5': [{ from: 'node:r2', label: { vi: 'Quy tắc 2' }, context: {} }, { from: 'flow:f1', label: { vi: 'Luồng tìm đơn' }, context: {} }] },
  } as unknown as SpecBundle['refs'];
  if (bundle.reading) {
    const base = bundle.reading.cards.at(-1)!;
    for (const l of bundle.logic) bundle.reading.cards.push({ ...base, ...meta(), id: l.id, key: `BR-${l.ruleNumber}`, name: l.name, description: l.logic });
  }
  return bundle;
}

test('related rules: both directions, and a click goes to the rule', async () => {
  const { page, errors } = await open({ ...withRules(makeBundle()), showCodesDefault: true });
  await expect(section(page, 'n5', 'rule')).toHaveText('BR liên quan (2)');
  await openSection(page, 'n5', 'rule');
  const rows = page.locator('[data-sv-sections="n5"] .sv-section-rule');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('BR-1');
  await expect(rows.nth(1)).toContainText('Nội dung quy tắc 2');
  await rows.nth(1).getByRole('button').click();
  await expect.poll(() => inPane(page, '[data-sv-card="r2"]')).toBe(true);
  await expect(page.locator('.sv-return-pill')).toBeVisible();
  expect(errors).toEqual([]);
});

test('rules: a group of Table with a block, the panel above without one', async () => {
  const { page } = await open(withRules(makeBundle()));
  await expect(page.locator('.sv-logic')).toHaveCount(0);
  await expect(page.locator('[data-sv-group="parts"] .sv-section-heading')).toHaveText('Quy tắc màn');
  await page.getByRole('tab', { name: 'Khám phá' }).click();
  await expect(page.locator('.sv-logic')).toHaveCount(1);

  const customer = await open(withRules(makeBundle({ design: true, reading: false })));
  await expect(customer.page.locator('.sv-logic')).toHaveCount(1);
  await expect(customer.page.locator('[data-sv-section]')).toHaveText(['BR liên quan (2)']);
  await openSection(customer.page, 'n5', 'rule');
  await expect(customer.page.locator('.sv-section-rule')).toHaveCount(2);
  await expect(customer.page.locator('.sv-row.active')).toHaveCount(0);
});

test('a screen with no source says nothing about one', async () => {
  const bundle = makeBundle();
  const r = bundle.reading!;
  Object.assign(r, { owned: false, source: null, warnings: [], pieces: {} });
  r.cards = r.cards.map((c) => ({ ...c, ...meta(), unrewritten: [], acs: c.acs.map((a) => ({ ...a, ...meta() })) }));
  Object.assign(r.cards[3], { nodeId: null, unconfirmed: true });
  const { page } = await open(bundle);
  const header = page.locator('.sv-read-header');
  await expect(header).toContainText('AC test được ngay 7 / 9');
  await expect(header).toContainText('Câu hỏi mở: 1');
  for (const text of ['Nguồn', 'nguồn', 'Chưa viết lại', 'chờ duyệt']) await expect(header).not.toContainText(text);
  await expect(page.locator('[data-sv-section="source"]')).toHaveCount(0);
  await expect(page.locator('[data-sv-card="n4"]')).toContainText('Chưa xác nhận vị trí');
  await expect(page.locator('[data-sv-card="n4"]')).not.toContainText('Không có trên thiết kế');
});

/** Opens an item in Khám phá. */
async function explore(page: Page, id: string) {
  await page.getByRole('tab', { name: 'Khám phá' }).click();
  await page.locator(`.sv-hotspot[data-sv-item="${id}"]`).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.sv-callout-card')).toBeVisible();
}

test('Khám phá: the state badge and its before/after text', async () => {
  const { page, errors } = await open(makeBundle());
  await explore(page, 'n7');
  const callout = page.locator('.sv-callout-card');
  const badge = callout.locator('.sv-read-badge');
  await expect(badge).toHaveText('Nguồn đã đổi (aaaaaaa → bbbbbbb)');
  await badge.click();
  await expect(callout.locator('.sv-read-changes')).toContainText('B7 bản cũ');
  // Another item starts with its own state, the panel closed.
  await page.locator('.sv-tour-btn.primary').click();
  await expect(callout.locator('.sv-read-badge')).toHaveCount(0);
  await expect(callout.locator('.sv-read-changes')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('Khám phá: sections closed at rest, closed again on the next item, whatever Table shows', async () => {
  const { page } = await open(makeBundle(), "{ initialMode: 'table', readFilter: 'stale' }");
  await page.locator('.sv-open-all').click();
  await explore(page, 'n15');
  await expect(section(page, 'n15', 'ac')).toHaveAttribute('aria-expanded', 'false');
  await openSection(page, 'n15', 'ac');
  await expect(page.locator('.sv-callout-card [data-sv-ac="ac-15"]')).toContainText('Đã đăng nhập');
  await page.locator('.sv-tour-btn.primary').click();
  await expect(page.locator('.sv-callout-card h2')).toContainText('Mục 16');
  await page.locator('.sv-tour-btn').first().click();
  await expect(section(page, 'n15', 'ac')).toHaveAttribute('aria-expanded', 'false');
});

test('Khám phá: a related rule is not listed again as a mention', async () => {
  const { page } = await open(withRules(makeBundle()));
  await explore(page, 'n5');
  await expect(section(page, 'n5', 'rule')).toHaveText('BR liên quan (2)');
  const mentions = page.locator('.sv-callout-card .sv-backlinks');
  await expect(mentions.locator('li')).toHaveCount(1);
  await expect(mentions).toContainText('Luồng tìm đơn');
});

test('Khám phá: with every section open the card stays in the stage and keeps its buttons', async () => {
  const bundle = withRules(makeBundle());
  const c = bundle.reading!.cards[4];
  c.acs = Array.from({ length: 12 }, (_, i) => ac(`many-${i}`));
  c.questions = [issueQuestion()];
  c.sources = [{ piece: 'p-b7', mode: 'rewritten', current: true }];
  const { page } = await open(bundle);
  await explore(page, 'n5');
  for (const kind of ['ac', 'question', 'rule', 'source']) await openSection(page, 'n5', kind);
  const fits = () =>
    page.evaluate(() => {
      const card = document.querySelector('.sv-callout-card')!.getBoundingClientRect();
      const wrap = document.querySelector('.sv-stage-wrap')!.getBoundingClientRect();
      const next = document.querySelector('.sv-tour-btn.primary')!.getBoundingClientRect();
      const body = document.querySelector('.sv-callout-body')!;
      return { inside: card.top >= wrap.top - 1 && card.bottom <= wrap.bottom + 1, nav: next.bottom <= card.bottom, scrolls: body.scrollHeight > body.clientHeight, wide: body.scrollWidth <= body.clientWidth + 1 };
    });
  await expect.poll(fits).toEqual({ inside: true, nav: true, scrolls: true, wide: true });
});

test('Khám phá in a customer file has related rules and nothing else', async () => {
  const { page } = await open(withRules(makeBundle({ design: true, reading: false })));
  await explore(page, 'n5');
  await expect(page.locator('.sv-callout-card [data-sv-section]')).toHaveText(['BR liên quan (2)']);
  await expect(page.locator('.sv-callout-card .sv-read-badge')).toHaveCount(0);
});

test('a card with no spec says so', async () => {
  const bundle = withRules(makeBundle());
  const empty = { detail: null, description: {}, facts: {}, gaps: {} };
  Object.assign(bundle.reading!.cards[9], empty);
  // Shown only verbatim: its badge says that, it is not "no spec".
  Object.assign(bundle.reading!.cards[10], empty, { state: 'notRewritten' });
  Object.assign(bundle.reading!.cards.at(-1)!, empty);
  const { page } = await open(bundle);
  await expect(page.locator('[data-sv-card="n10"] .sv-unspecified')).toHaveText('Chưa spec');
  await expect(page.locator('[data-sv-card="r2"] .sv-unspecified')).toHaveText('Chưa có nội dung');
  await expect(page.locator('.sv-unspecified')).toHaveCount(2);
});

test('Khám phá: a rule that only Table holds opens there', async () => {
  const bundle = withRules(makeBundle());
  // r2 is a draft: a card, but not in the published rules.
  bundle.logic = bundle.logic!.slice(0, 1);
  const { page, errors } = await open(bundle);
  await explore(page, 'n5');
  await openSection(page, 'n5', 'rule');
  await page.locator('.sv-callout-card .sv-section-rule').nth(1).getByRole('button').click();
  await expect(page.getByRole('tab', { name: 'Bảng' })).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => inPane(page, '[data-sv-card="r2"]')).toBe(true);
  await page.locator('.sv-return-pill').click();
  await expect(page.locator('.sv-callout-card h2')).toContainText('Mục 5');
  expect(errors).toEqual([]);
});

test('following a rule the filter hides clears the filter; going back restores it', async () => {
  const bundle = withRules(makeBundle());
  Object.assign(bundle.reading!.cards[4], { state: 'stale' });
  const { page } = await open(bundle, "{ initialMode: 'table', readFilter: 'stale' }");
  await expect(page.locator('[data-sv-card="r2"]')).toHaveCount(0);
  const kept = await page.locator('[data-sv-card]').count();
  await openSection(page, 'n5', 'rule');
  await page.locator('[data-sv-sections="n5"] .sv-section-rule').nth(1).getByRole('button').click();
  await expect.poll(async () => (await page.locator('[data-sv-card="r2"]').count()) === 1 && inPane(page, '[data-sv-card="r2"]')).toBe(true);
  await page.locator('.sv-return-pill').click();
  await expect(page.locator('[data-sv-card]')).toHaveCount(kept);
});

test('a published rule with no card (the AC context) is named, not a dead button', async () => {
  const bundle = withRules(makeBundle());
  bundle.reading!.cards = bundle.reading!.cards.filter((c) => c.id !== 'r1');
  const { page } = await open(bundle);
  await openSection(page, 'n5', 'rule');
  const row = page.locator('[data-sv-sections="n5"] .sv-section-rule').first();
  await expect(row).toContainText('Quy tắc 1');
  await expect(row.getByRole('button')).toHaveCount(0);
});

test('Khám phá: Escape closes the callout from inside a section', async () => {
  const { page } = await open(makeBundle());
  await explore(page, 'n15');
  await openSection(page, 'n15', 'ac');
  await page.keyboard.press('Escape');
  await expect(page.locator('.sv-callout-card')).toHaveCount(0);
});

test('Thu gọn hết closes everything with a filter on; a new filter opens its matches again', async () => {
  const { page } = await open(makeBundle(), "{ initialMode: 'table', readFilter: 'notRewritten' }");
  const all = page.locator('.sv-open-all');
  await all.click();
  await expect(all).toHaveText('Thu gọn hết');
  await all.click();
  await expect(page.locator('[data-sv-section][aria-expanded="true"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Bỏ lọc' }).click();
  await page.locator('.sv-read-header').getByRole('button', { name: /Chưa viết lại/ }).click();
  await expect(section(page, 'n9', 'ac')).toHaveAttribute('aria-expanded', 'true');
});

test('choosing a design brings its cards, and it stays chosen while they are read', async () => {
  const bundle = makeBundle();
  bundle.designs.push({ ...bundle.designs[0], id: 'd2', label: 'Hộp thoại', order: 1 });
  for (const n of bundle.nodes) if (n.badge > 60 && n.badge <= 100) n.designId = 'd2';
  const { page, errors } = await open(bundle);
  const tab = page.getByRole('tab', { name: /^Hộp thoại/ });
  await tab.click();
  await expect.poll(() => inPane(page, '[data-sv-card="n61"]')).toBe(true);
  await page.waitForTimeout(700);
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await page.locator('.sv-read-pane').hover();
  for (let i = 0; i < 4; i++) {
    await page.mouse.wheel(0, 40);
    await page.waitForTimeout(80);
    await expect(tab).toHaveAttribute('aria-selected', 'true');
  }
  expect(errors).toEqual([]);
});
