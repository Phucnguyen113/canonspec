# Spec rewrite, parts 2 and 3: reading layer, tools, checks and the rewrite skill — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An agent can rewrite one screen (and the project parts) into readable Vietnamese content stored in Canonspec, with every element linked to the source pieces it was written from; deterministic checks run after every write; after a sync the agent updates only what is stale or not rewritten yet, or acknowledges a change with a note that a person reviews later.

**Architecture:** New schema fields hold the card parts that Canonspec had no place for (facts, gaps, AC title and wait question, the spec issue). A new server module `apps/web/src/lib/reading/` writes a whole screen in one transaction (upsert by external key, `rewritten` / `added` / `dropped` links at the current piece hashes, one screen version with source `rewrite`) and runs the checks. New MCP tools (`get_source`, `write_reading_screen`, `write_reading_project`, `check_reading`, `ack_source_change`, `list_source_acks`, `mark_source_acks_reviewed`, `revert_to_verbatim`) reach it; the CLI gains `canonspec check`. A new skill `spec-rewrite` holds the person's rules and the procedures and reaches Canonspec only through `canonspec call`. Part 1's carry-over items (design §10) are fixed first. No viewer change (part 4).

**Tech Stack:** Next.js + Prisma + zod + vitest (unit) + Playwright MCP tests in `apps/web`; Node ≥ 22.12 ESM zero-dependency CLI in `apps/cli`; Markdown skills with `node:test` lint tests in `apps/skills`.

**Spec:** `docs/design/2026-12-22-spec-rewrite-design.md` (§5.3–5.8, §6 parts 2–3, §10 carry-over, §11 decisions for parts 2–3). Part 1 plan: `docs/design/2026-12-22-spec-rewrite-part1-plan.md` (its key formats and link rules hold).

## Global Constraints

- No LLM in product code. The checks are deterministic. Only the skill (Task 11) is run by an LLM agent.
- Client material never enters the repo: tests and skill examples use the synthetic fixture (`apps/cli/tests/fixtures/ssot`, `ssot-v2`), its library domain (`蔵書検索`…) and invented values. The real folder is read only on the developer machine (Task 12).
- Reading text is stored in the project's primary language (`vi` here): a string field of the write input goes into the primary-language key of the row's Loc; other languages of an existing row stay as they are, except `itemName`, which the input gives as a Loc (`{ vi, ja }`).
- Reserved part keys, exported from `packages/shared/reading-parts.ts`: `READING_PARTS = ['ROLES', 'DEFAULTS', 'COMMON', 'ERRORS', 'RELATED', 'GLOSSARY', 'HISTORY'] as const` (display order) and `AC_CONTEXT = 'AC_CONTEXT'`. Parts are `specScope: 'screen'` nodes.
- Input key formats (`write_reading_screen`): item `^[A-Z]{1,3}\d+$`; part: a reserved key, `AC_CONTEXT`, `^(BR|UI)-\d+$`, or `^[A-Z][A-Z0-9_]{1,30}$`; AC `^AC-\d+(\.\d+)?$`; question: `^Q\d+$` (a BrSE question, stored `<screenId>/Qn`) or `^I-\d+$` (a spec issue found while rewriting, stored `<screenId>/I-n`); section: its code.
- Every written element gives exactly one of `sources: string[]` (piece keys, at least one) or `added: string` (reason, 3–300 chars). A source key resolves in the screen's scope first, then the project's (`''`). Naming a removed piece, an unknown key, or a `Qn#state` / `meta:version` piece is refused.
- Links the rewrite writes: mode `rewritten`, `hashAtWrite` = the piece's current hash, `syncId` = the project's newest finished sync. A project with no finished sync is refused: `Import the spec folder first (canonspec import <folder>): there is no source to link to.`
- `dropped: [{ piece, reason }]` is stored as a `dropped` link with no element (`note` = reason, `hashAtWrite` = current hash). One per piece (the index of part 1). `setLinks` and every import path leave `dropped` and `added` links alone.
- Agent self-acknowledgement (the person's decision, 2026-12-22): the agent may acknowledge a source change without asking; the note is required (at least 10 characters after trim); each acknowledged link writes a `SourceAck` row with `via: 'agent' | 'ui'` and `reviewedAt: null`; unreviewed acks are counted in every check result and listed by `list_source_acks`. Only a person marks them reviewed (the skill never calls `mark_source_acks_reviewed` on its own).
- Screen versions written by these tools use source `rewrite` (`VersionSource` gains it; the column is a plain string, no migration).
- A partly covered verbatim element stays whole (part 1's agreed limit, kept): it is deleted only when every piece it names is covered by another element's `rewritten` or `dropped` link. The coverage check lists the uncovered pieces so the agent finishes them.
- Elements a write deletes (`replace: true`, `revert_to_verbatim`) are not rebuilt verbatim on the server (the 1a builder lives in the CLI): their pieces show as `notShown` until the next `canonspec import`, which recreates them. The tool result says so and gives the command with the last sync's commit.
- Web tests: `pnpm --filter web test:unit` and `pnpm --filter web test:mcp` never run at the same time. Prisma CLI against any database other than the developer's own always with an explicit `DATABASE_URL=…`. Judge web unit runs as "no new failures" (known: `ac/test-results-import` "next export…", `shared-spec-core` stale-version flaky in a full parallel run; MCP: `design-revisions replace_design_html` without a renderer).
- Each task ends with a commit on `phucrr/spec-rewrite`, message ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. Rewrite a screen, then import the same commit again → nothing written, no stale, rewritten rows untouched, no verbatim row recreated for a covered piece (Task 6, `re-import after a rewrite writes nothing`).
2. One bad entry in `write_reading_screen` (an unknown source key in the 40th AC) → nothing of the call is stored: no row, no link, no version (Task 6, `a bad entry rolls back the whole screen`).
3. After a rewrite, the BrSE answers `Q3` and rewords `AC-2` → `Q3` status and answer follow the file, its body stays, it is not stale; `AC-2.1` and `AC-2.2` (both linked to `AC-2`) are stale; `get_source stale` shows `AC-2`'s old and new text (Task 5, `answer and reword after a rewrite`).
4. Japanese check: `貸出 (kashidashi – cho mượn)`, `` `貸出` (cho mượn) `` and `itemName.ja` give no warning; `貸出 là nút chính` gives one; a Vietnamese-only text gives none (Task 8, `japanese meaning`).
5. An agent acknowledges a stale `B2` → `B2` current again, one `SourceAck` with `via: 'agent'`, `acksWaitingReview: 1` in the next check result; a note of 5 characters is refused (Task 9, `agent ack waits for review`).

---

### Task 1: Schema and read shapes for the reading layer

**Files:**
- Modify: `apps/web/prisma/schema.prisma`; `apps/web/src/lib/source/links.ts` (`ElementKind` gains `'flow'` → column `flowId`; `sourceStatus` names a flow by its `externalKey`); `apps/web/src/lib/agent-spec/build-input.ts`; `packages/shared/render-agent-spec.ts` (`SpecDetail`); `apps/web/src/lib/ac/ac-write-core.ts` (`AcDTO`, `toDTO`); `apps/web/src/lib/questions/core.ts` (`QuestionView`); `apps/web/src/lib/screen-versions/record.ts` (`VersionSource`); `packages/shared/index.ts`
- Create: `apps/web/prisma/migrations/20261223100000_reading_layer/migration.sql`; `packages/shared/reading-parts.ts`; `packages/shared/source-url.ts`
- Test: `apps/web/tests/unit/source/reading-schema.test.ts`; `packages/shared/__tests__/source-url.test.ts`

**Interfaces:**
- Produces (Prisma):
  - `Spec.facts Json @default("{}")`, `Spec.gaps Json @default("{}")` (Loc Markdown).
  - `Node.noBoxReason String?`.
  - `AcceptanceCriterion.title String?`, `AcceptanceCriterion.waitQuestionId String?` (FK Question, `onDelete: SetNull`, indexed).
  - `Question.issue Json?`.
  - `Flow.externalKey String?` with `@@unique([projectId, externalKey])`.
  - `SourceLink.flowId String?` (FK Flow cascade, `@@unique([pieceId, flowId])`, `@@index([flowId])`); the migration drops and re-adds the CHECK of part 1 with `"flowId"` in both `num_nonnulls` lists.
  - `SourceAck { id, projectId (FK cascade), elementKind String, elementId String, elementKey String, pieceKey String, fromHash String?, toHash String, syncId String? (FK SourceSync SetNull), note String, actorId String?, via String, createdAt, reviewedAt DateTime?, reviewedById String? ; @@index([projectId, reviewedAt]) }` (no FK to the element: the ack outlives it as history).
- Produces (TS):
  - `SpecDetail.facts?: Loc` and `SpecDetail.gaps?: Loc`, set by `buildAgentSpecInput` only when the Loc has text, so the content fingerprint of every existing screen is unchanged.
  - `AcDTO.title: string | null`, `AcDTO.waitQuestionId: string | null`; `QuestionView.issue: ReadingIssue | null`.
  - `VersionSource = 'web' | 'mcp' | 'excel' | 'shared' | 'import' | 'rewrite'`.
  - `READING_PARTS`, `AC_CONTEXT`, `type ReadingPart` in `reading-parts.ts`.
  - `sourceUrl(args: { repoUrl: string | null; commit: string | null; path: string; lineStart: number; lineEnd: number }): string | null` → `${repoUrl}/blob/${commit}/${path}#L${lineStart}` (`-L${lineEnd}` when they differ); null when `repoUrl` or `commit` is null. Path segments are URI-encoded, slashes kept.
  - `ReadingIssue` type in `packages/shared/reading-parts.ts`: `{ title: string; box?: { designKey: string; x: number; y: number; w: number; h: number }; context: string; sides: ReadingIssueSide[]; impact: string }`, `ReadingIssueSide = { label: string; quote: string } & ({ piece: string; commit: string | null; path: string; lineStart: number; lineEnd: number; hash: string } | { url: string })`.

- [ ] **Step 1: Write the failing tests.** `reading-schema.test.ts`: a link with `flowId` only → ok; a link with `flowId` and `nodeId` → check violation; deleting a Flow deletes its links; deleting a Question nulls `waitQuestionId` of its ACs; a `SourceAck` survives deleting its node; `buildAgentSpecInput` of a screen whose spec has `facts: {}` returns no `facts` key and the same fingerprint as before the migration (compare with a fixture value computed in the test from a spec without the column), and with `facts.vi` set returns it. `source-url.test.ts`: `sourceUrl({repoUrl:'https://github.com/o/r', commit:'abc1234', path:'specs-x/sc 01/a.md', lineStart:5, lineEnd:7})` → `https://github.com/o/r/blob/abc1234/specs-x/sc%2001/a.md#L5-L7`; equal lines → `#L5`; null repo → null.
- [ ] **Step 2: Run** `pnpm --filter web test:unit -- source/reading-schema` and `pnpm --filter @canonspec/shared test -- source-url` → FAIL.
- [ ] **Step 3: Edit the schema; create the migration** with `prisma migrate dev --create-only` against a throwaway database (explicit `DATABASE_URL`), then hand-edit the CHECK. Add the TS fields and constants.
- [ ] **Step 4: Run** both tests → PASS; `pnpm --filter web exec tsc --noEmit` → no errors; `pnpm --filter web test:unit -- agent-spec screen-versions ac questions` → no new failures.
- [ ] **Step 5: Commit** `feat(web): reading layer fields (facts, gaps, AC title and wait question, spec issue, flow links, acks)`.

### Task 2: Split `apply-screen.ts` (no behaviour change)

**Files:**
- Modify: `apps/web/src/lib/spec-import/apply-screen.ts`
- Create: `apps/web/src/lib/spec-import/apply-designs.ts` (staging and design rows: `prepareImport`, `PreparedImport`, the design part of `applyScreenBundle`), `apps/web/src/lib/spec-import/apply-nodes.ts` (`NodeContent`, `contentOfRow`, `nodeHash`, `legacyNodeHash`, `followGeometry`, `writeNode`, the item / rule loop), `apps/web/src/lib/spec-import/apply-sections.ts` (sections and the screen's own fields)

**Interfaces:**
- Produces: `writeNode` exported from `apply-nodes.ts` with its current signature (Task 6 reuses it for item and part rows); `apply-screen.ts` keeps `importScreenBundle`, `applyScreenBundle`, the result types and `ImportRefusedError`, and stays under 300 lines. Every other module's imports keep working (re-export what moved if a caller outside `spec-import/` imports it).

- [ ] **Step 1: Run** `pnpm --filter web test:unit -- spec-import source` and record the pass count.
- [ ] **Step 2: Move** the code; no logic change, comments moved with the code they describe.
- [ ] **Step 3: Run** the same tests → same pass count; `tsc --noEmit` clean; `wc -l` of every file in `spec-import/` under 450.
- [ ] **Step 4: Commit** `refactor(web): split the screen import into designs, sections and nodes modules`.

### Task 3: Part 1 carry-over fixes on the server

**Files:**
- Modify: `apps/web/src/lib/source/links.ts`, `apps/web/src/lib/spec-import/decide.ts`, `apps/web/src/lib/spec-import/apply-nodes.ts`, `apps/web/src/lib/spec-import/apply-project.ts`, `apps/web/src/lib/mcp/import-tools.ts` (output schema), `apps/cli/lib/import/report.mjs` (one new line)
- Test: `apps/web/tests/unit/source/links.test.ts`, `apps/web/tests/unit/spec-import/apply-screen.test.ts`, `apps/web/tests/unit/spec-import/apply-project.test.ts`, `apps/cli/tests/import-report.test.mjs`

**Interfaces:**
- `setLinks` manages only `verbatim` and `rewritten` links of the element; `dropped` and `added` links are never deleted or changed by it. `linksForVerdict`'s `kept` list is unchanged (it already lists only those two modes).
- 1a geometry: for a node with no links, `nodeHash(row) === nodeHash(want)` → verdict `unchanged` (a moved box alone is not an edit); otherwise the 1a test as today.
- A row owned only through an `added` link with note `KEPT_BEFORE_TRACKING` whose element's pieces are in the file again: the `added` link is replaced by `rewritten` links to those pieces with `hashAtWrite: null` (stale, so a person looks at it).
- Project rows (shared specs, overview, actors) whose pieces are all covered stay (they may be the target of a `key:` reference or a linked item) and are counted in a new `ProjectImportResult.covered: ImportRowRef[]`; the CLI report prints `kept, every piece rewritten elsewhere: <keys>`.

- [ ] **Step 1: Write the failing tests:** `setLinks keeps dropped and added links` (an element with a `dropped`-mode link inserted directly and an `added` link; `setLinks` with one verbatim link → both still there); a question whose `Q1` link is rewritten and which also has a `dropped` link, re-imported with `Q1#state` changed → the dropped link is still there; `moved box on a 1a node is not an edit` (1a row: no links, `importHash` = legacy hash; move its bbox in the DB; re-import → `unchanged`, links verbatim, bbox follows the file); `kept row whose piece returns` (a row with only a `KEPT_BEFORE_TRACKING` link, bundle names an existing piece for it → links `rewritten` with null hash, listed stale); project: a shared spec whose pieces all carry another element's rewritten link → row kept, in `covered`; `formatProjectReport` prints the `covered` line.
- [ ] **Step 2: Run** `pnpm --filter web test:unit -- source/links spec-import` and the CLI report test → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the `spec-import` and `source` unit folders and the CLI suite → PASS.
- [ ] **Step 5: Commit** `fix(web): dropped and added links survive imports; a moved 1a box is not an edit; covered project rows are reported`.

### Task 4: Narrower pieces for the screen version and the roles table; intro blockquotes shown

**Files:**
- Modify: `apps/cli/lib/import/pieces.mjs`, `apps/cli/lib/import/attach-pieces.mjs`, `apps/cli/lib/import/count.mjs`, `apps/cli/lib/import/formats/ssot.mjs` (line ~622: stop dropping `>` lines from the description), `apps/web/src/lib/spec-import/apply-sections.ts` (screen fields), `apps/web/src/lib/spec-import/apply-project.ts` (actors)
- Test: `apps/cli/tests/import-pieces.test.mjs`, `apps/cli/tests/import-ssot.test.mjs`, `apps/web/tests/unit/spec-import/apply-screen.test.ts`, `apps/web/tests/unit/spec-import/apply-project.test.ts`

**Interfaces:**
- New screen piece `meta:version` (kind `meta`): the frontmatter's `version:` line only; `meta` keeps the other frontmatter lines (its text no longer holds the version line). A screen with no `version:` has no `meta:version` piece. `screen.pieces` names both.
- The screen's `version` field always follows the file, rewritten screen or not (as a question's status does): it leaves the screen edit hash, and `meta:version` is always verbatim (`alwaysVerbatim`, as `Qn#state`).
- New project pieces `<overviewKey>#role:<pieceSlug(actor name)>` (kind `shared`), one per roles-table row the actors are read from; the piece holding the roles table no longer claims those rows. Each actor names only its row piece; the overview names every `<overviewKey>#*` piece, as now.
- The screen description keeps blockquote lines of the intro sections (images stay out).

- [ ] **Step 1: Write the failing tests:** fixture v1 sc0101 has `meta:version` with text `version: <the fixture's value>` and `meta` without it; v2 changes only the version of sc0102 (add that to the `ssot-v2` overlay) → only `meta:version` changed; server: a rewritten screen (owned link on `meta` and `intro:*`) imported with a new version → not stale, `version` updated; each actor of the fixture overview names exactly one `#role:` piece; `comparePieces` still `[]` for both fixture screens; sc0101's description contains the text of the fixture's intro blockquote (add one to the fixture if it has none).
- [ ] **Step 2: Run** the CLI suite and `pnpm --filter web test:unit -- spec-import` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(cli,web): the version line and each roles row are their own pieces; intro blockquotes reach the description`.

### Task 5: Reading status and `get_source`

**Files:**
- Create: `apps/web/src/lib/reading/status.ts`, `apps/web/src/lib/mcp/reading-tools.ts`
- Modify: `apps/web/src/lib/mcp/tools.ts` (register), `apps/web/src/lib/usage/registry.ts`
- Test: `apps/web/tests/unit/reading/status.test.ts`, `apps/web/tests/mcp/reading-tools.test.ts`

**Interfaces:**
- `readingStatus(tx, args: { projectId: string; scope: string }): Promise<ReadingStatus>` with `ReadingStatus = { owned: boolean; stale: StaleDetail[]; notShown: string[]; notRewritten: string[]; dropped: { key: string; reason: string; stale: boolean }[] }`:
  - `owned`: the scope has an element with a `rewritten` or `added` link.
  - `stale`: as part 1's `sourceStatus`, plus for each piece `oldText` (text of the revision whose hash is the link's `hashAtWrite`, null when unknown), `newText` (current text, null when removed), `oldCommit`, `newCommit` (commits of those revisions' syncs). Also flows (`kind: 'flow'`, key = externalKey).
  - `notShown`: pieces not removed with no link at all (part 1's "not shown anywhere").
  - `notRewritten`: when `owned`, pieces not removed whose only links are `verbatim`, of kinds `item`, `data`, `display`, `rule`, `msg`, `state`, `ac`, `question`, `area`, `intro`, `shared`; else `[]`. (`question-state` and `meta:version` never count.)
  - `dropped`: dropped links of the scope; `stale` when the piece's hash differs from `hashAtWrite` or the piece is removed.
- Tool `get_source({ projectId, screen?: string (screenId; omitted = project scope), filter: 'all' | 'stale' | 'uncovered' = 'all' })` → `{ scope, sync: { commit, ref, repoUrl, finishedAt } | null, pieces: SourcePieceView[], stale: StaleDetail[], counts: { pieces, stale, notShown, notRewritten, dropped } }`. `SourcePieceView = { key, kind, path, lineStart, lineEnd, text, hash, removed: boolean, url: string | null (sourceUrl at the newest sync's commit), links: { kind: string; key: string; mode: LinkMode; current: boolean }[] }`. `filter: 'uncovered'` returns `notShown` ∪ `notRewritten` pieces; `'stale'` returns the pieces of `stale` and stale `dropped`. Reader role.

- [ ] **Step 1: Write the failing tests** (`status.test.ts`, fixture bundles through `makeBundle` as part 1 tests do, rewritten links inserted directly): a screen with no owned element → `owned: false`, `notRewritten: []`; one owned item → `notRewritten` lists every verbatim piece of the listed kinds and not `Q1#state`; a rewritten link at an old hash → `stale` with `oldText` / `newText` / commits; `answer and reword after a rewrite` (Review Focus 3: links for `Q3` rewritten and `AC-2.1`, `AC-2.2` rewritten to `AC-2`; import v2) → `Q3` not stale, `AC-2.1` and `AC-2.2` stale with `AC-2`'s old and new text. MCP: `get_source` with `filter: 'uncovered'` returns only those pieces; each piece has `url` with the sync commit when the sync has a `repoUrl`; a non-member token is refused.
- [ ] **Step 2: Run** `pnpm --filter web test:unit -- reading/status` → FAIL; then (unit tests stopped) `pnpm --filter web test:mcp -- reading-tools` → FAIL.
- [ ] **Step 3: Implement.** `sourceStatus` (part 1) stays for the import report.
- [ ] **Step 4: Run** both → PASS.
- [ ] **Step 5: Commit** `feat(web): reading status and get_source (stale with old and new text, not shown, not rewritten)`.

### Task 6: `write_reading_screen` — screen fields, sections, items, parts, dropped pieces

**Files:**
- Create: `apps/web/src/lib/reading/write-schema.ts` (zod input), `apps/web/src/lib/reading/resolve-sources.ts`, `apps/web/src/lib/reading/owned-links.ts`, `apps/web/src/lib/reading/write-screen.ts`
- Modify: `apps/web/src/lib/mcp/reading-tools.ts`, `apps/web/src/lib/usage/registry.ts`
- Test: `apps/web/tests/unit/reading/write-screen.test.ts`, `apps/web/tests/mcp/reading-tools.test.ts`

**Interfaces:**
- Input (`ReadingScreenInput`), `.strict()` everywhere; `Src = { sources: string[] } | { added: string }`:
  ```
  { projectId, screen: string (screenId), expectedFingerprint?: string, replace?: boolean, reason?: string (≤ 500),
    fields?: { name?: string; description?: string } & Src,
    sections?: ({ code: string; name: string } & Src)[],                       // ≤ 30
    items?: ({ key; name: { vi: string; ja?: string }; type: ItemType; section?: string;
               required?: boolean; min?; max?; default?; formatPlaceholder?: string | null;
               logic: string; facts?: string; gaps?: string; noBox?: string } & Src)[], // ≤ 200
    parts?: ({ key; name: string; logic: string; section?: string } & Src)[],   // ≤ 50
    acs?: …, questions?: …,                                                      // Task 7
    dropped?: { piece: string; reason: string }[] }                              // ≤ 2000
  ```
- `resolveSources(tx, projectId, screenId, keys: string[]): Promise<Map<string, { id: string; hash: string; scope: string }>>` — throws `BusinessError('<entry>: unknown source piece "<key>"')`, `…: source piece "<key>" was removed in sync <commit short>`, `…: "<key>" always follows the file; do not name it`.
- `writeOwnedLinks(tx, args: { projectId: string; syncId: string; el: ElementRef; src: { pieces: { id: string; hash: string }[] } | { added: string } }): Promise<void>` — the element ends with exactly these `rewritten` links (or one `added` link with the reason); its `verbatim` links go, except to `alwaysVerbatim` pieces (`Qn#state`, `meta:version`), which are kept and refreshed.
- `writeReadingScreenCore(actor: SessionUser, input: ReadingScreenInput): Promise<ActionResult<ReadingScreenResult>>` with `ReadingScreenResult = { newFingerprint: string; written: { kind: string; key: string; action: 'created' | 'updated' }[]; deleted: { kind: string; key: string; why: 'replace' | 'covered' }[]; notShown: string[]; reimport: string | null; check: CheckResult }` (`CheckResult` from Task 8; until then the field holds `{ errors: [], warnings: [], counts: … }` from a stub that Task 8 replaces). `reimport` = `canonspec import <folder> --ref <commit short>` text when `notShown` is not empty (folder = the sync's `folderPath`, or `<folder>`).
- Behaviour, in one transaction (timeout 60 s), under `assertScreenEditable`, `runFingerprintGatedMutation` and `withScreenVersions(tx, [screenDbId], { actorId, source: 'rewrite', reason }, …)`:
  1. Validate every entry and resolve every source before the first write; an error names the entry (`items[3]: …`, as `screen-spec-batch-core.ts`).
  2. Upsert by external key, taking over the existing row (verbatim or owned) so its id, comments, box and history stay: sections by `code`; items and parts are `Node` rows with `externalKey` (`specScope` `node` / `screen`), written through `writeNode` (Task 2) with status `IMPORTED_NODE_STATUS` for new rows; `facts`, `gaps`, `noBoxReason` set on the row. An item row keeps its `designId` / `bbox`. A `SpecRevision` per written node as the import writes one.
  3. `writeOwnedLinks` for every written element; `fields` writes the screen's `name` / `description` and links the screen element.
  4. `dropped`: upsert one `dropped` link per piece; with `replace: true`, the screen scope's dropped links not listed are deleted.
  5. `replace: true`: owned elements of the screen (sections, nodes, ACs, questions with a `rewritten` or `added` link) not named in the call are deleted (questions from the BrSE are never deleted: their `rewritten` links become `verbatim` at the current hash instead, so the next import rewrites their text), listed with `why: 'replace'`.
  6. Verbatim elements of the screen whose named pieces are now all covered (part 1's `allCovered` over `coveredByOthers`) are deleted, `why: 'covered'`.
  7. `notShown` = `readingStatus(…).notShown` after the write.

- [ ] **Step 1: Write the failing tests** (`write-screen.test.ts`; fixture v1 imported first through `applyScreenBundle`):
  - writing item `B1` with `sources: ['item:B1', 'data:B1']` takes over the imported `B1` row (same id), `itemName.vi` / `logic.vi` / `facts.vi` set, `itemName.ja` kept, bbox unchanged, links exactly two `rewritten` at the current hashes; `display:B1` (when the fixture has it) is in `notRewritten`.
  - part `ERRORS` with `sources` = every `msg:*` key → the verbatim `MESSAGES` node is deleted (`why: 'covered'`); a part with `added: 'gom các rule chung'` has one `added` link.
  - an unknown source key, a removed piece, `Q1#state`, both `sources` and `added`, neither → refused with the messages above; `a bad entry rolls back the whole screen` (Review Focus 2) → no node changed, no link, `ScreenVersion` count unchanged.
  - one `ScreenVersion` with `source: 'rewrite'` per call; a stale `expectedFingerprint` is refused.
  - `replace: true` without `B1` after a write with `B1` → `B1` deleted, `item:B1` in `notShown`, `reimport` set; importing the same bundle again recreates `B1` verbatim.
  - `re-import after a rewrite writes nothing` (Review Focus 1): rewrite `B1`, `ERRORS`, section `A`, then `applyScreenBundle` with the same bundle → counts all `unchanged` (or `deleted` for covered rows not recreated), no `stale`, no new `ScreenVersion`, `B1` content unchanged.
  - `dropped: [{ piece: 'crosscheck', reason: 'bảng đối chiếu nội bộ' }]` → covered (not in `notShown`); import v2 with `crosscheck` changed → listed in `readingStatus().dropped` as stale; `replace: true` without it removes the link.
  - MCP: `write_reading_screen` refuses a viewer token; returns `written` in input order.
- [ ] **Step 2: Run** `pnpm --filter web test:unit -- reading/write-screen` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the unit test, then (unit stopped) `pnpm --filter web test:mcp -- reading-tools` → PASS.
- [ ] **Step 5: Commit** `feat(web): write_reading_screen writes a screen's cards and parts in one call, linked to their source pieces`.

### Task 7: `write_reading_screen` — ACs, questions and spec issues

**Files:**
- Create: `apps/web/src/lib/reading/write-acs.ts`, `apps/web/src/lib/reading/write-questions.ts`, `apps/web/src/lib/reading/issue.ts`
- Modify: `apps/web/src/lib/reading/write-schema.ts`, `apps/web/src/lib/reading/write-screen.ts`
- Test: `apps/web/tests/unit/reading/write-acs-questions.test.ts`, `apps/web/tests/unit/reading/issue.test.ts`

**Interfaces:**
- Input additions:
  ```
  acs?: ({ key; title: string (≤ 200); given: string; when: string; then: string;
           target: string (an item or part key of this screen); waitQuestion?: string;
           verify?: 'auto' | 'manual' } & Src)[],                                 // ≤ 400
  questions?: ({ key; item?: string; body: string; priority?: 'high' | 'normal' | 'low';
                 issue?: IssueInput } & Src)[]                                    // ≤ 100
  IssueInput = { title; box?: { designKey; x; y; w; h }; context; impact;
                 sides: ({ label; quote; piece: string } | { label; quote; url: string })[] (2–6) }
  ```
  `when` may be empty. `waitQuestion`: `Qn` / `I-n` of this screen, or a full external key (`sc0102/Q5`), or `Q-<number>`; unknown → refused.
- ACs: upsert by `externalKey` = key; a new AC gets `number` = screen max + 1 and `order` after the last; `sectionId` = the target's section; exactly one `AcceptanceCriterionTarget` (the target); `title`, `waitQuestionId` set; an `AcRevision` per write as `ac-write-core.ts` writes one.
- Questions: `Qn` must exist (imported from the file) → updates `body` (primary language), `nodeId` (the `item` key's node), `priority` if given, `issue`; `status`, `answer`, `answeredBy` untouched; links: `rewritten` to its sources, the `Qn#state` verbatim link kept. `I-n` → created with the next project number, `createdVia: 'agent'`, `status: 'open'`, `externalKey: '<screenId>/I-n'`, or updated when it exists.
- `issue.ts`: `resolveIssue(tx, projectId, screenId, input: IssueInput, sync: { id: string; commit: string | null }): Promise<ReadingIssue>` — for a `piece` side: the piece must resolve (as sources); the quote, whitespace-normalised (runs of whitespace → one space, trimmed), must occur in the piece's current text, whitespace-normalised, else `BusinessError('questions[i].issue.sides[j]: the quote is not in <key> at <commit short>')`; fills `commit`, `path`, `hash` and `lineStart` / `lineEnd` = the piece's lines when it is a table-row piece (one line), else `piece.lineStart` + the index of the text line where the quote starts (and where it ends). `box.designKey` must name a design of the screen. The question's own sources must include every `piece` its sides name (refused otherwise: `…: link the quoted pieces in sources`).

- [ ] **Step 1: Write the failing tests:** AC `AC-2.1` with `sources: ['AC-2']`, `target: 'B1'` → one target, section = `B1`'s section, `title` stored, and the verbatim `AC-2` deleted as covered (it has one piece, so the first split AC already covers it); `AC-2.2` also linking `AC-2` is accepted (a piece may have many rewritten links); `waitQuestion: 'Q1'` → `waitQuestionId` = the question's id; unknown wait question refused; `Q1` rewritten → body changed, status kept, then import v2 (answers `Q1`) → status and answer from the file, body kept; `I-1` created with `createdVia: 'agent'`; `issue.test.ts`: a quote with different spacing and a line break inside is found; a quote not in the piece refused with the exact message; a multi-line rule piece gives the line where the quote is; a table row piece gives its one line; a side with `url` keeps the url only.
- [ ] **Step 2: Run** `pnpm --filter web test:unit -- reading/write-acs-questions reading/issue` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the `reading` unit folder → PASS.
- [ ] **Step 5: Commit** `feat(web): rewritten ACs (one target, title, wait question) and questions with spec issues whose quotes are checked`.

### Task 8: The checks, `check_reading` and `canonspec check`

**Files:**
- Create: `apps/web/src/lib/reading/checks/load.ts` (one read of a screen into `ReadingModel`), `apps/web/src/lib/reading/checks/rules.ts` (pure check functions), `apps/web/src/lib/reading/checks/index.ts` (`runReadingChecks`), `apps/cli/lib/check.mjs`
- Modify: `apps/web/src/lib/reading/write-screen.ts` (replace the stub), `apps/web/src/lib/mcp/reading-tools.ts`, `apps/web/src/lib/usage/registry.ts`, `apps/cli/lib/commands.mjs` (usage line and dispatch), `apps/cli/README.md`
- Test: `apps/web/tests/unit/reading/checks.test.ts` (pure, on hand-built models), `apps/web/tests/unit/reading/checks-load.test.ts`, `apps/cli/tests/check-command.test.mjs`

**Interfaces:**
- `CheckResult = { errors: Finding[]; warnings: Finding[]; counts: { cards: number; parts: number; acs: number; acsTestableNow: number; issues: number; stale: number; notShown: number; notRewritten: number; acksWaitingReview: number } }`, `Finding = { check: CheckId; key: string; message: string }`.
- `runReadingChecks(tx, args: { projectId: string; screenDbId: string }): Promise<CheckResult>`; `runProjectReadingChecks(tx, projectId)` for shared specs, overview, actors and flows (the text checks and coverage only).
- Checks (`CheckId`), each a pure function `(m: ReadingModel) => Finding[]`; errors are also refused at write time by Tasks 6–7, so on stored data they show only after a source change:
  | id | level | rule |
  |---|---|---|
  | `own-pieces` | error | an owned item `X` links `item:X` when that piece exists; an owned AC `AC-n` or `AC-n.m` links `AC-n` when it exists; an owned `Qn` links `Qn` (the person's tightening, 2026-12-22) |
  | `coverage` | warning | one finding per `notRewritten` and `notShown` piece key of the screen, when the screen is owned |
  | `one-target` | warning | an owned AC has exactly one target and its section is the target's |
  | `card-ac-or-gap` | warning | an owned item card has an AC targeting it or non-empty `gaps` |
  | `split-numbering` | warning | an owned AC linked to piece `AC-n` has key `AC-n` or `AC-n.m` |
  | `japanese-meaning` | warning | in reading text (logic, facts, gaps, AC title/given/when/then, part logic, question body, issue text), each run of `[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+` (optionally inside backticks) is followed, before the next `.`, `!`, `?`, newline or table cell end, by a `(` … `)` holding a Latin letter. `itemName.ja` is not read |
  | `bare-screen-ref` | warning | the phrases `màn này`, `màn hình này`, `màn chi tiết`, `màn trước`, `màn sau`, `màn kia` (case-insensitive, word bounded); a screen id of the project not followed within 3 characters by that screen's name (case-insensitive) |
  | `duplicate-text` | warning | a sentence (split on `. `, `! `, `? `, newlines and list markers; whitespace-normalised, lowercased; at least 40 characters) appearing in two different elements of the screen |
  | `item-box` | warning | an owned item with no bbox and no `noBoxReason` |
  | `wait-question` | warning | an AC's wait question is closed (`Chờ` no longer applies) |
  | `issue-quote` | error | each `piece` side's quote is in the text of the piece revision with the side's `hash` |
- `acsTestableNow` = ACs of the screen whose wait question is null or not `open`.
- Tool `check_reading({ projectId, screen?: string })` → `CheckResult` (project scope when `screen` is omitted). Reader role.
- CLI: `CHECK_USAGE = 'Usage: canonspec check [<screenId>] [--project <id>] [--json]'`; prints counts, then errors (red) and warnings (yellow) grouped by check, at most 10 keys per check and `… and n more`; exit 0 without errors, 2 with errors, 1 usage.

- [ ] **Step 1: Write the failing tests:** one test per check id on a hand-built `ReadingModel` (finding and no-finding case each), including `japanese meaning` (Review Focus 4) and `貸出 (kashidashi – cho mượn) xong.` + `` `返却` (trả) `` → none; `bare-screen-ref`: `sc0102 Chi tiết sách` → none, `sc0102 mở ra` → one; `checks-load.test.ts`: after a Task 6–7 write on fixture sc0101, `counts.acsTestableNow` excludes the AC waiting on open `Q1`; `write_reading_screen` result carries the check; CLI: a fake `call` answering a `CheckResult` with one error → exit 2 and the grouped output exactly; `--json` prints the result.
- [ ] **Step 2: Run** `pnpm --filter web test:unit -- reading/checks` and `node --test tests/check-command.test.mjs` (in `apps/cli`) → FAIL.
- [ ] **Step 3: Implement.** Tune nothing yet against real text (Task 12 does).
- [ ] **Step 4: Run** the `reading` unit folder, the CLI suite, then (unit stopped) `pnpm --filter web test:mcp -- reading-tools` → PASS.
- [ ] **Step 5: Commit** `feat(web,cli): deterministic reading checks after every write, check_reading and canonspec check`.

### Task 9: Acknowledge, review and revert

**Files:**
- Create: `apps/web/src/lib/reading/ack.ts`, `apps/web/src/lib/reading/revert.ts`
- Modify: `apps/web/src/lib/mcp/reading-tools.ts`, `apps/web/src/lib/usage/registry.ts`
- Test: `apps/web/tests/unit/reading/ack-revert.test.ts`, `apps/web/tests/mcp/reading-tools.test.ts`

**Interfaces:**
- `ElementKey = { kind: 'item' | 'rule' | 'part' | 'ac' | 'question' | 'section' | 'screen' | 'shared' | 'overview' | 'actor' | 'flow'; key: string }` (`rule` and `part` both resolve to a `specScope: 'screen'` node).
- `ackSourceChange(tx, actor, input: { projectId; screen?: string; elements?: ElementKey[]; dropped?: string[] (piece keys); note: string; via: 'agent' | 'ui' }): Promise<{ acknowledged: { kind; key; piece: string }[]; ackIds: string[] }>` — for each element, every `rewritten` link that is stale: a changed piece → `hashAtWrite` = current hash, `syncId` = newest sync; a removed piece → the link is deleted (when it was the element's last link, an `added` link with the note replaces it). For each listed dropped piece: the same on its `dropped` link. One `SourceAck` per link. An element with nothing stale → refused: `<kind> <key> is not stale`. Note shorter than 10 characters → refused: `Say in the note why the source change does not affect the text (at least 10 characters).`
- Tools: `ack_source_change` (editor; MCP callers are `via: 'agent'`), `list_source_acks({ projectId, screen?, waiting?: boolean })` → `{ acks: { id, elementKind, elementKey, pieceKey, fromHash, toHash, note, via, actorName, createdAt, reviewedAt }[] }` (reader), `mark_source_acks_reviewed({ projectId, ackIds })` (editor; sets `reviewedAt`, `reviewedById`).
- `revertToVerbatim(tx, actor, input: { projectId; screen: string; elements: ElementKey[] })` → `{ deleted: { kind; key }[]; notShown: string[]; reimport: string }`; refuses an element with no `rewritten`/`added` link (`<kind> <key> is already verbatim`) and BrSE questions (`Qn` are never deleted: their links turn verbatim, as in Task 6 step 5). One screen version, source `rewrite`, reason `revert to verbatim`.

- [ ] **Step 1: Write the failing tests:** `agent ack waits for review` (Review Focus 5); acking a removed piece's link on an element with another link deletes only that link; on its only link → `added` link with the note; acking a non-stale element refused; dropped piece ack; `list_source_acks waiting: true` lists only unreviewed; `mark_source_acks_reviewed` sets `reviewedAt` and the next check's `acksWaitingReview` is 0; revert of `B1` deletes the row and lists `item:B1` in `notShown`; revert of a verbatim item refused; revert of `Q1` keeps the question with verbatim links.
- [ ] **Step 2: Run** `pnpm --filter web test:unit -- reading/ack-revert` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** unit, then (unit stopped) `pnpm --filter web test:mcp -- reading-tools` → PASS.
- [ ] **Step 5: Commit** `feat(web): acknowledge source changes with a note (agent acks wait for review) and revert an element to verbatim`.

### Task 10: `write_reading_project` — shared specs, overview, actors, flows

**Files:**
- Create: `apps/web/src/lib/reading/write-project.ts`
- Modify: `apps/web/src/lib/reading/write-schema.ts`, `apps/web/src/lib/mcp/reading-tools.ts`, `apps/web/src/lib/usage/registry.ts`, `apps/web/src/lib/spec-write/flows-core.ts` (export in-transaction helpers for create / set steps if the cores have none)
- Test: `apps/web/tests/unit/reading/write-project.test.ts`

**Interfaces:**
- Input: `{ projectId, replace?: boolean, shared?: ({ key: string (a shared spec externalKey, e.g. `_common/loan-rules`); name: string; logic: string } & Src)[], overview?: { body: string } & Src, actors?: ({ key: string; name: string; description?: string } & Src)[], flows?: ({ key: string (^[a-z0-9][a-z0-9-]{1,60}$); name: string; purpose?: string; steps: { screen?: string (screenId); external?: string; note: string }[] (1–60) } & Src)[], dropped?: { piece; reason }[] }`. Sources resolve in the project scope only.
- Shared specs written with `updateSharedSpecInTx` (the fan-out to linked items stays); a new key creates one (`createSharedSpecCore`'s in-transaction part). Flows upsert by `Flow.externalKey`; steps replaced as `setFlowStepsCore` does. `replace: true` deletes owned project elements not named (shared specs with linked items are refused by the shared-spec core's rule; the error names them).
- Result: `{ written, deleted, notShown, reimport, check: CheckResult }` (project checks).

- [ ] **Step 1: Write the failing tests:** after the fixture project import, writing `_common/loan-rules` with its `#BR-*` sources updates the row and the items linked to it; a flow `muon-sach` with two screen steps and `sources` = the `docs/screen-flow#*` pieces → those pieces leave `notShown`; actor written with its `#role:` piece; replace drops an unnamed owned actor; an unknown screen in a step refused.
- [ ] **Step 2: Run** `pnpm --filter web test:unit -- reading/write-project` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the `reading` unit folder; `tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** `feat(web): write_reading_project writes shared specs, overview, actors and flows with their source links`.

### Task 11: The `spec-rewrite` skill

**Files:**
- Create: `apps/skills/plugin/skills/spec-rewrite/SKILL.md`, `apps/skills/plugin/skills/spec-rewrite/rules.md`, `apps/skills/plugin/skills/spec-rewrite/write-input.md` (the `write_reading_screen` input with one short invented example per entry kind)
- Modify: `apps/skills/tests/skills.test.mjs` (`SKILLS` gains `spec-rewrite`; the "seven skills" test becomes eight; a content test for the new skill)

**Interfaces:**
- Frontmatter per the existing test: name `spec-rewrite`; description starts with the `.canonspec.json` gate sentence, then "Use to rewrite a BrSE spec folder imported with `canonspec import` into readable Vietnamese cards…", with example requests in Vietnamese (`viết lại spec màn sc0101 cho dễ đọc`, `spec gốc vừa đổi, cập nhật bản viết lại`), Japanese (`sc0101の仕様を読みやすく書き直して`) and English (`rewrite the imported spec of sc0101 for readers`).
- `rules.md` holds the person's rules 2–6 of 2026-12-22, in the person's words translated to plain English where needed, with invented examples from the fixture domain (no client names, screens or words):
  2. Language: Vietnamese; dev words stay English (Given/When/Then, placeholder, default, disabled, checkbox, toast…); every Japanese word carries its Vietnamese meaning (`貸出 (kashidashi – cho mượn)`); an item's main name is Vietnamese, the code only in parentheses.
  3. Sentences: no abbreviation, no missing subject; each sentence says who acts, which button, which screen opens ("Thủ thư bấm nút 貸出 (B4, nút cho mượn) ở sc0101 Tìm sách thì sc0102 Chi tiết sách mở ra."); screens by code and name, never "màn này" / "màn chi tiết"; one content in one place only.
  4. Layout: one card per item in the order code + Vietnamese name, type, 1–2 sentence description, open question, facts, spec gap, ACs, source; then the parts `ROLES` (Role & quyền), `DEFAULTS` (Default khi mở màn), `COMMON` (Rule chung), `ERRORS` (Lỗi), `RELATED` (Màn liên quan), `GLOSSARY`, `HISTORY` (Lịch sử thay đổi), and `AC_CONTEXT` (persona and today's date, once).
  5. ACs: one AC checks one behaviour of one item; a source AC with several checks is split keeping its number (`AC-6` → `AC-6.1`, `AC-6.2`, each linked to `AC-6`); Given with several data is a table; Then is a list, one check per line; an AC blocked by an open question gets `waitQuestion`; report the count testable now.
  6. Spec issues in five parts: title = a user action; the crop (the item's box, or `box`); context in 1–2 sentences; two or more sides with a verbatim quote each (the server checks it and pins the commit); impact with sample data, and the question to the BrSE with options in `body`.
- `SKILL.md` procedures (each step names the `canonspec call` operation):
  - **Rewrite a screen:** `get_source` (screen, `all`) → read the shared specs it depends on (`get_source` project scope) → write the whole screen in one `write_reading_screen` with `replace: true` (build the JSON in a file, `canonspec call write_reading_screen @<file>`), every element with `sources` (its own pieces first: item `X` → `item:X`, `data:X`, `display:X`; AC `AC-n.m` → `AC-n`), `added` only with a reason, `dropped` with a reason for what the reading layer leaves out → fix every error and warning the result lists, resend → report: cards, parts, ACs, testable now, issues, warnings left.
  - **Update after a sync:** `canonspec import <folder> --ref <ref>` (or the person ran it) → `get_source` `stale` and `uncovered` → for each stale element compare `oldText` / `newText`: when the reading text must change, rewrite that element (`write_reading_screen` without `replace`, only the changed elements); when it need not (typo, same meaning), `ack_source_change` with a note saying why — allowed without asking, the person reviews the acks later → cover each `uncovered` piece (write or drop) → `canonspec check <screen>` → report to the person what changed for the reader, and list the acks made (`list_source_acks waiting`).
  - **Project parts:** overview, actors, flows from `docs/screen-flow` (a branching graph becomes several linear flows; step notes say where it branches), shared specs, through `write_reading_project`.
  - **Large screens:** more than 150 pieces → one subagent per screen area writes its items, parts and ACs into a JSON file; the main agent merges them into one call (`replace: true` needs the whole screen in one call).
  - Never: write text that has no source and no `added` reason; acknowledge without a note; call `mark_source_acks_reviewed` unless the person says the acks are reviewed; run `revert_to_verbatim` without the person's yes.
- Content test (`spec-rewrite: rules 2–6, sources on every element, ack with a note, never mark reviewed on its own, replace in one call`): asserts the files contain `write_reading_screen`, `get_source`, `ack_source_change`, `check_reading` or `canonspec check`, `AC-6.1`, `waitQuestion`, `dropped`, `mark_source_acks_reviewed`, and no MCP tool name outside `canonspec call` (existing test), and every word cap holds.

- [ ] **Step 1: Write the failing test** (the content test and the count of eight skills).
- [ ] **Step 2: Run** `pnpm --filter @canonspec/skills test` → FAIL.
- [ ] **Step 3: Write** the three files.
- [ ] **Step 4: Run** → PASS (including "every operation the skills name is a server operation" and "every canonspec subcommand … exists").
- [ ] **Step 5: Commit** `feat(skills): spec-rewrite skill — readable Vietnamese cards from an imported BrSE spec, kept in step with the source`.

### Task 12: End to end, the skill trial and one real screen

**Files:**
- Modify: `docs/design/2026-12-22-spec-rewrite-design.md` (append "Parts 2–3 results" under §7); `apps/web/src/lib/reading/checks/rules.ts` only if the real run shows a false positive class (with a synthetic test for it, never real text)

- [ ] **Step 1:** Throwaway local install as in part 1 (temp `CANONSPEC_HOME`, `pnpm --filter canonspec build`, `canonspec init`, browser download skipped); temp git repo with fixture v1 then v2 committed as `specs-x/`; `canonspec import specs-x --ref HEAD~1 --yes`.
- [ ] **Step 2: Tools by hand:** write sc0101 with a hand-written JSON through `canonspec call write_reading_screen @file` (every item, `ERRORS`, `AC_CONTEXT`, `AC-2.1` / `AC-2.2`, `Q1` rewritten, one `I-1` issue with two quoted sides) → no error; `canonspec check sc0101` → counts printed; import `--ref HEAD` → `AC-2.1`, `AC-2.2` stale, `Q1` status from the file, not stale; `ack_source_change` on the typo-only `B2` change with a note → `list_source_acks waiting` shows it.
- [ ] **Step 3: Skill trial on the fixture** (costs model time: one run per model, no batch): reset to after step 1, then `claude -p` with `--plugin-dir apps/skills/plugin` in the temp repo (with a `.canonspec.json` pointing at the install), prompt `viết lại spec màn sc0101 cho dễ đọc`, model opus, then haiku. Record per run: errors, warnings by check, `acsTestableNow`, coverage left, tokens and time. Then for the opus run: import `--ref HEAD`, prompt `spec gốc vừa đổi, cập nhật bản viết lại` → record what it rewrote, what it acknowledged (with notes), and whether `canonspec check` is clean of errors.
- [ ] **Step 4: One real screen, on the developer machine only, nothing copied into the repo:** a throwaway project, `canonspec import <the client's spec folder> --ref <the last synced commit>` (the person gives both), then the skill on one screen the person names, model opus. The person reads the result in the board. Record counts and the check findings that were false positives; fix each false-positive class in `rules.ts` with a synthetic test.
- [ ] **Step 5:** Delete the throwaway installs and temp repo; append the results (no client words) to the design doc; commit `docs: spec rewrite parts 2–3 end-to-end and skill trial results`.
