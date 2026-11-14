# Screen Without Design — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A screen with zero designs is fully authorable on curate, and its published business-logic items show on view and in both export paths.

**Architecture:** `buildBundle` stops throwing on zero designs and returns `designs: []`; the viewer renders a "no design" note plus `LogicPanel` when `designs` is empty; the project ZIP stops skipping such screens. On curate, `AuthoringBoard` takes a nullable `design` prop: the canvas pane becomes a placeholder and every image-bound action is hidden, the right pane is unchanged.

**Tech Stack:** Next.js (apps/web), Preact viewer (packages/viewer), Prisma/Postgres, Vitest (unit, DB-backed), Playwright (export HTML checks).

**Spec:** `docs/superpowers/specs/2026-11-14-screen-without-design-design.md`

## Global Constraints

- Export inclusion rules stay as they are (`packages/shared/export-inclusion.ts`): a `node`-scope item ships only with a `confirmed` anchor, bbox and design. Do not touch that file.
- Every new UI string ships in `vi`, `en`, `ja` (web `messages/*.json`, viewer `packages/viewer/src/i18n.ts`).
- Copy says "thiết kế"/"design", never "Figma" (designs also come from HTML and images).
- Test setup: Postgres in docker `screen-spec-postgres-1`; build the viewer (`pnpm --filter @screen-spec/viewer build`) before any web Playwright test or web build. `pnpm --filter web test:unit` has 12 known pre-existing failures (11 `instance-backup/roundtrip`, 1 `usage/registry-drift`); judge runs as "no new failures".
- Never run `test:unit` and `test:mcp` concurrently.

## Review Focus

- No design **and** no published logic: viewer shows the no-design note, not a blank page or a crash (Task 2 test `renders the no-design note when there is nothing else`).
- Viewer deep link to a logic item on a zero-design bundle still highlights it (Task 2 test `highlights a linked logic item`).
- Viewer with zero designs must not show the mode switch or "reveal hotspots" toggle — both act on an image (Task 2 test asserts their absence).
- Curate below `md` on a no-design screen: show the no-design placeholder, not `canvasTooNarrow` (Task 4 manual check).
- Curate as a reviewer (`canMutate` false) on a no-design screen: placeholder shows no "add design" link (Task 4 manual check).

---

### Task 1: `buildBundle` accepts a screen with no design

**Files:**
- Modify: `apps/web/src/lib/build-bundle.ts:30-37,64-70` (delete `NoDesignError` and the throw)
- Modify: `apps/web/src/app/[locale]/projects/[projectId]/screens/[screenId]/view/page.tsx:70-73,149-155` (drop the catch and the empty-state branch; always mount `ViewerMount`)
- Modify: `apps/web/messages/{vi,en,ja}.json` — remove `ViewPage.notImportedYet` and `ViewPage.goToImport` if no longer referenced
- Test: `apps/web/tests/unit/build-bundle.test.ts:85-90` (replace the `NoDesignError` test)

**Interfaces:**
- Produces: `buildBundle(screenId, opts)` resolves for a zero-design screen with `designs: []`, `nodes: []`, and `logic` per the existing filter. `NoDesignError` no longer exists.

- [ ] **Step 1: Replace the throw test with these** (same `describe` block, reuse `withSpec`, `loc`, fixtures)

```ts
it('builds a bundle for a screen with no design, carrying its published business logic', async () => {
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  const logic = await createTestNode(screen.id, { specScope: 'screen', status: 'review', itemName: loc('Múi giờ') });
  await withSpec(logic.id, loc('all times are JST'));
  const unanchored = await createTestNode(screen.id, { anchorStatus: 'none' });
  await withSpec(unanchored.id);

  const bundle = await buildBundle(screen.id, { lang: 'vi' });
  expect(bundle.designs).toEqual([]);
  expect(bundle.nodes).toEqual([]);
  expect(bundle.specs[unanchored.id]).toBeUndefined();
  expect(bundle.logic?.map((l) => l.id)).toEqual([logic.id]);
});

it('builds an empty bundle for a screen with no design and nothing published', async () => {
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  const bundle = await buildBundle(screen.id, { lang: 'vi' });
  expect(bundle.designs).toEqual([]);
  expect('logic' in bundle).toBe(false);
});
```

Remove `NoDesignError` from the file's import line.

- [ ] **Step 2: Run, expect FAIL** (`NoDesignError` thrown)

Run: `pnpm --filter web test:unit -- tests/unit/build-bundle.test.ts`

- [ ] **Step 3: Delete `NoDesignError` and the throw in `build-bundle.ts`.** Update the comment above `designs` so it no longer claims every screen has one. Then `grep -rn NoDesignError apps/web/src` must print nothing: fix `view/page.tsx` (no catch, no `!bundle` branch) and drop the now-unused `ViewPage` keys from all three message files.

- [ ] **Step 4: Run, expect PASS**

Run: `pnpm --filter web test:unit -- tests/unit/build-bundle.test.ts`

- [ ] **Step 5: Commit** — `feat(bundle): build a bundle for a screen with no design`

---

### Task 2: Viewer renders a zero-design bundle

**Files:**
- Modify: `packages/viewer/src/App.tsx` (toolbar + body branch on `designsSorted.length === 0`)
- Modify: `packages/viewer/src/i18n.ts` (new `ViewerLabels.noDesign: string`)
- Create: `apps/web/src/lib/export/__tests__/no-design-viewer.test.ts`

**Interfaces:**
- Consumes: bundle shape from Task 1 (`designs: []`).
- Produces: `ViewerLabels.noDesign` — vi `Màn này chưa có thiết kế.`, en `This screen has no design yet.`, ja `この画面にはまだデザインがありません。`

- [ ] **Step 1: Write the failing Playwright test.** Model it on `self-contained.test.ts`: read `VIEWER_IIFE_PATH`, `renderExportHtml(bundle, viewerScript)`, write to a temp dir, open via `file://` in chromium, collect `pageerror`s. Bundle: `designs: []`, `nodes: []`, `specs: {}`, `lang: 'en'`, one `logic` item whose text is `Quarterly cut-off is the 25th` (copy the logic-item shape from `self-contained.test.ts`). Three tests:
  - `renders business logic and the no-design note`: page shows `Quarterly cut-off is the 25th` and `This screen has no design yet.`; no element with the `modeExplore`/`modeTable`/`revealHotspots` labels (read the en strings from `i18n.ts`); zero page errors.
  - `renders the no-design note when there is nothing else`: same with `logic` omitted → note visible, zero page errors.
  - `highlights a linked logic item`: pass the logic item's id as `initialNodeId` the way `self-contained.test.ts`/`stage-navigation.test.ts` do it (if `renderExportHtml` has no hook for it, mount via the `?item=` the viewer reads — follow whichever the existing tests use) → that item carries the highlight class `LogicPanel` applies for `highlightId`.

- [ ] **Step 2: Run, expect FAIL**

Run: `pnpm --filter @screen-spec/viewer build && pnpm --filter web exec playwright test src/lib/export/__tests__/no-design-viewer.test.ts`

- [ ] **Step 3: Implement in `App.tsx`.** When `designsSorted.length === 0`: toolbar keeps backlinks, codes toggle and language switch, drops design tabs, mode switch and reveal toggle; body renders `LogicPanel` then `<p className="sv-empty">{t.noDesign}</p>`, and neither `ExploreMode` nor `TableMode`. Add `noDesign` to all three locales in `i18n.ts`; add a `.sv-empty` rule in the viewer styles if none exists (muted text, padding).

- [ ] **Step 4: Run, expect PASS** (same command), plus `pnpm --filter @screen-spec/viewer test` and `pnpm --filter @screen-spec/viewer typecheck`.

- [ ] **Step 5: Commit** — `feat(viewer): render a screen with no design`

---

### Task 3: Project export stops skipping no-design screens

**Files:**
- Modify: `apps/web/src/lib/export/build-project-zip.ts:65-75,168-177,290` (no `no-design` skip; remove `skipped` from `ProjectExportPreflight`; the ZIP's own `skipped` list starts empty and keeps `build-failed`)
- Modify: `apps/web/src/lib/export/render-index-html.ts:31,43,129` (`reason: 'build-failed'` only; drop `skippedNoDesign` from `IndexLabels` and the reason map)
- Modify: `apps/web/src/app/[locale]/projects/[projectId]/export/page.tsx:116-131` (delete the skipped section)
- Modify: `apps/web/src/app/[locale]/projects/[projectId]/export/download/route.ts:25` (drop `skippedNoDesign`)
- Modify: `apps/web/messages/{vi,en,ja}.json` (drop both `skippedNoDesign` keys, and `skippedTitle` if now unused)
- Modify: `apps/web/src/lib/export/__tests__/{index-renderer,project-export,flow-renderer}.test.ts` (drop `skippedNoDesign` from `LABELS`; switch the no-design skipped fixtures to `build-failed`)
- Test: `apps/web/tests/unit/project-export-preflight.test.ts`

**Interfaces:**
- Consumes: Task 1 (`buildBundle` no longer throws on zero designs).
- Produces: `ProjectExportPreflight` without `skipped`; `IndexSkippedRow.reason: 'build-failed'`.

- [ ] **Step 1: Add the failing test** to the `preflightProjectExport item count` block:

```ts
it('exports a screen with no design, counting its published business logic', async () => {
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  const logic = await createTestNode(screen.id, { specScope: 'screen', status: 'review' });
  await withSpec(logic.id);

  const preflight = await preflightProjectExport(project.id);
  expect(preflight?.screens.map((s) => s.id)).toEqual([screen.id]);
  expect(preflight?.screens[0].itemCount).toBe(1);
  expect(preflight && 'skipped' in preflight).toBe(false);
});
```

- [ ] **Step 2: Run, expect FAIL**

Run: `pnpm --filter web test:unit -- tests/unit/project-export-preflight.test.ts`

- [ ] **Step 3: Implement** the file changes listed above. Drop `_count.designs` from the preflight query.

- [ ] **Step 4: Run, expect PASS**, then the export Playwright suite and a typecheck:

Run: `pnpm --filter web test:unit -- tests/unit/project-export-preflight.test.ts tests/unit/project-export-flows.test.ts`
Run: `pnpm --filter web exec playwright test src/lib/export/__tests__`
Run: `pnpm --filter web exec tsc --noEmit`

- [ ] **Step 5: Commit** — `feat(export): include screens with no design in the project export`

---

### Task 4: Curate board works without a design

**Files:**
- Modify: `apps/web/src/components/authoring-board.tsx` (props at `:220-260`, left pane `:1432-1742`, item-row actions `:1847-1860,1905-1910`, `startAnchoring` `:751`)
- Modify: `apps/web/src/app/[locale]/projects/[projectId]/screens/[screenId]/curate/page.tsx:358-385` (always render the board)
- Modify: `apps/web/messages/{vi,en,ja}.json` (`AuthoringBoard.noDesignTitle`, `AuthoringBoard.addDesignLink`; drop `CuratePage.notImportedYet`/`goToImport` if unused)

**Interfaces:**
- Produces: `AuthoringBoard` prop `design: { id: string; backgroundUrl: string; width: number; height: number } | null`, replacing `activeDesignId`, `backgroundUrl`, `width`, `height`. New `Labels` keys `noDesignTitle`, `addDesignLink`; new prop `addDesignHref: string`.
- Copy: `noDesignTitle` vi `Màn này chưa có thiết kế.` / en `This screen has no design yet.` / ja `この画面にはまだデザインがありません。`; `addDesignLink` vi `Thêm thiết kế` / en `Add a design` / ja `デザインを追加`.

No component-test harness exists in apps/web (Vitest is DB/core-only, Playwright covers export HTML only), so this task is verified by typecheck, lint and a manual run.

- [ ] **Step 1: Change the prop.** Inside the board, `const activeDesignId = design?.id ?? null`. Existing `it.designId === activeDesignId` filters stay correct (unanchored items have no bbox). `startAnchoring` no-ops when `design` is null. Canvas measurement effects must not throw when the viewport ref is absent.

- [ ] **Step 2: Left pane when `design` is null:** render, in place of the hint row, `canvasTooNarrow` and the viewport, one placeholder (`empty-state`, visible at every width): `labels.noDesignTitle` and, only when `canMutate`, a `Link` to `addDesignHref` reading `labels.addDesignLink`.

- [ ] **Step 3: Hide image-bound actions when `design` is null:** Anchor / Re-anchor / Confirm anchor per row, bulk confirm in "Needs review", design tabs, and the "anchored on another design" marker. Unanchor stays hidden too (nothing is anchored).

- [ ] **Step 4: Curate page.** Delete the `!design ? <empty-state>` branch; pass `design={design ? { id, backgroundUrl: withBasePath(design.backgroundImage), width, height } : null}`, `addDesignHref={`/projects/${projectId}/screens/${screenId}/import`}`, `key={design?.id ?? 'no-design'}`, and the two new labels from `authoringT`. Add the keys to all three message files; drop `CuratePage.notImportedYet`/`goToImport` if nothing references them.

- [ ] **Step 5: Static checks pass**

Run: `pnpm --filter web exec tsc --noEmit && pnpm --filter web lint`
Expected: no errors.

- [ ] **Step 6: Manual check** (dev server + MCP, using the `run` skill if available). Create a screen via MCP `create_screen`, add one `node` item and one `specScope: "screen"` item with `create_spec_item`, no design. On `/curate`:
  - both items listed, the node item under "Chưa neo"; editing its content saves;
  - placeholder shows with "Thêm thiết kế"; no Anchor / Confirm buttons; no console errors;
  - narrow the window below `md`: placeholder, not `canvasTooNarrow`;
  - as a reviewer account: placeholder has no link;
  - `?item=<node item id>` opens its editor.
  Then add a design via the link and confirm the board switches to the normal canvas. On `/view`: the logic item (after moving it off draft) and the no-design note show.

- [ ] **Step 7: Commit** — `feat(curate): author a screen that has no design yet`

---

### Task 5: Full verification

- [ ] Run `pnpm --filter @screen-spec/viewer build && pnpm --filter web test:unit` → no failures beyond the 12 known ones.
- [ ] Run `pnpm --filter web exec playwright test` → all pass.
- [ ] Run `pnpm --filter web build` → succeeds.
- [ ] `grep -rn "NoDesignError\|skippedNoDesign\|'no-design'" apps/web/src packages` → nothing.
