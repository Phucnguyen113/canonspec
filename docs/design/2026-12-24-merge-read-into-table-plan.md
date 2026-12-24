# Merge Read into Table Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two viewer modes, Explore and Table, both with collapsed AC / question / BR / source sections per item; the Đọc mode is removed.

**Architecture:** The server builds `SpecBundle.reading` for every screen on the view page, with or without a source. Table renders the block's cards (today's Read layout, sections collapsed); without a block it keeps today's rows plus a BR section. Section content and open/closed rules are pure functions; one component renders them in both modes.

**Tech Stack:** TypeScript, Preact (`packages/viewer`), Next.js + Prisma (`apps/web`), Vitest, Playwright.

**Spec:** `docs/design/2026-12-24-merge-read-into-table-design.md`

## Global Constraints

- Section labels (vi): `AC (n)`, `Câu hỏi (n)`, `BR liên quan (n)`, `Nguồn (n)`. An empty section is not rendered. All closed at rest. en and ja get their own translations.
- Buttons: `Mở hết` / `Thu gọn hết`. Second-target note: `Cũng áp dụng cho …`. Suggested position: `Chưa xác nhận vị trí`.
- State badges are never inside a closed section only: a stale AC or question also marks its section's label.
- A customer export gains only `BR liên quan`, from rules already in the file. It has no `reading` key.
- The dev/QA export still needs source pieces. A hand-made screen never gets the block in an export.
- No database change. No new dependency in `packages/viewer`.
- `packages/viewer/types.d.ts` stays in sync with `src/index.ts`.
- `apps/web` uses the built viewer: run `pnpm --filter @canonspec/viewer build` before every Playwright run.
- Do not run the unit and MCP suites at the same time (shared test database).
- Keep the existing `sv-read-*` class names; renaming them is churn with no gain.

## Review Focus

1. **An AC with two targets, one left out of the spec:** `Cũng áp dụng cho` never names the excluded item. Task 1.
2. **A rule that mentions the item and is mentioned by it:** listed once. A rule never lists itself. Task 2.
3. **`Mở hết`, then one section closed by hand:** only that one closes; pressing the button again resets all. Task 3.
4. **Browser storage blocked:** `Mở hết` still works for the session. Task 3.
5. **The block failed to build on the view page:** Table falls back to today's rows and the rules panel returns. Task 3.

## File map

| File | Responsibility |
|---|---|
| `packages/shared/reading-bundle.ts` | two new optional fields |
| `apps/web/src/lib/reading/bundle-block.ts`, `lib/build-bundle.ts` | block without a source; the fields; fallback codes |
| `packages/viewer/src/item-details.ts` (new) | pure: ACs, rules, counts, default open |
| `packages/viewer/src/item-sections.tsx` (new) | the collapsed sections |
| `packages/viewer/src/modes/table-cards.tsx` (from `modes/read.tsx`) | Table when there is a block |
| `packages/viewer/src/modes/table.tsx` | Table without a block |
| `packages/viewer/src/modes/explore.tsx`, `App.tsx`, `read-*.tsx` | use the above |

---

### Task 1: Server — the block for every screen

**Files:** Modify `packages/shared/reading-bundle.ts`, `apps/web/src/lib/reading/bundle-block.ts`, `apps/web/src/lib/build-bundle.ts`, `apps/web/src/app/[locale]/projects/[projectId]/screens/[screenId]/view/page.tsx`. Test `apps/web/tests/unit/reading/bundle-block.test.ts`.

**Interfaces — Produces:**
- `ReadingAc.alsoOn?: string[]`: ids of the other cards the AC targets, in card order; absent when none. The AC object still sits once, under its first card.
- `ReadingCard.unconfirmed?: true`: an item with a box and a design whose `anchorStatus` is not `confirmed`.
- `buildReadingContent(tx, { screenDbId, onDesign, withoutSource?: boolean })`. Default `false` keeps today's `undefined` for a screen with no source pieces.
- `ReadingAc.key` is `externalKey ?? 'AC-<number>'`. `ReadingCard.key` is `externalKey`, else the badge number for an item, else `BR-<ruleNumber>` or `BL-<badge>` for a rule (as `logicCodeLabel`).

- [ ] **Step 1: Write failing tests**
  - `two targets`: an AC on A1 and B1 → in A1's `acs` with `alsoOn: [<B1 id>]`; not in B1's `acs`; `counts.acs` unchanged.
  - `excluded target`: with B1 `include: false`, `alsoOn` is absent.
  - `hand-made screen`: `createTestScreen` with one item, one rule and one AC, no external keys. With `withoutSource: true`: `source` null, `warnings` `[]`, `pieces` `{}`, every state `current`, keys `1`, `BR-1`, `AC-1`. Without it: `undefined`.
  - `hand-made screen in an imported project`: `source` is still null.
  - `suggested anchor`: `unconfirmed` is `true` and `nodeId` is null.
  - `buildBundle` on the hand-made screen: `reading: 'view'` gives the block; `reading: 'export'` gives none.
- [ ] **Step 2:** `pnpm --filter web test:unit tests/unit/reading/bundle-block.test.ts` → the new tests fail.
- [ ] **Step 3: Implement.** Skip `attachSources` when the screen has no pieces. `buildReading` passes `withoutSource: use === 'view'`. The view page's source link tests `bundle.reading?.source`.
- [ ] **Step 4:** Run the same command plus `tests/unit/reading/bundle-sources.test.ts tests/unit/export-reading.test.ts`, then `pnpm typecheck` → pass.
- [ ] **Step 5: Commit** — `feat(reading): the view page builds the block for every screen`

### Task 2: Viewer — what an item's sections hold

**Files:** Create `packages/viewer/src/item-details.ts`, `packages/viewer/src/__tests__/item-details.test.ts`.

**Interfaces — Consumes:** Task 1's fields. **Produces:**

```ts
export type SectionKind = 'ac' | 'question' | 'rule' | 'source';
export function cardAcs(reading: SpecBundleReading, cardId: string): ReadingAc[];
export function otherTargets(reading: SpecBundleReading, ac: ReadingAc, cardId: string): ReadingCard[];
export function relatedRules(bundle: SpecBundle, nodeId: string): RefKey[];
export function otherBacklinks(bundle: SpecBundle, nodeId: string): SpecBundleBacklink[];
export function cardMatchesSection(card: ReadingCard, acs: ReadingAc[], kind: SectionKind, filter: ReadFilter): boolean;
export function defaultOpen(o: { openAll: boolean; filter: ReadFilter | null; matches: boolean }): boolean;
```

- [ ] **Step 1: Write failing tests**
  - `cardAcs`: own ACs, then those whose `alsoOn` holds the card. `otherTargets` from B1's side returns A1, and the reverse.
  - `relatedRules`: outgoing refs under `node:<id>` and `reading:<id>` whose target `isRule` and is not broken, then incoming refs from rules of this bundle (`bundle.logic`, or `part` cards). Each once; never `node:<nodeId>` itself; `[]` when `bundle.refs` is absent.
  - `otherBacklinks`: the incoming list minus what `relatedRules` returned.
  - `cardMatchesSection`: a stale AC → `ac`; a stale question → `question`; a stale card, or `unrewritten` pieces with `notRewritten` → `source`; `rule` is always false.
  - `defaultOpen`: `openAll || (filter !== null && matches)`.
- [ ] **Step 2:** `pnpm --filter @canonspec/viewer test` → fails, module missing.
- [ ] **Step 3: Implement.** `cardMatchesSection` and `read-model.ts`'s `cardMatches` share one `metaMatches`; export it from `read-model.ts`.
- [ ] **Step 4:** Same command → pass.
- [ ] **Step 5: Commit** — `feat(viewer): pure rules for an item's ACs, related rules and sections`

### Task 3: Viewer — Table takes over from Đọc

**Files:** Create `item-sections.tsx`. Rename `modes/read.tsx` → `modes/table-cards.tsx`. Modify `App.tsx`, `modes/table.tsx`, `read-card.tsx`, `read-header.tsx`, `read-source.tsx`, `read-model.ts`, `return-point.ts`, `index.ts`, `types.d.ts`, `i18n.ts`, `styles.ts`, `logic-panel.tsx`, `packages/shared/specbundle.schema.ts`. In `apps/web`: `components/viewer-mount.tsx`, `lib/reading/read-params.ts`, `lib/export/build-html.ts`, `source/page.tsx`, `messages/{vi,en,ja}.json`. Test `read-model.test.ts`, `view-reading-params.test.ts`, `source-page-labels.test.ts`, `export-reading.test.ts`; rename `lib/export/__tests__/read-mode.test.ts` → `table-cards.test.ts`.

**Interfaces — Consumes:** Task 2. **Produces:**

```ts
// item-sections.tsx
export interface SectionsState { openAll: boolean; epoch: number; filter: ReadFilter | null }
export const SectionsContext: Context<SectionsState>;
export function ItemSections(props: { nodeId: string; lang: string; t: ViewerLabels }): JSX.Element | null;
// types that change
type ViewMode = 'explore' | 'table';        // also SpecBundle.mode and ReturnPoint.mode
initialMode?: 'table';                      // ViewerOptions, AppProps, ViewerMount
parseReadParams(sp): { initialMode?: 'table'; readFilter?: ReadFilter };
```

- [ ] **Step 1: Write failing unit tests**
  - `parseReadParams`: `mode=read` and `mode=table` both give `initialMode: 'table'`, with the filter when valid; no mode gives `{}`.
  - `startMode`: `initialMode`, else the bundle's mode, else Explore; no design but a block → `table`.
  - The dev/QA export's bundle has `mode: 'table'`. The source page note no longer names `Đọc` / `Read mode` / `閲覧モード` and names `t.modeTable`.
- [ ] **Step 2: Write failing Playwright tests** in `table-cards.test.ts`. Keep the existing cases, opening Table instead of Đọc. Replace the `Nguồn` switch steps, and turn `no reading → no tab` into `two modes only` (with and without a block). Add:
  - `sections are closed at rest`: labels with counts are visible, no AC text in the DOM; a click on `AC (1)` shows it.
  - `source opens in one click`: `Nguồn (2)` shows the verbatim text, places and ack note.
  - `a stale AC marks its closed section`.
  - `an AC on two items` shows on both, with `Cũng áp dụng cho`.
  - `Mở hết`: opens all; closing one closes only that one; the button again resets; the choice survives a reload; it works with `localStorage` throwing.
  - `filter opens the matching sections`.
  - `rules`: with a block, the group `Quy tắc màn` is in Table and `.sv-logic` only in Explore; without a block, `.sv-logic` shows above Table.
  - `hand-made block` (`source: null`): no sync line, source counts or filters; AC and question counts stay; `Chưa xác nhận vị trí` shows for `unconfirmed`.
- [ ] **Step 3:** `pnpm --filter @canonspec/viewer test`; then build and `pnpm --filter web exec playwright test src/lib/export/__tests__/table-cards.test.ts` → the new tests fail.
- [ ] **Step 4: Implement `ItemSections`.**
  - Each section is a real `<button aria-expanded>`. Its content renders only when open, which keeps a dense screen light. Clicks and keys inside do not select the row.
  - Local open state starts at `defaultOpen(...)` and resets when `epoch` changes (button or filter pressed).
  - An open question highlights the `Câu hỏi` label. Closed questions stay a count inside it; a card with only closed ones still shows the section.
  - A rule row shows code, name and text, and opens the rule on click (`openItem`).
  - The `Nguồn` section holds `ReadSource` and the unrewritten pieces with their text visible. Its count is the number of distinct pieces; with none, it still shows when there is an added reason or an ack. An AC's or question's own source is a nested closed `Nguồn` line.
- [ ] **Step 5: Implement Table.**
  - `App` renders `TableCards` when `bundle.reading` is set, else `TableMode`; it owns `SectionsContext` and `ReadContext`. `showSource` and the `Nguồn` switch go.
  - `Mở hết` is stored under `sv.tableOpenAll` through `safeStorage`, and sits in the sticky tab bar so it does not scroll away. The bar shows even with one tab.
  - A card shows name, badge, line links, chips, description, facts and gaps at rest, then `ItemSections`. A card with `unrewritten` pieces shows the `Chưa viết lại` badge.
  - Keep from Read: scroll-follow, the 400 ms delay before reporting the active item, the Japanese switch, `openItem` staying in Table. Keep from Table: the copy-link button on the active card, the design tag when there are several designs, the item counts line and the rule strip.
  - `TableMode` rows (no block) get `ItemSections`, which there can only hold `rule`.
  - Without a design, only Table is offered when there is a block.
- [ ] **Step 6: Remove** the `read` value, `hasReadMode`, `modeRead`, `readSourceToggle` and unused styles. Links on the source page use `mode=table`. `git grep -nE "'read'|modeRead|hasReadMode|mode=read" packages apps ':!*test*'` finds only `read-params.ts`.
- [ ] **Step 7:** Run Step 3's commands, `tables.test.ts`, `stage-navigation.test.ts`, `self-contained.test.ts`, `project-export.test.ts`, `no-design-viewer.test.ts`, the three unit files, `pnpm typecheck` and `pnpm lint` → pass.
- [ ] **Step 8: Commit** — `feat(viewer): Table reads the whole screen, Đọc mode removed`

### Task 4: Viewer — the sections in Explore

**Files:** Modify `modes/explore.tsx`, `backlinks.tsx`, `styles.ts`. Test `apps/web/src/lib/export/__tests__/table-cards.test.ts`.

**Interfaces — Consumes:** `ItemSections`, `otherBacklinks`, `StateBadge`, `ChangesPanel`, `cardMetaById`.

- [ ] **Step 1: Write failing Playwright tests**
  - Selecting B7 shows the badge `Nguồn đã đổi`; a click shows the text before and after.
  - Sections are closed at rest and open one by one; selecting another item starts closed again.
  - A rule in `BR liên quan` is not repeated in the "mentioned in" list; a flow or another screen still is.
  - With every section open, the callout stays inside the stage area, its body scrolls, and the step buttons stay visible.
  - A customer bundle (no block) shows only `BR liên quan`.
- [ ] **Step 2:** Build and run the file → fails.
- [ ] **Step 3: Implement.** `ItemSections` goes after the spec fields and before `Backlinks`, keyed by node id. `Backlinks` takes an optional `list`. `Mở hết` and the filter belong to Table: Explore gets its own `SectionsContext` with both off.
- [ ] **Step 4:** Run the file and `stage-navigation.test.ts` → pass.
- [ ] **Step 5: Commit** — `feat(viewer): Explore shows ACs, questions, rules and source of an item, collapsed`

### Task 5: Check for real, and the docs

**Files:** Modify `docs/design/2026-12-22-spec-rewrite-design.md`, `docs/design/2026-12-14-reading-mode-design.md` (one line each pointing to the new design), and the new design (results).

- [ ] **Step 1: Customer export.** In `export-reading.test.ts`, export a screen that has an AC, an open question and a source link, without `reading`: the embedded bundle has no `reading` key and the file has none of the question or source text.
- [ ] **Step 2: Full suites, one after another.** `pnpm test`, then `pnpm test:mcp`. Compare failures with the same run on the commit before Task 1.
- [ ] **Step 3: Browser.** One imported and one hand-made screen, both modes, light and dark, at 1500 px and 390 px. Open an old `?mode=read&filter=stale` link.
- [ ] **Step 4: Measure** on the largest local screen, before and after: view page response time, and `Mở hết` plus a scroll to the end with 75+ items. Record numbers only; no real spec content goes into the repo.
- [ ] **Step 5: Commit** — `docs: Read merged into Table, results`
