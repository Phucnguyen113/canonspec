# UI refresh, step 2: spec-item rows in two tiers, Curate | View switch — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rows in the Curate "Spec items" panel always use the same two-tier layout, and the View screen is reachable in one click from the screen list and from every screen sub-page.

**Architecture:**
- The link decisions are pure helpers in `apps/web/src/lib/`, unit-tested with Vitest.
- One server component, `ScreenTabs`, renders the Curate | View switch under the breadcrumbs on each screen sub-page.
- The row layout change is markup only, inside `renderItemRow` in `authoring-board.tsx`. It is verified by a scripted Playwright check that measures element positions on a running dev server, because `apps/web` has no React component test harness.

**Tech Stack:** Next.js 16 App Router, next-intl, Tailwind 4, Vitest (`tests/unit`), Playwright (scripted check against `next dev`).

**Spec:** `docs/superpowers/specs/2026-11-15-web-app-ui-refresh-design.md`, section "Bước 2: hai lỗi UX".

## Global Constraints

- No raw Tailwind palette classes. Use the existing tokens and component classes (`tag`, `btn`, `link`, …) from `docs/design-system.md`.
- Every user-visible string goes into `apps/web/messages/{en,vi,ja}.json`.
- Clicking a row in the screen list still opens Curate for editors and View for everyone else (`primaryHref` behaviour is unchanged).
- Keep the existing a11y rules in the row: no button inside a button, and the agent tag never selects the row.
- `test:unit` and `test:mcp` never run concurrently. A unit run is "green" when it shows no failures beyond the pre-existing `registry-drift` one.

## Review Focus

1. **A reader without edit rights** sees no Curate | View switch, because one tab is not a switch. The row's View button still works for them, since their primary link already goes to View. Test: Task 1 `screenTabs` viewer case.
2. **A very long item name in a narrow panel** must truncate on line 1, never push the action buttons to a new line, and never squeeze the name to 0px. Test: Task 3 layout check with the panel at 360px.
3. **A row with the agent note open** still shows the note full-width under both tiers. Test: Task 3 layout check (the note element spans the row).
4. **A screen with zero spec items** gets no View button in the list, the same condition as the existing ⋯ menu entry. Test: Task 1 `screenRowLinks` case.
5. **Touch devices have no hover,** so the list's View button must be visible without one. Test: Task 2 class assertion via the scripted check (`@media (hover: none)` → visible).

---

### Task 1: Link helpers for the switch and the list

**Files:**
- Create: `apps/web/src/lib/screen-links.ts`
- Test: `apps/web/tests/unit/screen-links.test.ts`

**Interfaces:**
- Produces:
  - `type ScreenTabKey = 'curate' | 'view'`
  - `screenTabs(input: { projectId: string; screenId: string; canEdit: boolean; active: ScreenTabKey | null }): { key: ScreenTabKey; href: string; active: boolean }[]` returns `[]` when `canEdit` is false. Otherwise it returns `[curate, view]` with hrefs `/projects/{p}/screens/{s}/curate` and `…/view`.
  - `screenRowLinks(input: { projectId: string; screenId: string; canEdit: boolean; designCount: number; nodeCount: number }): { primary: string; view: string | null }`
    - `primary` follows today's `primaryHref`: `!canEdit` → view, `designCount > 0` → curate, else import.
    - `view` is the view href only when `canEdit && nodeCount > 0`. In every other case it is `null`: a reader's primary link already is View.

- [ ] **Step 1: Write the failing tests.**
  - `screenTabs`, editor on curate: two tabs with the right hrefs, and only curate is active.
  - `screenTabs`, `active: null`: neither tab is active.
  - `screenTabs`, a viewer: returns `[]`.
  - `screenRowLinks`, editor with designs and items: primary is curate, view is the view href.
  - `screenRowLinks`, editor with no designs: primary is import.
  - `screenRowLinks`, editor with 0 items: view is `null`.
  - `screenRowLinks`, a viewer: primary is the view href, view is `null`.
- [ ] **Step 2: Run** `cd apps/web && pnpm exec vitest run tests/unit/screen-links.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** both helpers.
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Commit** with message `feat(screens): link helpers for the Curate | View switch and list`.

### Task 2: Curate | View switch on screen pages, View button in the list

**Files:**
- Create: `apps/web/src/components/screen-tabs.tsx`. This is a server component taking `{ projectId, screenId, canEdit, active }`. It renders a `<nav aria-label>` of `Link`s from `screenTabs`, marks the active one with `aria-current="page"`, and renders nothing for `[]`.
- Modify, adding `<ScreenTabs>` right after the breadcrumbs. `canEdit` = `access.roles.has('editor')` from the page's existing `requireProjectPage` result:
  - `apps/web/src/app/[locale]/projects/[projectId]/screens/[screenId]/curate/page.tsx` (`active: 'curate'`)
  - `…/view/page.tsx` (`active: 'view'`)
  - `…/edit/page.tsx`, `…/import/page.tsx`, `…/import-excel/page.tsx`, `…/export/page.tsx` (`active: null`)
- Modify: `apps/web/src/components/screen-list.tsx`. Replace the local `primaryHref` with `screenRowLinks`. Next to the `⋯` menu (same `relative z-10` wrapper), render a `Link` "View ↗" when `view` is non-null, styled `btn btn-sm btn-ghost`. It is visible on row hover or focus-within, and always visible under `@media (hover: none)`. Use the Tailwind variants `opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100`; the row gets `group`.
- Modify: `apps/web/messages/{en,vi,ja}.json`, adding a new namespace `ScreenTabs`:
  - `label`: en "Screen views", vi "Chế độ xem màn hình", ja "画面の表示切替"
  - `curate`: en "Curate", vi "Curate", ja "キュレート" (matches the existing `crumbCurate`)
  - `view`: en "View", vi "Xem", ja "表示"
  - `viewRow`: en "View ↗", vi "Xem ↗", ja "表示 ↗"

- [ ] **Step 1: Implement the component and wire it into the six pages and the list.** Task 1's tests cover the decisions. This step is wiring.
- [ ] **Step 2: Typecheck, lint and run the unit tests.**
  - Run `pnpm typecheck` from the repo root, then `cd apps/web && pnpm exec tsc --noEmit -p . && cd ../.. && pnpm lint`. Expected: clean, with no new warnings in the touched files.
  - Run `cd apps/web && pnpm exec vitest run tests/unit/screen-links.test.ts tests/unit/screen-list-filter.test.ts`. Expected: PASS.
- [ ] **Step 3: Commit** with message `feat(screens): Curate | View switch on screen pages and a View button in the screen list`.

### Task 3: Spec-item rows in two fixed tiers

**Files:**
- Modify: `apps/web/src/components/authoring-board.tsx`, `renderItemRow` (around lines 1337–1490).
- Test: `<scratchpad>/row-layout-check.mjs`, a Playwright script run against `next dev`. It is not committed, because there is no component harness.

**Layout contract** (what the check measures, for every `li[data-item-id]` in the Spec items panel):
- **Tier 1** is one line holding: checkbox, the select button with code + name (`[data-testid=board-item-name]`, single line, `truncate`), then an actions cluster `[data-testid=item-row-actions]` (acknowledge button, `extraActions`, `RowMenu`) pinned right with `shrink-0`. The actions' top is within 4px of the name's top.
- **Tier 2** is `[data-testid=item-row-tags]`, starting under the name. Its top is greater than or equal to the name's bottom.
  - It holds every tag: item type, anchor status, not-written / untranslated, comment count, broken refs, editing, presence dots, the agent / review-note tag button, and the "anchored on another design" link.
  - It wraps inside itself (`flex flex-wrap`).
  - Clicking empty space in tier 2 selects the row, the same as the name button. The agent tag button and the link call `stopPropagation`.
- **The agent note** (`[data-testid=agent-review-note]`) is unchanged: full width, under both tiers.
- **The name** is never narrower than 6rem (keep the existing `min-w-24`).

- [ ] **Step 1: Write the check script.**
  - It opens a curate page of a screen with ≥ 8 items.
  - It sets the spec-items panel width by resizing the viewport to 1024px and to 1440px. Below `lg` the panel is full width, so also test 390px.
  - For each row it asserts the contract above.
  - It prints `PASS` or a list of failing row ids and exits non-zero on failure.
- [ ] **Step 2: Run it against the current code.**
  - Use an isolated dev server: clone the dev DB into `screenspec_ui_check` inside the `screen-spec-postgres-1` container (`createdb` + `pg_dump | psql`), then from `apps/web` run `ALLOW_DEV_AUTH_FALLBACK=1 DATABASE_URL=…/screenspec_ui_check pnpm exec next dev -p 3412`. Never point it at `screenspec` itself.
  - Expected: FAIL. `item-row-tags` and `item-row-actions` don't exist yet, and the tags sit beside the name on line 1.
- [ ] **Step 3: Restructure `renderItemRow`.** The `li` becomes a two-row grid: `grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1`.
  - Checkbox: column 1.
  - Select button: column 2, row 1.
  - Actions: column 3, row 1.
  - Tags div: column 2–3, row 2.
  - Agent note: `col-span-full`.
  - Rows without a checkbox (`selectable` false): the name starts at column 1 (`col-start-1` when there is no checkbox), so no empty column is left.
- [ ] **Step 4: Run the check again.** Expected: PASS at all three widths. Also take one screenshot per width and look at it.
- [ ] **Step 5: Run the unit suite** with `cd apps/web && pnpm exec vitest run`. Expected: only the pre-existing `registry-drift` failure. Then run `pnpm --filter web test:mcp` (alone). Expected: 302 passed.
- [ ] **Step 6: Commit** with message `fix(curate): spec-item rows keep one two-tier layout at any panel width`. Drop the cloned DB (`dropdb screenspec_ui_check`) and stop the server.
