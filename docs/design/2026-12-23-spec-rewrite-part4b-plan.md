# Spec rewrite, part 4b: Markdown tables everywhere — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A pipe table written in spec Markdown (an imported BR from `_common`, the roles table in the project overview, a data table in an item's logic) shows as a table wherever spec text is read or edited: the viewer's Explore and Table modes and business-rule panel, the HTML exports, the authoring editor (overview, shared specs, flows, guide, item logic), and one-line previews and search show the cells' text without pipes.

**Architecture:** Part 4 taught `parseSpecMarkdown(src, { tables: true })` to read tables and used it only in reading mode (decision P4). This part reverses P4: every reader of spec Markdown reads tables. The authoring editor (Tiptap) gets the official table nodes, and `spec-markdown-doc.ts` converts them both ways, so a table is edited as a table and saved back as a canonical pipe table. Text renderers that flatten Markdown (`stripMarkdown`, `specMarkdownToText`) turn a table into its cells' text.

**Tech Stack:** `packages/shared` (parser, doc conversion, strip; vitest), `packages/viewer` (Preact, vitest, Vite builds), `apps/web` (Next.js 16, Tiptap 3.31.3, vitest unit, Playwright export suite in `src/lib/export/__tests__`).

**Spec:** `docs/design/2026-12-22-spec-rewrite-design.md` §12 (P4, which this part replaces) and §5.9 ("Markdown (tables in Given, lists in Then) rendered by the spec renderer"). The person's report (2026-12-23): the BR (shared specs) and project overview pages show tables as raw Markdown.

## Global Constraints

- A table is what part 4's parser already reads: a header row, a separator row (`|---|`, optional `:`), then rows, every line starting with `|`. A pipe line without a separator row stays a paragraph (no false tables).
- Inside a cell, `\|` is a literal `|` (GFM), and a `|` inside a code span does not split the cell (part 4). Saving escapes a `|` in cell text as `\|` (outside code spans).
- Canonical saved form of a table: `| a | b |` header, `| --- | --- |` separator, one line per row, cells trimmed, one space inside each pipe. Every row has the header's cell count (pad with empty cells, drop extras).
- Cells hold inline content only (text, bold, code, links, refs). A hard break or a second paragraph inside a cell is saved as one space. Lists, headings and tables cannot go inside a cell.
- An untouched field keeps its original bytes (existing editor rule): the editor saves only after a person edits, so loading and showing a table never rewrites the stored text.
- Author text is rendered as elements, never `innerHTML` (viewer `SpecText`, web editor). The HTML export escapes cell text like every other text.
- `stripMarkdown` (search and one-line previews) and `specMarkdownToText` give a table as its rows' cell texts, cells joined by ` · `, rows by a newline (stripMarkdown keeps its own line rules), separator rows dropped; no `|` from table syntax is left.
- Web tests: never run `pnpm --filter web test:unit` and `test:mcp` at the same time. Focused web tests: `pnpm --filter web exec vitest run <paths>`. Known failures: unit `ac/test-results-import` (sometimes `apply-screen` "M2: deleted keys", flaky); MCP `design-revisions replace_design_html`. Build the viewer before web tests that load it.
- Never touch `~/.canonspec` or any install outside a temp folder; never run `canonspec init` (with or without `--help`) without `CANONSPEC_HOME` set to a temp folder.
- Each task ends with a commit on `phucrr/spec-rewrite`, message ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Decision made in this plan

- **P8 (replaces P4).** Tables are read everywhere spec Markdown is read, and edited as tables in the authoring editor. Cost: the editor's schema grows by four nodes and the doc conversion by one block type; a table typed by hand in the editor is saved in canonical form.

## Review Focus

1. **Round trip of a stored table through the editor:** a table loaded and then edited elsewhere in the field saves as the canonical table, with its cells' text (bold, code, refs, an escaped pipe) intact. Pinned in Task 1 (`table round trip`).
2. **Not-a-table text:** a line starting with `|` with no separator row, or a code span holding `a | b`, must not become a table or lose text. Pinned in Task 1.
3. **Ragged rows:** a stored table whose rows have fewer or more cells than the header shows and saves padded or trimmed, with no lost header and no crash. Pinned in Task 1 and Task 2.
4. **Search and previews:** `search_spec` and the shared-spec list preview find and show the cells' words, with no `| --- |` noise. Pinned in Task 1 (`stripMarkdown table`).
5. **Customer export:** a table in an exported item's logic, business rule or AC renders as a table in the customer HTML, and refs inside cells are still scrubbed for customers. Pinned in Task 2.

---

### Task 1: Shared — escaped pipes, flattening tables, and tables in the editor document

**Files:**
- Modify: `packages/shared/spec-markdown.ts` (`\|` in cells), `packages/shared/search-spec.ts` (`stripMarkdown`), `packages/shared/spec-markdown-doc.ts` (table nodes both ways)
- Test: `packages/shared/__tests__/spec-markdown-table.test.ts` (extend), `packages/shared/__tests__/spec-markdown-doc.test.ts` (extend, or the existing doc test file), `packages/shared/__tests__/search-spec.test.ts` (extend)

**Interfaces:**
- Produces: `specMarkdownToDoc(src)` reads tables (parser called with `{ tables: true }`) into doc nodes `{ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader' | 'tableCell', content: [{ type: 'paragraph', content: <inline> }] }] }] }`; the first row's cells are `tableHeader`, the rest `tableCell` (names match `@tiptap/extension-table` 3.31.3). `specDocToMarkdown(doc)` writes a `table` node in the canonical form of the Global Constraints (a table with no header row writes its first row as the header).
- Produces: `stripMarkdown(md)` flattens tables as the Global Constraints say. If `specMarkdownToText` lives in `apps/web/src/lib/export/render-flow-html.ts`, Task 2 owns it.

- [ ] **Step 1: Write the failing tests**
  - `spec-markdown-table.test.ts`: `'| a \\| b | c |\n|---|---|\n| 1 | 2 |'` gives head cells `['a | b', 'c']`; `` '| `x \\| y` | z |' `` in a table keeps the code span text `x \| y` as written inside code (backslash not removed inside code).
  - doc test `table round trip`: `'| **A** | `b` |\n| :-- | --- |\n| [L](https://x.y) | a \\| b |\n| only |'` → `specMarkdownToDoc` → `specDocToMarkdown` gives `'| **A** | `b` |\n| --- | --- |\n| [L](https://x.y) | a \\| b |\n| only |  |'` (separator canonical, last row padded). A table followed by a paragraph and a list round-trips with blocks in order. A ref (`[@B1](spec:node/…)` — use the ref syntax the existing doc tests use) inside a cell survives. A doc table whose cell holds two paragraphs and a hard break saves the cell as one line joined by single spaces. Existing doc tests stay unchanged.
  - doc test `not a table`: `'| a | b |\nplain'` (no separator) round-trips to the same text it gives today.
  - `search-spec.test.ts` `stripMarkdown table`: `'Roles\n\n| Role | Can |\n|---|---|\n| **Admin** | all |'` → contains `Role · Can` and `Admin · all`, and no `|` or `---`.
- [ ] **Step 2: Run them to see them fail** — `pnpm --filter @canonspec/shared test -- spec-markdown search-spec`. Expected: FAIL (escaped pipe splits; doc has no table node; strip keeps pipes).
- [ ] **Step 3: Implement.** In the doc conversion, inline content of a cell goes through the same inline converters as paragraphs; pipes in text nodes of a cell are escaped on save only outside `code` marks. `stripMarkdown` reads tables with the same parser rule (header + separator), not a new regex for rows.
- [ ] **Step 4: Run** `pnpm --filter @canonspec/shared test && pnpm --filter @canonspec/shared exec tsc --noEmit && pnpm --filter web exec tsc --noEmit && pnpm --filter @canonspec/viewer typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** — `feat(shared): tables in the editor document, escaped pipes in cells, flattened tables in search text`

---

### Task 2: Viewer and HTML export render tables everywhere

**Files:**
- Modify: `packages/viewer/src/spec-text.tsx` (tables always on; drop the `tables` prop and its uses), `packages/viewer/src/styles.ts` (table styles apply to every `.sv-md`, not only reading mode), `apps/web/src/lib/export/render-flow-html.ts` (`specMarkdownToHtml` renders tables; `specMarkdownToText` flattens them like `stripMarkdown`)
- Test: `apps/web/src/lib/export/__tests__/read-mode.test.ts` or a new `apps/web/src/lib/export/__tests__/tables.test.ts` (Playwright), `apps/web/tests/unit/export/render-flow-tables.test.ts` (new, unit)

**Interfaces:**
- Consumes: Task 1's parser (`{ tables: true }`, escaped pipes).
- Produces: `SpecText({ text, className })` with no `tables` prop; every caller renders tables.

- [ ] **Step 1: Write the failing tests**
  - unit `render-flow-tables.test.ts`: `specMarkdownToHtml('| a | b |\n|---|---|\n| <x> | 2 |', …)` holds `<table>`, `<th>a</th>`, `<td>&lt;x&gt;</td>`; a ragged row is padded; `specMarkdownToText` on the same input gives `a · b` and `<x> · 2` lines with no `|`.
  - Playwright `tables.test.ts` (hand-built bundle through `renderExportHtml` + the built IIFE, pattern of `stage-navigation.test.ts`): in **Explore** mode, the selected item's logic with a table shows a `table` element with the header cells; in **Table** mode, a row's logic shows a `table`; the business-rule panel (a `logic` item with a table) shows a `table`; a customer-audience shared ref inside a cell still shows the neutral label (build the bundle with a ref the way `ref-href.test.ts` does, or assert the scrubbed text the bundle already holds is what the cell shows).
- [ ] **Step 2: Run to see them fail** — `pnpm --filter @canonspec/viewer build && pnpm --filter web exec playwright test tables && pnpm --filter web exec vitest run tests/unit/export/render-flow-tables.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Keep the reading-mode table look (header row shaded, cell borders, horizontal scroll for wide tables inside its container) for every `.sv-md table`; the hotspot tooltip, if it renders SpecText, may show the table (no special case).
- [ ] **Step 4: Run** `pnpm --filter @canonspec/viewer test && pnpm --filter @canonspec/viewer typecheck && pnpm --filter @canonspec/viewer build && pnpm --filter web exec playwright test && pnpm --filter web exec vitest run tests/unit/export tests/unit/export-ac.test.ts tests/unit/project-export-flows.test.ts`. Expected: PASS (existing export suites unchanged apart from tables now rendering).
- [ ] **Step 5: Commit** — `feat(viewer,export): spec tables render in every viewer mode and in the HTML exports`

---

### Task 3: The authoring editor shows and edits tables

**Files:**
- Modify: `apps/web/package.json` (add `@tiptap/extension-table` at exactly `3.31.3`), `pnpm-lock.yaml`, `apps/web/src/components/spec-editor-extensions.ts` (add `Table` with `resizable: false`, `TableRow`, `TableHeader`, `TableCell`; update the schema comment), the editor stylesheet the `.ProseMirror` rules live in (find it: `grep -rn "ProseMirror" apps/web/src --include=*.css`)
- Test: `apps/web/tests/unit/spec-editor-tables.test.ts` (new)

**Interfaces:**
- Consumes: Task 1's `specMarkdownToDoc` / `specDocToMarkdown` table nodes.
- Produces: the editor schema accepts `table`, `tableRow`, `tableHeader`, `tableCell` with paragraph content; no toolbar button to insert a table (YAGNI: tables come from imports and the agent; a person edits cells).

- [ ] **Step 1: Write the failing test** (`spec-editor-tables.test.ts`, headless: `getSchema(specEditorExtensions({...the options SpecMarkdownField passes}))` from `@tiptap/core`, then `schema.nodeFromJSON(doc).check()`):
  - the doc from `specMarkdownToDoc` of a table with bold, code, a link and a ref in cells is accepted by the schema (`check()` does not throw);
  - `specDocToMarkdown(schema.nodeFromJSON(doc).toJSON())` gives the canonical table back (the schema does not drop cells or marks);
  - the doc of a non-table text is unchanged by the schema round trip.
- [ ] **Step 2: Run to see it fail** — `pnpm --filter web exec vitest run tests/unit/spec-editor-tables.test.ts`. Expected: FAIL (schema has no `table` node).
- [ ] **Step 3: Implement.** Install with `pnpm --filter web add @tiptap/extension-table@3.31.3` (exact version, same as the other Tiptap packages). Table CSS in the editor: borders, header shading, cell padding, `overflow-x: auto` wrapper behaviour, light and dark via the app's existing tokens. Read-only editors (`SpecMarkdownField readOnly`) show the same table.
- [ ] **Step 4: Run** the test, `pnpm --filter web exec vitest run tests/unit/spec-editor tests/unit/shared-spec-invariant.test.ts` (if present) and `pnpm --filter web exec tsc --noEmit`, then the full `pnpm --filter web test:unit` once. Expected: PASS apart from the known failures.
- [ ] **Step 5: Commit** — `feat(web): the spec editor shows and edits Markdown tables`

---

### Task 4: End-to-end check, results and docs

**Files:**
- Modify: `docs/design/2026-12-22-spec-rewrite-design.md` (§12: P8 replaces P4; §7: a short "Part 4b results" with what was checked)

- [ ] **Step 1: Throwaway install with the fixture** (recipe of design §7: temp `CANONSPEC_HOME` under the session scratchpad, CLI from source after `pnpm --filter canonspec build`, temp git repo with `apps/cli/tests/fixtures/ssot` as `specs-x/`, `canonspec import specs-x --yes`). Check with Playwright screenshots (saved to the scratchpad, not committed): the shared specs page (list preview without pipes; the edit form showing a table if a fixture shared spec has one — if none has, add a table to one through the editor or `canonspec call` and check the stored text after save is canonical), the project overview (roles table as a table, read-only and editable), a screen in Explore and Table modes with a business rule holding a table, and the customer HTML export of that screen. Edit one cell in the overview table in the browser, save, and confirm the stored Markdown is the canonical table with only that cell changed. Then stop and delete the install.
- [ ] **Step 2: Full checks** — shared, viewer, `pnpm --filter web test:unit` (alone), `pnpm --filter web test:mcp` (alone, after unit), Playwright export suite, `pnpm --filter canonspec test`, `pnpm --filter web exec tsc --noEmit`. Expected: no new failures beyond the known ones.
- [ ] **Step 3: Write P8 and the results into the design**; commit `docs: spec rewrite part 4b — tables everywhere`.
