# Spec folder import (part 1a) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `canonspec import <folder | _SPEC.md>` loads a BrSE spec folder in the `ssot` format into a Canonspec project, deterministically, re-runnable, with a self-checking report.

**Architecture:** The CLI discovers files, parses Markdown into one bundle per screen plus one project bundle (no LLM), and counts IDs independently. Two new MCP tools apply a bundle in one transaction each, upserting rows by a new `externalKey` and detecting rows edited in Canonspec by a new `importHash`. Original IDs (`B6`, `BR-3`, `AC-31`, `Q13`) are shown wherever item, AC and question codes are shown.

**Tech Stack:** Node ≥ 22.12 ESM (`node:test`) in `apps/cli`; Next.js + Prisma + zod + vitest (unit) + Playwright (MCP tests) in `apps/web`; `packages/shared` (TS, vitest).

**Spec:** `docs/design/2026-12-14-spec-folder-import-design.md`

## Global Constraints

- No LLM anywhere in the import path.
- Client material never enters the repo: tests use the synthetic fixture of Task 3; the real sample folder may be read on the developer machine only (Task 10), never copied.
- No new npm dependency in `apps/cli` (it ships to users; zero-dep parsing). In `apps/web`, reuse what exists (zod, sharp, prisma).
- Format marker: frontmatter `spec_format: ssot`; anything else is refused with a message naming the value.
- Bundle shape exactly as design §7.2 (`format: "ssot"`, `formatVersion: 1`, keys `screen`, `designs`, `sections`, `items`, `rules`, `acs`, `questions`; project bundle `sharedSpecs`, `overview`). References inside text: `[@label](key:<externalKey>)` and `[@label](key:shared/<externalKey>)`.
- External keys: items/rules as written (`B6`, `BR-3`, `UI-6`, `MESSAGES`, `STATES`); ACs `AC-<n>`; questions `<screenId>/Q<n>`; shared specs `_common/<name>` / `docs/<name>`; designs = the annotation-boxes key; actors = the name as written.
- Uniqueness: `(screenId, externalKey)` for Node, AcceptanceCriterion, Design; `(projectId, externalKey)` for Question, SharedSpec; `(overviewId, externalKey)` for Actor. All nullable.
- Screen version source for imports: `'import'`. Imported screens stay `draft`; approved screens are refused (`assertScreenEditable`).
- Question status words: `Reflected` → `closed`, `Partial` → `answered`, `Waiting` / `Open` → `open`, other → `open` (listed). Priority `Cao` → `high`, `Trung` → `normal`, `Thấp` → `low`, other → `normal` (listed).
- Image limits: ≤ 10 MiB, ≤ 16384 px per edge (existing `IMAGE_MAX_BYTES`, `IMAGE_MAX_EDGE`).
- Web tests: `pnpm --filter web test:unit` and `pnpm --filter web test:mcp` never run at the same time. Prisma CLI against any DB other than the user's dev DB always with an explicit `DATABASE_URL=…`.
- Each task ends with a commit on `phucrr/spec-folder-import`, message ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. Table cells with escaped pipes (`\|`), inline code containing `|`, links and `<a id>` tags → cells split correctly, tags stripped from text (Task 3).
2. CRLF line endings, a UTF-8 BOM, full-width spaces in headings → parsed exactly like LF / no BOM (Task 3).
3. A box key with no item row, an item row with no box, a missing screenshot or boxes file → items imported unanchored, each case listed in the report, no crash (Task 4 parser + Task 6 server).
4. Re-import where an item vanished from the file but was edited in Canonspec → kept and listed, not deleted; vanished and unedited → deleted with its AC targets (Task 6).
5. An AC rule cell naming an item ID that does not exist, or a `#br-n` link with no such rule → AC still imported, reference left as text, listed under unresolved (Tasks 4 and 7).

---

### Task 1: Schema — external keys, import hashes, version source

**Files:**
- Create: `apps/web/prisma/migrations/20261214100000_spec_import_keys/migration.sql`
- Modify: `apps/web/prisma/schema.prisma` (Node, AcceptanceCriterion, Question, SharedSpec, Design, Actor: `externalKey String?`, `importHash String?`; ProjectOverview: `importHash String?`; unique indexes per Global Constraints)
- Modify: `apps/web/src/lib/screen-versions/record.ts` (`VersionSource` adds `'import'`), the history UI's source label map (find where `'excel'` is labelled; add `import` in en/vi/ja messages)
- Test: `apps/web/tests/unit/spec-import/schema.test.ts`

- [ ] **Step 1: Write the failing test** `schema.test.ts`: creating two Nodes on one screen with the same `externalKey` throws a unique violation (P2002); two with `externalKey: null` succeed; same key on two different screens succeeds; same for AcceptanceCriterion and Design; Question/SharedSpec unique per project; Actor per overview. Use the existing unit DB helpers in `apps/web/tests/unit/support/`.
- [ ] **Step 2: Run** `pnpm --filter web test:unit -- spec-import/schema` → FAIL (unknown field `externalKey`).
- [ ] **Step 3:** Edit the schema, write the migration (generate with `prisma migrate dev --create-only` against a throwaway DB with explicit `DATABASE_URL`), add `'import'` to `VersionSource` and its UI label (en "Import", vi "Import", ja "インポート").
- [ ] **Step 4: Run** the test → PASS; `pnpm --filter web exec tsc --noEmit` → no errors.
- [ ] **Step 5: Commit** `feat(web): external keys and import hashes for imported rows; version source 'import'`.

### Task 2: Show original IDs

**Files:**
- Modify: `packages/shared/item-code.ts` (`ItemCodeInput.externalKey?: string | null`; `itemCodeLabel` returns it when non-empty), `packages/shared/acceptance-criteria.ts` (add `acCodeLabel(ac: { number: number; externalKey?: string | null }): string`), `apps/web/src/lib/questions/core.ts` (add `questionCodeLabel(q: { number: number; externalKey?: string | null }): string` — the key's part after the last `/` when set, e.g. `Q13`; `questionCode` unchanged for parsing)
- Modify: every caller of `itemCodeLabel` (29 call sites), `acCode`, `questionCode` that renders a label: pass `externalKey`, threading it through the loaders/bundle types that feed them (`packages/shared/specbundle.schema.ts` node shape gets optional `externalKey`). Parsing paths (`parseRuleCodeQuery`, `parseQuestionCode`) stay on numbers.
- Test: `packages/shared/item-code.test.ts` (or the existing test file for it), `packages/shared/acceptance-criteria.test.ts`, `apps/web/tests/unit/questions/code-label.test.ts`

**Interfaces:**
- Produces: `itemCodeLabel({ specScope, badge, ruleNumber?, externalKey? })`, `acCodeLabel({ number, externalKey? })`, `questionCodeLabel({ number, externalKey? })`.

- [ ] **Step 1: Write the failing tests:** `itemCodeLabel({specScope:'node',badge:12,externalKey:'B6'}) === 'B6'`; `itemCodeLabel({specScope:'screen',badge:3,ruleNumber:4,externalKey:'UI-6'}) === 'UI-6'`; empty string key falls back (`'#12'`, `'BR-4'`); `acCodeLabel({number:7,externalKey:'AC-31'}) === 'AC-31'`, `acCodeLabel({number:7}) === acCode(7)`; `questionCodeLabel({number:40,externalKey:'sc0101/Q13'}) === 'Q13'`, `questionCodeLabel({number:40}) === 'Q-40'`.
- [ ] **Step 2: Run** `pnpm --filter @canonspec/shared test` and the web unit test → FAIL.
- [ ] **Step 3:** Implement the helpers; update render callers; `pnpm typecheck` guides the threading.
- [ ] **Step 4: Run** shared tests, `pnpm typecheck`, `pnpm --filter @canonspec/viewer build && pnpm --filter @canonspec/viewer test`, `pnpm --filter web test:unit` → PASS (judge web unit as "no new failures"; known pre-existing failures are listed in the worktree setup notes).
- [ ] **Step 5: Commit** `feat: show an item's, AC's or question's original ID when it has one`.

### Task 3: CLI Markdown toolkit and the synthetic fixture

**Files:**
- Create: `apps/cli/lib/import/markdown.mjs`, `apps/cli/tests/import-markdown.test.mjs`
- Create: `apps/cli/tests/fixtures/ssot/` — a synthetic spec folder written for tests (invented product, two screens `sc0101` and `sc0102`, `_common/` with two files, `docs/` with `project-overview.md`, one reference doc and a `screen-flow.md`, a small PNG per screen, `annotation-boxes.json`, a `_QA.md` per screen, an `.html` beside each `.md`, an `assets/*_source-docs.md`). It follows the format of design §4 (frontmatter keys, `**BR-n.**` / `**UI-n.**` with `<a id>`, item tables per `### A.` area, data-spec and display tables, message and state tables, AC tables per `#### Khu X`, inline refs). Include on purpose: an escaped `\|` in a cell, a CRLF file, a BOM, an item without a box, a box without an item, an AC under the wrong area heading, an AC naming an unknown item, a `Partial` and a `Reflected` question, an unknown Type.

**Interfaces:**
- Produces (all pure, string in → data out):
  - `parseFrontmatter(text: string): { data: Record<string, string | string[] | null>, body: string }` (flat YAML: scalars, `[a, b]` lists, `- item` lists, empty values → `null`)
  - `normalizeText(text: string): string` (strip BOM, CRLF → LF)
  - `splitHeadings(body: string): Heading[]` — `Heading = { level: number, title: string, line: number, content: string, children: Heading[] }`
  - `parseTables(text: string): Table[]` — `Table = { headers: string[], rows: string[][], line: number }`; handles `\|`, inline code
  - `findColumn(headers: string[], ...keywords: string[]): number` — index of the first header containing any keyword (case-insensitive), `-1` if none
  - `stripTags(text: string): string` (remove `<a id="…"></a>`), `extractRefs(text: string): Ref[]` — `Ref = { kind: 'anchor' | 'common' | 'question', target: string, label?: string, raw: string }` for `[label](#br-3)`, `*(_common/x.md BR-1)*`, `*(Q12)*`
- Produces: the fixture path `apps/cli/tests/fixtures/ssot/`.

- [ ] **Step 1: Write the failing tests** in `import-markdown.test.mjs` for each export, including Review Focus 1 (a row `| B2 | a \| b | `x|y` |` → 3 cells `B2`, `a | b`, `` `x|y` ``) and Review Focus 2 (CRLF + BOM text parses to the same headings and tables as the LF version).
- [ ] **Step 2: Run** `cd apps/cli && node --test tests/import-markdown.test.mjs` → FAIL.
- [ ] **Step 3:** Implement `markdown.mjs` (node built-ins only); write the fixture.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(cli): Markdown toolkit for spec import, with a synthetic ssot fixture`.

### Task 4: `ssot` parser and folder discovery

**Files:**
- Create: `apps/cli/lib/import/discover.mjs`, `apps/cli/lib/import/formats/ssot.mjs`, `apps/cli/tests/import-ssot.test.mjs`

**Interfaces:**
- Consumes: Task 3 exports and fixture.
- Produces:
  - `discoverSpecFolder(path: string): { root: string, screens: ScreenFiles[], common: string[], docs: string[], skipped: string[] }` — `ScreenFiles = { screenId: string, spec: string, qa: string | null, boxes: string | null }`; `path` may be a folder or one `_SPEC.md` (then `screens` has one entry and `common` holds only its `depends_on` files that exist); `root` is the folder that holds `specs/` and/or `docs/` (walk up from a `_SPEC.md`).
  - `parseScreen(files: ScreenFiles, read: (p: string) => string | Buffer): { bundle: ScreenBundle, notes: Note[] }` — `Note = { kind: 'skipped-heading' | 'unknown-type' | 'unknown-status' | 'unknown-priority' | 'box-without-item' | 'item-without-box' | 'unresolved-ref' | 'missing-file', detail: string }`
  - `parseProject(root: string, common: string[], docs: string[], read): { bundle: ProjectBundle, notes: Note[] }` (skips `docs/screen-flow.md` and ignored files with notes of kind `'skipped-file'`, which `Note.kind` also includes)
  - `SsotFormatError` (thrown when `spec_format` is not `ssot`; message names the value).
- Mapping rules: design §5 and §7.6. Item `type` → `itemType`: the builder writes the table (e.g. Button/Nút → `Button`, Ô nhập/Text input → `Textbox`, Ô chọn/Select → `Dropdown`, Ô tích/Checkbox → `Checkbox`, Tiêu đề/Title → `Text`, unknown → `Text` + note). AC `section`: the area all targets share, else the heading's area. Images go in as `imageBase64` with `sha256`.

- [ ] **Step 1: Write the failing tests** (on the fixture): `sc0101` bundle has the exact item keys, `{vi, ja}` names, bbox for boxed items only, rules `BR-*` and `UI-*` plus `MESSAGES` and `STATES`, every AC with targets and the derived section (the wrong-heading AC lands in its targets' area), questions with mapped status/priority and `itemKey`, `screen.description` from the sections before the rules, `designs[0].key` = the boxes key; refs converted to `key:` form (`[@UI-6 …](key:UI-6)`, `[@BR-1 …](key:shared/_common/<name>)`); notes contain `item-without-box`, `box-without-item`, `unknown-type`, `unresolved-ref` for the unknown item, `skipped-heading` for related screens / source / history; project bundle has both `_common` files, the reference doc, the overview with its actors, and a `skipped-file` note for `screen-flow.md`; a spec with `spec_format: other` throws `SsotFormatError`; single-file discovery of `sc0102_SPEC.md` returns one screen and only its `depends_on` common files.
- [ ] **Step 2: Run** `cd apps/cli && node --test tests/import-ssot.test.mjs` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(cli): parse ssot spec folders into import bundles`.

### Task 5: Independent count and the report

**Files:**
- Create: `apps/cli/lib/import/count.mjs`, `apps/cli/lib/import/report.mjs`, `apps/cli/tests/import-report.test.mjs`

**Interfaces:**
- Produces:
  - `countInFile(specText: string, qaText: string | null, boxes: object | null): Counts` — `Counts = { items: string[], anchors: string[], br: string[], ui: string[], acs: string[], questions: string[] }` (ID lists, found by regex on raw text: table rows starting with an item ID inside area item tables, `<a id="br-…">`, `<a id="ui-…">`, rows starting `| AC-`, QA rows starting `| Q`, box keys) — deliberately not using `ssot.mjs`.
  - `compareCounts(file: Counts, bundle: ScreenBundle): Mismatch[]` — `Mismatch = { kind: keyof Counts, missingInBundle: string[], extraInBundle: string[] }`
  - `formatScreenReport(r: ScreenReport): string` and `formatRunReport(r: RunReport): string` — layout of design §7.5; mismatches as lines starting `!` ; `ScreenReport = { screenId, version, specPath, counts: Counts, server?: ImportResult, mismatches: Mismatch[], notes: Note[], historyUrl?: string, status: 'written' | 'dry-run' | 'blocked' | 'failed', error?: string }`.

- [ ] **Step 1: Write the failing tests:** on the fixture, `countInFile` lists equal the bundle keys (no mismatch); dropping one AC row from a copy of the bundle yields `{kind:'acs', missingInBundle:['AC-…']}`; `formatScreenReport` output contains `items      in file`, the `!` line for a mismatch, `skipped headings:`, and `edited in Canonspec:` when `server.edited` is non-empty.
- [ ] **Step 2: Run** → FAIL. **Step 3:** Implement. **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(cli): independent ID count and import report`.

### Task 6: Server — apply a screen bundle (screen, designs, sections, items, rules)

**Files:**
- Create: `apps/web/src/lib/spec-import/bundle-schema.ts` (zod schemas `screenBundleSchema`, `projectBundleSchema` matching design §7.2), `apps/web/src/lib/spec-import/hash.ts`, `apps/web/src/lib/spec-import/apply-screen.ts`, `apps/web/src/lib/spec-import/refs.ts`
- Test: `apps/web/tests/unit/spec-import/apply-screen.test.ts`

**Interfaces:**
- Produces:
  - `importRowHash(kind: 'node' | 'ac' | 'question' | 'shared' | 'actor' | 'overview', content: unknown): string` — sha256 of a canonical JSON of the imported fields only (node: name, type, section code, bbox, design key, spec fields; rule: name, logic; …)
  - `resolveKeyRefs(text: string, keys: Map<string, { kind: 'node' | 'shared', id: string }>): { text: string, unresolved: string[] }` — `key:X` → `spec:node/<id>` / `spec:shared/<id>`; unknown keys become the plain label.
  - `applyScreenBundle(tx: PrismaTx, actor: SessionUser, projectId: string, bundle: ScreenBundle, opts: { force: boolean }): Promise<ScreenImportResult>` — `ScreenImportResult = { screenDbId: string, screenId: string, counts: Record<'designs'|'sections'|'items'|'rules'|'acs'|'questions', { created: number, updated: number, deleted: number, unchanged: number }>, edited: { kind: string, key: string }[], keptNotInFile: { kind: string, key: string }[], handMade: number, unresolved: string[], designsReplaced: string[] }` (ACs and questions filled by Task 7)
- Steps inside one transaction (design §7.3 steps 1–5): find/create screen; refuse a screen that exists with zero keyed rows ("not made by an import"); `assertScreenEditable`; `withScreenVersions(tx, [id], { actorId, source: 'import', reason })`; designs by key (reuse the `createDesignFromImage` internals for new and changed images — extract a tx-friendly helper from `apps/web/src/lib/design-ingest/image.ts` if needed, keeping the route's behaviour); sections; items and rules upsert with `importHash`, edited rows skipped unless `force`, vanished keyed rows deleted unless edited; refs resolved last.
- The image file write cannot roll back with the DB: write image files before the transaction to staged paths (as `writeFilesThenTransact` does) and remove them if the transaction fails.

- [ ] **Step 1: Write the failing tests** (unit DB): first import creates the screen (`name`, `version`, `designUrl`, `description` from the bundle, status `draft`), 1 design, sections, items with bbox (`anchorStatus` confirmed) and rules with keys, items and rules carrying the node status the viewer shows (not `draft`; check the viewer's filter in `packages/viewer` / the bundle builder to pick it); a second identical import → all `unchanged`, no new screen version content; change one item's name in the bundle → that node `updated`, same `id`; edit a node's name directly in the DB, re-import → node listed in `edited`, not overwritten; with `force` → overwritten; remove an item key from the bundle → node deleted; remove an edited one → kept, listed in `keptNotInFile` (Review Focus 4); approved screen → throws the locked error; screen with hand-made nodes only → refused; `key:UI-6` in an item's logic becomes `spec:node/<id of UI-6>`; unknown key → plain label + `unresolved`; a bundle with an item bbox but no design → item unanchored, no throw (Review Focus 3); image with same sha256 → design not replaced; different sha → listed in `designsReplaced`.
- [ ] **Step 2: Run** `pnpm --filter web test:unit -- spec-import/apply-screen` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(web): apply an imported screen bundle (designs, sections, items, rules)`.

### Task 7: Server — ACs and questions in the screen bundle

**Files:**
- Modify: `apps/web/src/lib/spec-import/apply-screen.ts`
- Test: `apps/web/tests/unit/spec-import/apply-screen-ac-questions.test.ts`

**Interfaces:**
- Consumes: Task 6 (`applyScreenBundle`, `importRowHash`, `resolveKeyRefs`).
- ACs by key (`AC-n`): create (number assigned as today), update `given`/`when`/`then`/section/targets, delete vanished unedited ones; status `confirmed`, verify `manual`; write AC revisions the way the existing AC write core does. Targets: keys → node ids; unknown keys dropped and listed in `unresolved` (Review Focus 5).
- Questions by key (`<screenId>/Qn`): create (number assigned as today, `screenId` and `nodeId` set, `createdVia: 'ui'`), update body/answer/priority/status; vanished keyed questions → `status: 'closed'` (never deleted), listed in `keptNotInFile`.

- [ ] **Step 1: Write the failing tests:** ACs created with keys, targets and sections; re-import unchanged → `unchanged`; AC edited in DB → `edited`, kept; AC with an unknown target → created with the known targets only, unknown listed; question statuses as mapped in the bundle; a question removed from the bundle → closed, not deleted; question edited in DB (status changed) → `edited`.
- [ ] **Step 2: Run** → FAIL. **Step 3:** Implement. **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(web): imported acceptance criteria and questions`.

### Task 8: Server — project bundle and the two MCP tools

**Files:**
- Create: `apps/web/src/lib/spec-import/apply-project.ts`, `apps/web/src/lib/mcp/import-tools.ts`
- Modify: `apps/web/src/lib/mcp/tools.ts` (`registerImportTools(server, actor)` in `registerMcpTools`), `apps/web/tests/unit/access/coverage.test.ts` (add `lib/mcp/import-tools.ts` / `import-tools.ts` to both registrar lists)
- Test: `apps/web/tests/unit/spec-import/apply-project.test.ts`, `apps/web/tests/mcp/import-tools.test.ts`

**Interfaces:**
- Produces:
  - `applyProjectBundle(tx, actor, projectId, bundle: ProjectBundle, opts: { force: boolean }): Promise<ProjectImportResult>` — shared specs by key (create via the shared-spec core, update logic in place, edited → skipped unless force, vanished → kept + listed, linked-item count reported as `sharedLinkedItems`), overview body (whole body replaced unless edited), actors by key (update in place, create missing, never delete).
  - MCP tool `import_screen_bundle` input `{ projectId: string, bundle: ScreenBundle, dryRun?: boolean, force?: boolean }` → structured `ScreenImportResult` + `historyUrl`; `import_project_bundle` input `{ projectId, bundle: ProjectBundle, dryRun?, force? }` → `ProjectImportResult`. Both: `mcpAuthorize` with role `editor` on the project; `dryRun` runs inside the transaction and throws a rollback sentinel caught to return the result; staged image files removed on dry run.
  - `historyUrl`: the screen's history page URL built with `appUrlBase()` like other tools build links.

- [ ] **Step 1: Write the failing tests:** unit — project bundle creates shared specs and actors with keys; re-import unchanged → `unchanged`; edited shared spec kept; MCP — `import_screen_bundle` with the fixture-shaped bundle (build it in the test from small inline data, base64 of a tiny PNG) returns counts and `historyUrl`; `dryRun: true` → same counts, nothing in the DB afterwards, no image file left; a viewer-role key → refused; `import_project_bundle` works and is idempotent.
- [ ] **Step 2: Run** `pnpm --filter web test:unit -- spec-import` then (not concurrently) `pnpm --filter web test:mcp -- import-tools` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4: Run** both (one after the other) → PASS; coverage test passes.
- [ ] **Step 5: Commit** `feat(web): import_screen_bundle and import_project_bundle tools`.

### Task 9: CLI command `canonspec import`

**Files:**
- Create: `apps/cli/lib/import/run.mjs`, `apps/cli/tests/import-command.test.mjs`
- Modify: `apps/cli/lib/commands.mjs` (command `import`, usage line: `import <folder|file> [--project <id>] [--dry-run] [--json] [--force] [--yes]   Load a spec folder (ssot format) into a project`), `apps/cli/README.md`

**Interfaces:**
- Consumes: Tasks 3–5 (`discoverSpecFolder`, `parseScreen`, `parseProject`, `countInFile`, `compareCounts`, `formatScreenReport`, `formatRunReport`) and the MCP tools of Task 8 through `callMcpToolResult` (as `runCall` does).
- Produces: `runImport({ cwd, args, flags, connect, call = callMcpToolResult, read, print, printError, confirm }): Promise<number>` — exit 0 all written / dry-run clean; 1 usage error; 2 any screen failed, blocked by a mismatch, or blocked by edited rows (without `--force`).
- Order: project bundle, then screens in discovery order; a failing screen does not stop the rest. A count mismatch blocks that screen unless `--force`. Project choice: `--project`; else the single project of `.canonspec.json`; else create one named after the folder via `create_project` then `set_project_languages` (`vi` primary, `ja`), asking with `confirm` unless `--yes`.

- [ ] **Step 1: Write the failing tests** with a fake `call` (records tool names and args, returns canned results): folder import calls `import_project_bundle` once then `import_screen_bundle` per screen; `--dry-run` passes `dryRun: true` everywhere; a mismatch (fixture copy with a damaged AC row) blocks that screen, exit 2, the other screen still sent; `--force` sends it; server `edited` non-empty → exit 2 without `--force`; unknown `spec_format` → that screen `failed`, message names the value; `--json` prints a parseable `RunReport`; no project and no `--yes` → `confirm` is asked.
- [ ] **Step 2: Run** `cd apps/cli && node --test tests/import-command.test.mjs` → FAIL.
- [ ] **Step 3:** Implement; wire into `commands.mjs`; README section with the workflow of design §8 (steps 1–4).
- [ ] **Step 4: Run** the new tests and the full CLI suite `pnpm --filter canonspec test` → PASS.
- [ ] **Step 5: Commit** `feat(cli): canonspec import`.

### Task 10: End-to-end on a throwaway local install

- [ ] **Step 1:** With `CANONSPEC_HOME` set to a temp folder (never the user's own `~/.canonspec`), build the CLI (`pnpm --filter canonspec build`), `canonspec init`, then `canonspec import apps/cli/tests/fixtures/ssot --yes --dry-run` → report with no mismatch; then without `--dry-run` → written; run again → everything `unchanged`; edit one item in the web UI, re-import → that item listed as edited, exit 2; `--force` → overwritten; open the history link → the item diff shows.
- [ ] **Step 2:** Same temp install, the real sample folder (developer machine only, nothing copied into the repo): `--dry-run` → record the counts and every note in the design doc §9 as "real-sample check" (numbers and note kinds only, no content); fix parser gaps it reveals with fixture cases added to Task 3/4 tests (synthetic), then run again until the dry run has no mismatch.
- [ ] **Step 3:** Stop the temp server, delete the temp home (cleanup rule). Commit `docs: spec import end-to-end results`.
