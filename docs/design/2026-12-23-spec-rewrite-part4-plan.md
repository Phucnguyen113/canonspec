# Spec rewrite, part 4: reading mode, source page and the reading export — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A developer or QA reads a rewritten screen in the viewer as cards (design on the left, cards on the right, ACs under their item, spec issues in five parts with a crop), sees each element's source and whether the source moved on, and can get the same view as an HTML file; the person sees every sync, every screen's stale and not-rewritten counts, and the acks waiting for review on one project page.

**Architecture:** The server builds one optional block, `SpecBundle.reading`, from the reading layer and the source layer (`apps/web/src/lib/reading/bundle-block.ts` for content, `bundle-sources.ts` for links, states and pieces). It holds the cards in display order with their ACs, questions and source references, and a dictionary of the source pieces they cite. The viewer gets a third mode, **Đọc** (`'read'`), shown only when the bundle has that block. It reuses Table mode's design panel, extracted into a shared component. The view page always builds the block. The HTML export builds it only when the person picks "Bản đọc cho dev/QA". A new project page `/projects/[id]/source` lists syncs, per-screen counts linking into the filtered reading mode, the last sync's per-screen status, and the acks waiting for review, with a button that marks them reviewed.

**Tech Stack:** Preact viewer (`packages/viewer`, vitest pure tests, Vite `es` + `iife` builds), shared contract (`packages/shared`, vitest), Next.js 16 app (`apps/web`, Prisma, vitest unit with DB, Playwright export tests in `src/lib/export/__tests__`).

**Spec:** `docs/design/2026-12-22-spec-rewrite-design.md` §5.5 (card layout), §5.9 (reading mode and source page), §5.4 (states), §11 (acks waiting for review, Rulings 20–23). The 1b layout it keeps: `docs/design/2026-12-14-reading-mode-design.md`.

## Global Constraints

- One viewer build serves the app and the export. Every bundle field added here is optional: a bundle without `reading` renders exactly as today, with no Đọc tab (old exports keep working).
- The viewer never parses source text or decides staleness: everything it shows (card order, state, links, crop box, counts) comes from the server-built block. The viewer only groups, filters and renders.
- Author text is rendered through `SpecText` (elements only, never `innerHTML`). Source piece text is shown as preformatted plain text (`<pre>`), never parsed.
- A link to GitHub is built only by `sourceUrl()` and only when the repo URL starts with `https://` or `http://`; otherwise no link (the text and `path:lines` still show).
- Reading mode wording (Vietnamese chrome; `en` and `ja` get their own translations): mode tab `Đọc`; switches `Nguồn` and `Chữ Nhật`; badges `Nguồn đã đổi (abc1234 → def5678)` (yellow), `Nguồn đã bị xoá` (red), `Chưa viết lại` (grey); header `AC test được ngay x / y`; wait label `Chờ Qn`; the leftovers group `Màn hình`; the parts tab `Quy tắc màn`; the five issue parts `Bối cảnh`, `Hai bên mâu thuẫn`, `Ảnh hưởng`, `Câu hỏi cho BrSE`. Commits are shown as 7 characters.
- Card order (§5.5.1): code + name (Vietnamese; the other language's name only with `Chữ Nhật` on), item type, description, open questions, facts (required / default / min / max / format chips first, then `facts`), spec gap, ACs, source line (only with `Nguồn` on).
- Screen parts after the item cards, in `READING_PARTS` order (`ROLES`, `DEFAULTS`, `COMMON`, `ERRORS`, `RELATED`, `GLOSSARY`, `HISTORY`), then other rule nodes by rule number, then the rest by badge. `AC_CONTEXT` is not a card: its text heads every card's AC list, expanded on the first card that has ACs and collapsed on the others.
- Nothing of the screen disappears from reading mode (1b anti-goal): every item, part, AC and question of the screen appears exactly once. A card whose item has no box goes to the end of its area. An AC goes under its first target in card order, or under `Màn hình` when it has no target. A question goes under its item or part, or under `Màn hình` when it has no node.
- Client material never enters the repo: tests use invented data or the synthetic `ssot` fixture.
- Web tests: `pnpm --filter web test:unit` and `pnpm --filter web test:mcp` never run at the same time. Judge web unit runs as "no new failures" (known: `ac/test-results-import`; MCP: `design-revisions replace_design_html`). Build the viewer (`pnpm --filter @canonspec/viewer build`) before any web test that loads it.
- Each task ends with a commit on `phucrr/spec-rewrite`, message ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Decisions made in this plan (builder's calls within the design; listed for the person)

- **P1. Reading mode only where there is a source layer.** The Đọc tab appears when the screen has source pieces (`bundle.reading` present). Screens made by hand keep Explore and Table only (1b wanted it everywhere; YAGNI until asked).
- **P2. The reading block is its own card list.** It does not go through `bundle.nodes`, so items without a box and parts still in `draft` are cards too. A card points at its `SpecNode` (`nodeId`) only when the node is on the design, for the highlight.
- **P3. The export carries the reading block only when the person asks for it.** The option is "Bản đọc cho dev/QA (kèm nguồn, câu hỏi, link GitHub)" on the screen and project export pages, `?reading=1` on the download routes. With it the file opens in Đọc, holds questions and source text, and leaves out the separate AC section (ACs are in the cards). Without it the customer export is unchanged. Shared-spec refs stay scrubbed in both (customer refs).
- **P4. Markdown tables only in reading mode.** `parseSpecMarkdown(src, { tables: true })` reads pipe tables. The authoring editor and the flow export keep the old parser output, so their round-trip is untouched.
- **P5. The source page shows the last sync's per-screen status, error and unclaimed count.** The report stores no line ranges, so there are no unclaimed lines; the CLI output has them.
- **P6. A person marks acks reviewed on the source page** (one button per ack, one for all shown). The agent still never does (§11).
- **P7. Deep link into reading mode:** `/screens/[id]/view?mode=read&filter=stale|notRewritten`; the viewer gets `initialMode` and `readFilter` options.

## Review Focus

1. **A screen with source pieces and no design** (`designs: []`, the spec arrived before the design): the Đọc tab still shows, with cards and no design panel. Pinned in Task 5 (Playwright, `no design`).
2. **Things that fit no card:** an item with no box, an AC with two targets or none, a question about a part or about nothing. Each must appear exactly once. Pinned in Task 2 (`every AC and question appears exactly once`).
3. **No commit or no web repo:** a sync that read uncommitted files (`dirty`, commit null), a non-GitHub or non-http `origin` (`git@…`, `javascript:`), or a stale piece whose old text is not stored (`oldText: null`). There should be no link, no crash, and the words "không còn bản cũ" shown. Pinned in Task 1 (`sourceUrl` schemes) and Task 3 (`dirty sync`, `old text unknown`).
4. **A real-size screen:** about 100 cards, 170 ACs and 650 pieces. Each piece's text is in the bundle once (dictionary, not per element), and focus follows the scroll without jank. Pinned in Task 3 (`a piece cited twice is stored once`) and Task 5 (Playwright with 120 cards).
5. **Old bundles and customer exports:** a bundle without `reading` renders with no Đọc tab, and a customer export without the option holds no `reading` key and no question text. Pinned in Task 4 (`no reading → no tab`) and Task 7 (`customer export has no reading`).

---

### Task 1: The bundle contract, the table Markdown and the safe source link

**Files:**
- Create: `packages/shared/reading-bundle.ts`
- Modify: `packages/shared/specbundle.schema.ts` (`reading?`, `mode` gains `'read'`), `packages/shared/index.ts`, `packages/shared/spec-markdown.ts`, `packages/shared/source-url.ts`
- Test: `packages/shared/__tests__/spec-markdown-table.test.ts`, `packages/shared/__tests__/source-url.test.ts`

**Interfaces:**
- Produces (all in `reading-bundle.ts`, exported from the package):

```ts
export type ReadingState = 'current' | 'stale' | 'removed' | 'notRewritten';
/** One source piece a reading element cites; keyed by the piece's db id in `SpecBundleReading.pieces`. */
export interface ReadingPiece { key: string; scope: string; path: string; lineStart: number; lineEnd: number; url: string | null; text: string; removed: boolean }
export interface ReadingSourceRef { piece: string; mode: 'verbatim' | 'rewritten' | 'dropped' | 'added'; current: boolean }
/** A changed piece of a stale element: text when the link was written, and now. */
export interface ReadingChange { piece: string; removed: boolean; oldText: string | null; newText: string | null; oldCommit: string | null; newCommit: string | null }
export interface ReadingAck { pieceKey: string; note: string; via: 'agent' | 'ui'; at: string; reviewed: boolean }
export interface ReadingMeta { state: ReadingState; sources: ReadingSourceRef[]; added: string | null; changes: ReadingChange[]; acks: ReadingAck[] }
export interface ReadingAc extends ReadingMeta { id: string; key: string | null; title: string | null; given: string; when: string; then: string; wait: { key: string; status: string } | null }
export interface ReadingIssueSideView { label: string; quote: string; url: string | null; where: string | null /* "path:L10-L12" */ }
export interface ReadingIssueView { title: string; context: string; sides: ReadingIssueSideView[]; impact: string; crop: { designId: string; bbox: BBoxPercent } | null }
export interface ReadingQuestion extends ReadingMeta { id: string; key: string; status: string; priority: string; body: Loc; answer: Loc; issue: ReadingIssueView | null }
export interface ReadingCard extends ReadingMeta {
  id: string; kind: 'item' | 'part'; key: string | null; name: Loc; itemType: ItemType | null;
  sectionId: string | null; nodeId: string | null; noBoxReason: string | null;
  detail: { required: boolean; min?: string; max?: string; default?: string; formatPlaceholder?: string } | null;
  description: Loc; facts: Loc; gaps: Loc;
  acs: ReadingAc[]; questions: ReadingQuestion[]; closedQuestions: number;
  /** Pieces of this card still shown only verbatim in an owned screen (design §5.3 "data:B4" case). */
  unrewritten: string[];
}
export interface SpecBundleReading {
  owned: boolean;
  source: { ref: string | null; commit: string | null; syncedAt: string; repoUrl: string | null } | null;
  counts: { acs: number; acsTestableNow: number; openQuestions: number; stale: number; notRewritten: number; notShown: number; acksWaitingReview: number };
  warnings: { check: string; key: string; message: string }[];
  acContext: Loc | null;
  cards: ReadingCard[];
  screenGroup: { acs: ReadingAc[]; questions: ReadingQuestion[] };
  screenMeta: ReadingMeta;
  pieces: Record<string, ReadingPiece>;
}
export const EMPTY_META: ReadingMeta; // { state: 'current', sources: [], added: null, changes: [], acks: [] }
/** Reading-mode filters, shared by the viewer options and the view page's `?filter=`. */
export type ReadFilter = 'stale' | 'notRewritten';
```
- Produces: `SpecMdBlock` gains `{ t: 'table'; head: SpecMdInline[][]; rows: SpecMdInline[][][] }`, emitted only when `parseSpecMarkdown(src, { tables: true })`.
- Produces: `sourceUrl()` returns null unless `repoUrl` matches `/^https?:\/\//i`.

- [ ] **Step 1: Write the failing tests**

`spec-markdown-table.test.ts`: `'| a | b |\n|---|---|\n| 1 | **2** |'` with `{ tables: true }` gives one `table` block, `head` texts `['a','b']`, second row cell holding a `strong`. Without the option, the same input gives the blocks it gives today (assert they are equal to the current output, captured with `parseSpecMarkdown(src)` before the change, stored as a literal). A pipe line with no separator row stays a paragraph. A table followed by a list gives `[table, ul]`. Pipes inside a code span (`` `a | b` ``) in a row do not split the cell.

`source-url.test.ts` (extend): `git@github.com:x/y.git`, `javascript:alert(1)` and `''` repo URLs give `null`; `https://github.com/x/y` still gives the `#L3-L5` link.

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm --filter @canonspec/shared test -- spec-markdown-table source-url`
Expected: FAIL. There is no `table` block, and the `javascript:` URL returns a link.

- [ ] **Step 3: Implement the types, the `tables` option and the scheme check**

`parseSpecMarkdown(src: string, opts?: { tables?: boolean }): SpecMdBlock[]`. A table is a header row, a separator row (`|---|` with optional `:`), then rows, all starting with `|`. Cells are split on `|` outside backticks and run through `parseSpecInline`. `SpecBundle.mode: 'explore' | 'table' | 'read'`, `SpecBundle.reading?: SpecBundleReading`. The existing switch statements over `SpecMdBlock` elsewhere (`spec-markdown-doc.ts`, `render-flow-html.ts`, `packages/viewer/src/spec-text.tsx`) must still compile: they never receive a table, so give them a `table` branch that renders each row as a paragraph of its cells joined by ` | `.

- [ ] **Step 4: Run the tests and typecheck**

Run: `pnpm --filter @canonspec/shared test && pnpm --filter @canonspec/shared exec tsc --noEmit && pnpm --filter web exec tsc --noEmit && pnpm --filter @canonspec/viewer typecheck`
Expected: PASS, no type errors.

- [ ] **Step 5: Commit** — `feat(shared): reading block contract, opt-in Markdown tables, http(s)-only source links`

---

### Task 2: The reading block, content half (cards, ACs, questions, issues)

**Files:**
- Create: `apps/web/src/lib/reading/bundle-block.ts`
- Modify: `apps/web/src/lib/build-bundle.ts` (option `reading?: boolean`)
- Test: `apps/web/tests/unit/reading/bundle-block.test.ts` (uses `screen-fixture.ts`: `base`, `atCommit`, and the write helpers the other reading tests use)

**Interfaces:**
- Consumes: Task 1 types; `READING_PARTS`, `AC_CONTEXT` (`@canonspec/shared`); `ReadingIssue` stored in `Question.issue`.
- Produces: `buildReadingContent(tx: PrismaTx, args: { screenDbId: string; onDesign: ReadonlySet<string> }): Promise<SpecBundleReading | undefined>`. It returns `undefined` when the screen has no `SourcePiece` (scope = its `screenId`). Every `ReadingMeta` is `EMPTY_META`, `pieces` is `{}`, and `owned`, `source` and the counts it cannot know are filled by Task 3. It fills `counts.acs`, `counts.acsTestableNow` (same rule as `runReadingChecks`: no wait question, or one not `open`) and `counts.openQuestions`.
- Produces: `buildBundle(screenId, { …, reading?: boolean })`. With `reading: true` the returned bundle has `reading` when the screen has a source layer, and `onDesign` is the set of `bundle.nodes` ids.

- [ ] **Step 1: Write the failing tests**

In `bundle-block.test.ts`:
- `no source layer → undefined`: a screen made with `createTestScreen` gives no `reading`.
- `card order`: after `writeReadingScreenCore` (as `write-screen.test.ts` calls it) with items `A1`, `B1`, a third item `B2` without a box, and parts `ERRORS`, `ROLES`, `AC_CONTEXT`, `BR-1`, `cards.map(c => c.key)` is `['A1', 'B1', 'B2', 'ROLES', 'ERRORS', 'BR-1']`. `acContext.vi` is the `AC_CONTEXT` text. `B2.nodeId` is null, `B1.nodeId` is B1's node id.
- `card content`: `B1` has `facts.vi`, `gaps.vi`, `description.vi` = what was written, `detail.max === '100'`, and `name` with both `vi` and `ja`.
- `every AC and question appears exactly once`: add a verbatim AC with targets `A1` and `B1`, an AC with no target, a question about part `ERRORS` and a screen question. Collect every AC id and question id over `cards[*].acs`, `cards[*].questions` and `screenGroup`. Each AC and question of the screen in the DB is there exactly once. The two-target AC is under `A1`, and the no-target AC is in `screenGroup.acs`.
- `AC fields`: `AC-2.1` has `title`, `wait: { key: 'Q1', status: 'open' }`, and `given` holding a Markdown table verbatim. `counts.acsTestableNow` counts it out while Q1 is open.
- `closed questions`: a closed question about `B1` is not in `B1.questions`; `B1.closedQuestions === 1`.
- `issue crop`: an `I-1` about `B1` gives `issue.crop = { designId: B1's design id, bbox: B1's bbox }`. An issue with `box: { designKey: 'list', … }` and no node gives that box on the design whose `externalKey` is `list`. A side with a piece gives `where: 'path:L<start>-L<end>'` and a `url`. A side with `url` keeps it and has `where: null`.

- [ ] **Step 2: Run to see them fail**

Run: `pnpm --filter web test:unit -- tests/unit/reading/bundle-block.test.ts`
Expected: FAIL, because `buildReadingContent` does not exist.

- [ ] **Step 3: Implement `buildReadingContent` and wire `buildBundle`**

One query per table: nodes with spec and section, ACs with targets and wait question, questions of the screen, and designs for `designKey`. Cards are item nodes (`specScope 'node'`) in section order, then badge, with box-less items last in their section. Then come part and rule nodes (`specScope 'screen'`) in the order of the Global Constraints, leaving out `AC_CONTEXT`. ACs are placed by `order` then `number`. Issue `url` for a piece side: `sourceUrl({ repoUrl: newest finished sync's repoUrl, commit: side.commit, path, lineStart, lineEnd })`. In `buildBundle`, run it inside `prisma.$transaction(…)` only when `reading` is set; add the card, AC and question texts to the refs `texts` under keys `reading:<id>`, so refs inside them resolve.

- [ ] **Step 4: Run the tests**

Run: `pnpm --filter web test:unit -- tests/unit/reading/bundle-block.test.ts tests/unit/build-bundle.test.ts`
Expected: PASS. `build-bundle.test.ts` is unchanged and still passes, because without `reading` the bundle is identical.

- [ ] **Step 5: Commit** — `feat(web): reading block content — cards, parts, ACs, questions, issues with crop`

---

### Task 3: The reading block, source half (links, states, changes, acks, header)

**Files:**
- Create: `apps/web/src/lib/reading/bundle-sources.ts`
- Modify: `apps/web/src/lib/reading/status.ts` (`StaleDetail` gains `elementId: string`, additive), `apps/web/src/lib/reading/bundle-block.ts` (calls it)
- Test: `apps/web/tests/unit/reading/bundle-sources.test.ts`

**Interfaces:**
- Consumes: `scopeSource`, `readingStatus`, `newestFinishedSync`, `isOwningLink` (`status.ts`); `runReadingChecks` (`checks/index.ts`); `listSourceAcks` (`ack.ts`); `sourceUrl`.
- Produces: `attachSources(tx: PrismaTx, block: SpecBundleReading, args: { projectId: string; screenDbId: string; screenId: string }): Promise<SpecBundleReading>`. It fills `owned`, `source` (newest finished sync: `ref`, `commit`, `finishedAt` ISO, `repoUrl`), and `counts.stale` / `notRewritten` / `notShown` / `acksWaitingReview`. It fills `warnings` (from `runReadingChecks`), `pieces` (every piece any element of the screen cites, own scope or `''`, with `url` from its `pin`), and each element's `ReadingMeta`, including `screenMeta` for the screen's own links. It also fills each card's `unrewritten`.
- State rule per element: `removed` if a `rewritten` link's piece is removed; else `stale` if a `rewritten` link is not current; else `notRewritten` if `owned` and the element has no owning link; else `current`. `changes` come from `readingStatus().stale` matched by `elementId`. `acks` are the element's `SourceAck` rows, newest first, with `reviewed = reviewedAt !== null`.

- [ ] **Step 1: Write the failing tests**

- `states after a sync`: write the reading layer at `C1` (fixture), import `atCommit(b, C2, { texts: { 'item:B1': 'changed' }, without: ['BR-x'] })`, where `BR-x` is a piece a written part links. `B1.state === 'stale'` and its one change has `oldText` = the C1 text, `newText: 'changed'`, `oldCommit: C1`, `newCommit: C2`. The part linking `BR-x` is `removed`. An untouched item is `current`. A verbatim AC is `notRewritten`. `counts.stale` equals the number of stale and removed elements from `readingStatus`.
- `unrewritten inside a card`: `B1` written with `sources: ['item:B1']` only. `B1.unrewritten` holds the piece ids of `data:B1` and `display:B1`, and `pieces[id].text` is their verbatim text.
- `a piece cited twice is stored once`: two ACs both citing `AC-2`. `Object.keys(pieces)` has `AC-2`'s id once, and both ACs' `sources` point at it.
- `dirty sync`: import with `dirty: true`. The pieces of that import have `url: null`, and `source.commit` is the recorded HEAD.
- `old text unknown`: delete the revision rows of a stale piece before building. The change has `oldText: null` and nothing throws.
- `acks`: `ackSourceChange` on `B2` with a note. `B2.acks[0]` has `note`, `via: 'agent'` and `reviewed: false`; after `markSourceAcksReviewed`, `reviewed: true`. `counts.acksWaitingReview` goes 1 → 0.
- `header`: `source.ref`, `source.commit === C2`, and `warnings` equals `runReadingChecks(…).warnings` mapped to `{ check, key, message }`.

- [ ] **Step 2: Run to see them fail**

Run: `pnpm --filter web test:unit -- tests/unit/reading/bundle-sources.test.ts`
Expected: FAIL, because `attachSources` does not exist.

- [ ] **Step 3: Implement `attachSources` and call it at the end of `buildReadingContent`**

Read `scopeSource` once and pass it to `readingStatus` (its `loaded` argument), so the pieces are loaded a single time.

- [ ] **Step 4: Run the reading tests**

Run: `pnpm --filter web test:unit -- tests/unit/reading`
Expected: PASS (the existing status, checks and cycle tests are unchanged by the additive `elementId`).

- [ ] **Step 5: Commit** — `feat(web): reading block sources — states, changes, acks, pieces once, header counts`

---

### Task 4: Viewer — the shared design panel and the Đọc mode with its cards

**Files:**
- Create: `packages/viewer/src/stage-panel.tsx` (moved from `modes/table.tsx`), `packages/viewer/src/modes/read.tsx`, `packages/viewer/src/read-model.ts`, `packages/viewer/src/read-card.tsx`
- Modify: `packages/viewer/src/modes/table.tsx` (uses `StagePanel`), `packages/viewer/src/App.tsx`, `packages/viewer/src/index.ts`, `packages/viewer/types.d.ts`, `packages/viewer/src/i18n.ts`, `packages/viewer/src/styles.ts`, `packages/viewer/src/spec-text.tsx` (`tables` prop renders `table` blocks)
- Test: `packages/viewer/src/__tests__/read-model.test.ts`

**Interfaces:**
- Consumes: `SpecBundleReading` and the related types (Task 1).
- Produces: `StagePanel` props `{ bundle, lang, activeDesignId, activeNodeId, revealAll, onSelectNode(designId, nodeId) }`. The design image with spotlight, zoom and hotspots is lifted out of Table mode without behaviour change.
- Produces: `readTabs(reading: SpecBundleReading, sections: SpecSection[], filter: ReadFilter | null): ReadTab[]` where `ReadFilter` is Task 1's and `type ReadTab = { id: string; label: Loc | 'parts' | 'screen'; cards: ReadingCard[]; screen?: { acs: ReadingAc[]; questions: ReadingQuestion[] } }`. One tab per section with item cards, in section order. Item cards with no section go in a tab `'none'` placed before the parts. Then `'parts'` if any part card exists, then `'screen'` if `screenGroup` is non-empty. A filter keeps a card when the card, one of its ACs or one of its questions has that state (`stale` also keeps `removed`). Empty tabs are dropped.
- Produces: `ViewerOptions` gains `initialMode?: 'read'` and `readFilter?: ReadFilter` (also in `types.d.ts`).

- [ ] **Step 1: Write the failing tests** (`read-model.test.ts`, a hand-built `SpecBundleReading`)

- `tabs follow sections, then parts, then screen`.
- `filter stale keeps a card whose AC is stale` and drops an all-current card. `filter notRewritten` likewise.
- `no reading → no tab` is a pure helper `hasReadMode(bundle)` that is false without `bundle.reading`.
- `empty screen group → no screen tab`.

- [ ] **Step 2: Run to see them fail**

Run: `pnpm --filter @canonspec/viewer test -- read-model`
Expected: FAIL, because the module is missing.

- [ ] **Step 3: Implement**

- Extract `StagePanel` first and run the Playwright export suite (Step 4 command) before going on: it must stay green unchanged.
- `ReadMode` layout follows 1b: `StagePanel` on the left (sticky); on the right, a header (Task 5 fills it), the area tabs (click scrolls to the tab's group; the active tab follows the scroll), then the groups. Clicking a box scrolls to its card (`data-sv-item=<nodeId>`). An IntersectionObserver on cards with `nodeId` sets the active node to the topmost visible card. Stacked on narrow screens: the design on top, the cards below.
- `ReadCard` renders the card order from the Global Constraints. Each AC shows its key and title, then Given / When / Then through `SpecText` with `tables`, and a `Chờ Qn` chip when it has `wait`. Each question shows key, status, body and answer. Closed questions appear as a count, `+N câu đã đóng`. `acContext` heads each card's AC list: open on the first card with ACs, `<details>` closed on the others.
- `Chữ Nhật` switch: shown when the bundle has a second language, labelled from that language (`t.otherNameToggle(label)`; vi chrome with `ja` reads `Chữ Nhật`). It shows `name[other]` beside the name and is kept in `safeStorage` like `showCodes`.
- In `App`, mode becomes `'explore' | 'table' | 'read'`. The Đọc tab shows only when `hasReadMode`. The start mode is `options.initialMode` if allowed, else `bundle.mode` if allowed, else `'explore'`. With no design, Đọc still renders (cards only). Explore and Table keep today's "no design" note.

- [ ] **Step 4: Run viewer tests, build, and the export browser suite**

Run: `pnpm --filter @canonspec/viewer test && pnpm --filter @canonspec/viewer typecheck && pnpm --filter @canonspec/viewer build && pnpm --filter web exec playwright test`
Expected: PASS (the existing stage-navigation, no-design and self-contained suites unchanged).

- [ ] **Step 5: Commit** — `feat(viewer): Đọc mode — shared design panel, cards by area, ACs and questions under their item`

---

### Task 5: Viewer — header, Nguồn switch, badges, spec issues with crop

**Files:**
- Create: `packages/viewer/src/read-source.tsx`, `packages/viewer/src/read-issue.tsx`, `packages/viewer/src/crop.ts`
- Modify: `packages/viewer/src/modes/read.tsx`, `packages/viewer/src/read-card.tsx`, `packages/viewer/src/i18n.ts`, `packages/viewer/src/styles.ts`
- Test: `packages/viewer/src/__tests__/crop.test.ts`, `apps/web/src/lib/export/__tests__/read-mode.test.ts` (Playwright, hand-built bundle through `renderExportHtml` + the IIFE, as `stage-navigation.test.ts` does)

**Interfaces:**
- Consumes: Task 4 components; `ReadingMeta`, `ReadingIssueView`, `pieces`.
- Produces: `cropView(design: { width: number; height: number }, bbox: BBoxPercent, pad?: number): { frame: BBoxPercent; box: BBoxPercent }`. `frame` is the crop as fractions of the design: the bbox grown by `pad` (default 0.04 of the larger side), clamped to [0,1], and at least 0.15 wide and tall. `box` is the bbox inside the frame, as fractions of the frame.

- [ ] **Step 1: Write the failing tests**

`crop.test.ts`: a centred bbox gives a frame holding it, with `box` inside [0,1]. A bbox at the right edge gives `frame.x + frame.w === 1` (clamped). A tiny bbox (0.01) gives a frame at least 0.15 on each side.

`read-mode.test.ts` (Playwright, bundle with `mode: 'read'` and a `reading` block of 120 item cards over 3 sections, one stale card, one removed part, one verbatim AC, one issue with a crop, a GitHub repo URL and one piece whose `url` is null):
- the Đọc tab is selected and the header reads `AC test được ngay` with `x / y` from `counts`;
- with `Nguồn` off no `path:lines` text is visible; on, the stale card shows its piece key and `path:L…`, the link `href` starts with the repo URL and holds `/blob/<commit>/`, and clicking the key opens the verbatim text in a `<pre>`; the piece with `url: null` shows `path:lines` with no link;
- the stale card shows `Nguồn đã đổi (aaaaaaa → bbbbbbb)`; expanding it shows the old and new text; a change with `oldText: null` shows `không còn bản cũ`;
- the removed part shows `Nguồn đã bị xoá` and the verbatim AC `Chưa viết lại`;
- the issue shows its title, the crop (an element with the design as background and a red-framed box), `Bối cảnh`, the two sides each with quote and link, `Ảnh hưởng`, and the body under `Câu hỏi cho BrSE`;
- clicking a box on the design scrolls its card into view; scrolling to the 100th card moves the spotlight to its node;
- `no design`: the same bundle with `designs: []` still shows the cards;
- `no reading → no tab`: today's fixture bundle has no Đọc tab.

- [ ] **Step 2: Run to see them fail**

Run: `pnpm --filter @canonspec/viewer test -- crop && pnpm --filter @canonspec/viewer build && pnpm --filter web exec playwright test read-mode`
Expected: FAIL.

- [ ] **Step 3: Implement**

The header shows the screen code and name, `source.ref @ commit` with its date, `AC test được ngay x / y`, open questions, stale, not rewritten, not shown, and acks waiting review. A warnings count opens a list of `check key: message`. Header counts that are not zero are buttons that set the read filter (`stale` and `notRewritten`). `Nguồn` (kept in `safeStorage`) shows each element's `ReadSource` line: piece keys (`mode` other than `verbatim` marked), `path:Lstart–Lend` with its link, and a click on a key toggling the `<pre>`. An `added` element shows its reason, and acks are listed as `Đã xác nhận: <note> (agent|người) · chờ duyệt|đã duyệt`. `unrewritten` pieces of a card show as a grey `Chưa viết lại` block with their text. The crop uses `cropView` over the design image (CSS background size and position), with the box outlined in red.

- [ ] **Step 4: Run the tests**

Run: `pnpm --filter @canonspec/viewer test && pnpm --filter @canonspec/viewer build && pnpm --filter web exec playwright test`
Expected: PASS.

- [ ] **Step 5: Commit** — `feat(viewer): reading header, Nguồn switch, stale/removed/not-rewritten badges, spec issues with crop`

---

### Task 6: View page — build the block and open Đọc from a link

**Files:**
- Modify: `apps/web/src/app/[locale]/projects/[projectId]/screens/[screenId]/view/page.tsx`, `apps/web/src/components/viewer-mount.tsx`
- Test: `apps/web/tests/unit/view-reading-params.test.ts`

**Interfaces:**
- Consumes: `buildBundle(…, { reading: true })` (Task 2); `ViewerOptions.initialMode` / `readFilter` (Task 4).
- Produces: `parseReadParams(sp: { mode?: string; filter?: string }): { initialMode?: 'read'; readFilter?: ReadFilter }` in `apps/web/src/lib/reading/read-params.ts`. Anything other than `mode=read` gives `{}`, and an unknown filter is dropped.

- [ ] **Step 1: Write the failing test.** `?mode=read&filter=stale` gives both; `?mode=read&filter=x` gives only `initialMode`; `?mode=table` gives `{}`.
- [ ] **Step 2: Run** `pnpm --filter web test:unit -- tests/unit/view-reading-params.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The page calls `buildBundle(screenId, { …, reading: true })` and passes `parseReadParams(searchParams)` through `ViewerMount` to `mountSpecViewer`. When the screen has a reading block, the page adds a link `Trang nguồn` to `/projects/[id]/source` next to the export link (message key in `ViewPage`, in vi, en and ja).
- [ ] **Step 4: Run** the test, then `pnpm --filter web exec tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit** — `feat(web): view page builds the reading block and opens Đọc from ?mode=read&filter=`

---

### Task 7: The reading export

**Files:**
- Modify: `apps/web/src/lib/export/build-html.ts`, `apps/web/src/lib/export/build-project-zip.ts`, `apps/web/src/app/[locale]/projects/[projectId]/screens/[screenId]/export/download/route.ts`, `apps/web/src/app/[locale]/projects/[projectId]/screens/[screenId]/export/page.tsx`, `apps/web/src/app/[locale]/projects/[projectId]/export/page.tsx`, `apps/web/src/app/[locale]/projects/[projectId]/export/download/route.ts`, `apps/web/messages/{vi,en,ja}.json`
- Test: `apps/web/tests/unit/export-reading.test.ts`

**Interfaces:**
- Consumes: `buildBundle(…, { reading: true, mode: 'read' })`.
- Produces: `buildExportHtml(screenId, lang, nav?, refs?, extras?, opts?: { reading?: boolean })`. With `reading`, the bundle is built with `reading: true` and `mode: 'read'` when the screen has a source layer, and the caller passes no `acceptanceCriteria` extra. The project zip options gain `reading?: boolean`, applied to every screen.

- [ ] **Step 1: Write the failing tests.** On the fixture screen written through the reading core:
  - `reading export holds the block`: the HTML holds `"mode":"read"`, the screen's card keys, a piece's text, and no `sv-export-ac` section.
  - `customer export has no reading`: without the option there is no `"reading"` key and no question body text, and `buildExportHtml` with `opts: { reading: false }` is byte-equal to the call with `opts` absent (the existing export tests pin today's output).
  - `a screen with no source layer` exported with `reading: true` has no `reading` key and keeps its AC section.
- [ ] **Step 2: Run** `pnpm --filter @canonspec/viewer build && pnpm --filter web test:unit -- tests/unit/export-reading.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The download routes read `?reading=1`. Both export pages get a checkbox labelled "Bản đọc cho dev/QA (kèm nguồn, câu hỏi, link GitHub)" (en and ja translated) with a one-line hint that the file shows questions and source text. The checkbox is shown only when the project has a source sync.
- [ ] **Step 4: Run** the test, `pnpm --filter web test:unit -- tests/unit/export-ac.test.ts tests/unit/project-export-preflight.test.ts`, and the Playwright export suite. Expected: PASS.
- [ ] **Step 5: Commit** — `feat(web): reading export for dev/QA — Đọc mode with sources, opt-in per export`

---

### Task 8: The source page and reviewing acks

**Files:**
- Create: `apps/web/src/lib/reading/source-overview.ts`, `apps/web/src/lib/actions/source-acks.ts`, `apps/web/src/app/[locale]/projects/[projectId]/source/page.tsx`, `apps/web/src/components/source-acks-list.tsx`
- Modify: `apps/web/src/app/[locale]/projects/[projectId]/page.tsx` (link `Nguồn spec` when the project has a sync), `apps/web/src/lib/usage/registry.ts` (page `source` and action `markSourceAcksReviewedAction`), `apps/web/messages/{vi,en,ja}.json`
- Test: `apps/web/tests/unit/reading/source-overview.test.ts`

**Interfaces:**
- Consumes: `readingStatus`, `listSourceAcks`, `markSourceAcksReviewed`, `newestFinishedSync`.
- Produces:

```ts
export type SourceOverview = {
  syncs: { id: string; ref: string | null; commit: string | null; dirty: boolean; finishedAt: string | null; exitCode: number | null }[]; // newest first, at most 20
  last: { project: { status: string; error?: string }; screens: { screenId: string; status: string; error?: string; unclaimed: number }[] } | null;
  screens: { screenDbId: string; screenId: string; name: string; owned: boolean; stale: number; staleDropped: number; notRewritten: number; notShown: number; acks: number; acs: number; acsTestableNow: number }[];
  project: { stale: number; notRewritten: number; notShown: number; acks: number };
  acks: SourceAckView[]; // waiting for review, whole project
};
export async function loadSourceOverview(projectId: string): Promise<SourceOverview | null>; // null: the project has no sync
```
- Produces: `markSourceAcksReviewedAction(projectId: string, ackIds: string[]): Promise<{ reviewed: number } | { error: string }>`, which requires the editor role.

- [ ] **Step 1: Write the failing tests.**
  - `no sync → null`.
  - `counts per screen` after the fixture's write at C1 and import at C2 equal `readingStatus` for that screen. `last.screens` mirrors the stored report (`status`, `unclaimed`). `syncs[0].commit === C2`.
  - `acks`: one agent ack shows in `acks`; after `markSourceAcksReviewedAction` as an editor it is gone and `reviewedById` is set; a viewer-role user gets `{ error }` and nothing changes.
- [ ] **Step 2: Run** `pnpm --filter web test:unit -- tests/unit/reading/source-overview.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The page has three blocks. The first lists the syncs: ref, short commit, date, dirty flag and exit code. The second is a screen table: code + name, owned, stale, not rewritten, not shown, acks, ACs testable `x / y`. Non-zero stale and not-rewritten counts link to `/screens/[id]/view?mode=read&filter=stale|notRewritten`. Under it come the last sync's failed or blocked screens with their error, and screens with unclaimed text with the count. The third lists acks waiting review: element, piece, note, via, date, a `Đã xem` button per ack and `Đánh dấu tất cả đã xem`. Access matches other project pages (`requireProjectPage`); buttons only show for editors. The page is recorded with `recordPageView('source', { projectId })`.
- [ ] **Step 4: Run** the test, `pnpm --filter web test:unit -- tests/unit/access tests/unit/usage`, and `pnpm --filter web exec tsc --noEmit`. Expected: PASS (registry drift and access coverage know the new page and action).
- [ ] **Step 5: Commit** — `feat(web): project source page — syncs, per-screen counts into Đọc, acks reviewed by a person`

---

### Task 9: End-to-end run, results and docs

**Files:**
- Modify: `docs/design/2026-12-22-spec-rewrite-design.md` (§7 "Part 4 results", §12 "Decisions for part 4" = P1–P7, §5.9 points to them)

- [ ] **Step 1: Fixture run on a throwaway install** (same recipe as parts 1–3: temp `CANONSPEC_HOME`, `pnpm --filter canonspec build`, temp git repo with the fixture as `specs-x/`, v1 then v2). Import at v1, write sc0101 through `canonspec call write_reading_screen` (the parts 2–3 hand input), import at v2. Open `/view?mode=read` and `/source` and take screenshots with Playwright. Check against Review Focus 1–5 and the Task 5 assertions by eye: card order, badges, `Nguồn`, crop, the filter links from the source page, and the ack review button. Download the reading export and open it from `file://` with the network off.
- [ ] **Step 2: Real screen, local only.** On the existing real-screen install (the rewritten real screen from parts 2–3), open Đọc and record numbers only: bundle size, export size, time to first render, and whether focus follows the scroll. Nothing is copied into the repo and no screenshot is committed.
- [ ] **Step 3: Full checks.** Run `pnpm --filter @canonspec/shared test`, `pnpm --filter @canonspec/viewer test`, `pnpm --filter web test:unit` (alone), `pnpm --filter web test:mcp` (alone), `pnpm --filter web exec playwright test`, `pnpm --filter canonspec test`, `pnpm --filter web exec tsc --noEmit`. Expected: no new failures beyond the known ones.
- [ ] **Step 4: Write the results and P1–P7 into the design**, then delete the throwaway install and temp repo.
- [ ] **Step 5: Commit** — `docs: spec rewrite part 4 results and decisions`
