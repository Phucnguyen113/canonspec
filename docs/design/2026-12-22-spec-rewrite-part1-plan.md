# Spec rewrite, part 1: source layer and links — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each `canonspec import` stores every piece of the BrSE files verbatim (file, lines, commit, hash), links every imported row to the pieces it came from, and reports per screen which pieces changed, which rows are now stale and which pieces nothing covers — replacing 1a's kept-edit / conflict logic.

**Architecture:** The CLI gains a piece extractor (raw Markdown → pieces with file lines) and a git reader (`--ref`), and sends pieces inside the existing bundles (format version 2), each bundle element naming its pieces. The server stores pieces and their revisions per sync, and in the same per-screen transaction decides each row by its links: verbatim rows follow the file as in 1a, rows edited in Canonspec become `rewritten` and are never overwritten, only flagged stale. Nothing in the viewer changes in this part.

**Tech Stack:** Node ≥ 22.12 ESM (`node:test`, zero dependencies) in `apps/cli`; Next.js + Prisma + zod + vitest (unit) + Playwright (MCP tests) in `apps/web`.

**Spec:** `docs/design/2026-12-22-spec-rewrite-design.md` (§5.1–5.4, §5.10, §6 part 1). Builds on `docs/design/2026-12-14-spec-folder-import-design.md` (1a, code in `apps/cli/lib/import/` and `apps/web/src/lib/spec-import/`).

## Global Constraints

- No LLM anywhere in this part. No new npm dependency in `apps/cli`; git is called with `execFile` (no shell).
- Client material never enters the repo. Tests use `apps/cli/tests/fixtures/ssot/` (v1) and the overlay `apps/cli/tests/fixtures/ssot-v2/` (Task 2). The real folder is read only on the developer machine (Task 11), never copied.
- Piece hash: `sha256` of the text after: CRLF/CR → LF, trailing spaces and tabs removed from every line, leading and trailing blank lines removed. Any other difference is a change. Computed on the server only (`sourcePieceHash`).
- Piece lines are 1-based lines of the original file, frontmatter included. Piece paths are repo-relative when the folder is in a git repo (`<show-prefix><path from import root>`), otherwise relative to the import root.
- Piece keys (screen scope = the screen's `screenId`; project scope = `''`):

  | Source | Key | Kind |
  |---|---|---|
  | Frontmatter | `meta` | `meta` |
  | Text from the H1 to the first H2 | `intro:top` | `intro` |
  | Each H2 before the first classified one (overview, purpose, roles, how it works), with its children | `intro:<slug>` | `intro` |
  | Area heading `### A. …` and the area's text outside tables and UI items | `area:A` | `area` |
  | Item table row | `item:<ID>` | `item` |
  | Data-spec row / display-data row | `data:<ID>` / `display:<ID>` | `data` / `display` |
  | `**BR-n.**` / `**UI-n.**` list item with its sub-lines | `BR-n` / `UI-n` | `rule` |
  | Message table row | `msg:<first cell>` (`msg:<row number>` when empty or repeated) | `msg` |
  | State-check table row | `state:<row number>` | `state` |
  | AC row | `AC-n` | `ac` |
  | QA row: problem, source, asked-by, options columns | `Qn` | `question` |
  | QA row: priority, answer, status columns | `Qn#state` | `question-state` |
  | H2 classified related / history / source cross-check | `related` / `history` / `crosscheck` | same |
  | Any other H2 | `section:<slug>` | `section` |
  | `_common/<f>.md`, `docs/<f>.md`: frontmatter, top, each H2 block, each `BR-n` item | `<sharedKey>#meta`, `<sharedKey>#top`, `<sharedKey>#<slug>`, `<sharedKey>#BR-n` | `shared` |

  `<sharedKey>` is 1a's `sharedKey()` (`_common/loan-rules`, `docs/glossary`). Slug: NFC, lowercase, leading number (`4.`, `4)`) removed, every run of characters that are not `\p{L}`/`\p{N}` replaced by `-`, trimmed of `-`; a repeated slug in one file gets `-2`, `-3` in document order. Table-row piece text is one line per column, `<header>: <cell>` (cell Markdown kept); other pieces are the raw lines.
- Element → pieces (what each bundle element names in `pieces`): item `B4` → `item:B4` + `data:B4` + `display:B4` (those that exist); rule `BR-3`/`UI-6` → itself; `MESSAGES` → every `msg:*`; `STATES` → every `state:*`; AC `AC-6` → `AC-6`; question `<screenId>/Q13` → `Q13` + `Q13#state`; section `A` → `area:A`; screen fields → `meta` + every `intro:*`; shared spec `<sharedKey>` → every `<sharedKey>#*`; overview → every `docs/project-overview#*`; actor → the `docs/project-overview#<slug>` piece holding the roles table. `docs/screen-flow#*` pieces belong to no element.
- Link modes: `verbatim`, `rewritten`, `dropped`, `added` (the last two are only stored by part 2; this part reads them).
- Bundle `formatVersion: 2`. The server refuses version 1 with: `This bundle comes from an older canonspec CLI. Update it and import again.`
- `--force` keeps one job: send a screen whose counts disagree. It no longer touches edited rows (there are no conflicts any more).
- Part 1 limit (agreed deviation from design §5.3, finished in part 2): when only some pieces of a composite element are covered by other elements' rewritten links, the verbatim element stays whole; it is deleted only when all its pieces are covered.
- Web tests: `pnpm --filter web test:unit` and `pnpm --filter web test:mcp` never run at the same time. Prisma CLI against any database other than the developer's own always with an explicit `DATABASE_URL=…`. Judge web unit runs as "no new failures" (known pre-existing failures exist).
- Each task ends with a commit on `phucrr/spec-rewrite`, message ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A re-run of the same sync (same commit, nothing edited) → no new piece revisions, no row written, no stale, links unchanged (Task 6, `idempotent re-import`).
2. A piece whose only change is trailing spaces or CRLF → `unchanged`, linked rows stay current (Task 5, `whitespace-only change keeps the hash`).
3. Importing one `_SPEC.md` after a folder import → shared pieces of files not sent are not marked removed (Task 8, `partial project bundle removes nothing outside its files`).
4. A rewritten row whose piece is removed and later comes back with the old text → current again, not "source removed" (Task 6, `removed then restored piece`).
5. A remote with an ssh host alias (`git@github.com-work:org/repo.git`) → GitHub web URL `https://github.com/org/repo` (Task 4, `ssh alias remote`).

---

### Task 1: Schema — syncs, pieces, revisions, links

**Files:**
- Modify: `apps/web/prisma/schema.prisma`
- Create: `apps/web/prisma/migrations/20261222100000_source_layer/migration.sql`
- Test: `apps/web/tests/unit/source/schema.test.ts`

**Interfaces:**
- Produces (Prisma models):
  - `SourceSync { id, projectId (FK Project cascade), runId String, ref String?, commit String?, dirty Boolean @default(false), repoUrl String?, folderPath String?, createdAt, finishedAt DateTime?, report Json? ; @@unique([projectId, runId]) }`
  - `SourcePiece { id, projectId (FK cascade), scope String, screenDbId String? (FK Screen cascade), key String, kind String, path String, lineStart Int, lineEnd Int, text String, hash String, firstSyncId String, lastChangedSyncId String, removedInSyncId String? ; @@unique([projectId, scope, key]) ; @@index([screenDbId]) }` (sync ids as FKs to SourceSync with `onDelete: NoAction`, so a project delete, which cascades to both tables in one statement, still works)
  - `SourcePieceRevision { id, pieceId (FK cascade), syncId (FK SourceSync), text String?, hash String?, lineStart Int?, lineEnd Int?, removed Boolean @default(false), createdAt ; @@index([pieceId, hash]) }`
  - `SourceLink { id, projectId (FK cascade), pieceId String? (FK SourcePiece cascade), mode String, hashAtWrite String?, syncId String? (FK SourceSync SetNull), note String?, nodeId?, acId?, questionId?, sectionId?, screenDbId?, sharedSpecId?, overviewId?, actorId? (each FK to its table, onDelete Cascade), createdAt, updatedAt }`, with `@@unique([pieceId, nodeId])` and the same for each element column, and `@@index` on each element column.
  - `Section.importHash String?` (sections did not have one in 1a).
- Migration SQL adds a CHECK on `SourceLink`: `num_nonnulls("nodeId","acId","questionId","sectionId","screenDbId","sharedSpecId","overviewId","actorId") = 1 OR ("mode" = 'dropped' AND num_nonnulls(...) = 0)`, and a partial unique index on `("pieceId") WHERE "mode" = 'dropped'`.

- [ ] **Step 1: Write the failing test** `schema.test.ts` with the unit DB helpers already used in `apps/web/tests/unit/spec-import/`: two pieces with the same `(projectId, scope, key)` → P2002; same key in two scopes → ok; a link with no element and mode `verbatim` → check violation; a link with two elements → check violation; a `dropped` link with no element → ok, a second `dropped` link on the same piece → unique violation; deleting a Node deletes its links; deleting a Screen deletes its pieces, their revisions and links; deleting the Project with syncs, pieces and links succeeds.
- [ ] **Step 2: Run** `pnpm --filter web test:unit -- source/schema` → FAIL (unknown model).
- [ ] **Step 3:** Edit the schema; create the migration with `prisma migrate dev --create-only` against a throwaway database (explicit `DATABASE_URL`), then append the CHECK and partial index by hand.
- [ ] **Step 4: Run** the test → PASS; `pnpm --filter web exec tsc --noEmit` → no errors.
- [ ] **Step 5: Commit** `feat(web): source layer tables (syncs, pieces, revisions, links)`.

### Task 2: CLI — piece extractor and the v2 fixture overlay

**Files:**
- Create: `apps/cli/lib/import/pieces.mjs`, `apps/cli/tests/import-pieces.test.mjs`
- Modify: `apps/cli/lib/import/markdown.mjs` (`parseTables` tables gain `rowLines: number[]`, 1-based within the given text), `apps/cli/lib/import/formats/ssot.mjs` (export `classify`, `H2_KINDS`, `sharedKey`; no behaviour change)
- Create: `apps/cli/tests/fixtures/ssot-v2/` (overlay) and `apps/cli/tests/fixture-at.mjs`

**Interfaces:**
- Produces:
  - `pieceSlug(title: string): string`
  - `extractScreenPieces({ specText, specPath, qaText, qaPath, screenId }): { pieces: Piece[], unclaimed: { path: string, lines: [number, number] }[] }`
  - `extractProjectPieces({ files: { path: string, text: string, sharedKey: string }[] }): { pieces: Piece[], unclaimed: … }` — `screen-flow.md` included.
  - `Piece = { key: string, kind: string, path: string, lineStart: number, lineEnd: number, text: string }` (path as given; Task 10 prefixes it)
  - `fixtureAt(version: 1 | 2): string` — copies `fixtures/ssot` to a new temp dir, for 2 overlays `fixtures/ssot-v2/` files and deletes the paths listed in `ssot-v2/DELETED`; returns the dir.
- v2 overlay content (sc0101 unless noted): AC-2's Then reworded; a new row `AC-8` in Khu B; `BR-2` removed (and its references removed from rows that cite it); `Q1` answered (status `Reflected`, answer text); trailing spaces added to a line of `UI-1` (hash must not change); one-letter typo fixed in `B2`'s behaviour cell; `_common/messages.md` deleted; in `docs/screen-flow.md` one edge changed.

- [ ] **Step 1: Write the failing tests** in `import-pieces.test.mjs` on `fixtureAt(1)` / `sc0101`:
  - `extractScreenPieces` keys include `meta`, `intro:top`, `intro:tổng-quan`, `intro:mục-đích`, `intro:role-quyền`, `intro:cách-hoạt-động`, `area:A`, `area:B`, `area:C`, `item:A1`…`item:C2`, `BR-1`…`BR-3`, `UI-1`, `UI-2`, `AC-1`…`AC-7`, `Q1`…`Q5`, `Q1#state`…`Q5#state`, `related`, `crosscheck`, `history`, and every `data:` / `display:` / `msg:` / `state:` row of the file.
  - `item:B1` has `lineStart === lineEnd === 99` and `path === 'specs/sc0101/sc0101_SPEC.md'` (given path); `AC-1` line 128; `Q1` path is the QA file, line 5.
  - `item:B1` text is one `<header>: <cell>` line per column; `Q1` text has no status/answer column lines and `Q1#state` has only those.
  - `BR-1` text starts with the line holding `id="br-1"` and ends before `BR-2`'s line.
  - `unclaimed` is empty for both fixture screens.
  - `pieceSlug('4. Quy tắc nghiệp vụ') === 'quy-tắc-nghiệp-vụ'`, `pieceSlug('Role & quyền') === 'role-quyền'`; two H2 `Ghi chú` in one file give `section:ghi-chú` and `section:ghi-chú-2`.
  - `extractProjectPieces` on `_common/loan-rules.md` gives `_common/loan-rules#meta`, `#top`, `#phạm-vi`, `#BR-n` per rule, `#câu-hỏi-còn-mở`; `docs/screen-flow.md` gives `docs/screen-flow#…` pieces.
  - `fixtureAt(2)` has no `specs/_common/messages.md` and its sc0101 AC table has `AC-8`.
  - `parseTables` on a 3-row table at line 4 gives `rowLines: [6, 7, 8]`.
- [ ] **Step 2: Run** `pnpm --filter canonspec test -- --test-name-pattern pieces` (or `node --test tests/import-pieces.test.mjs` in `apps/cli`) → FAIL.
- [ ] **Step 3:** Implement `pieces.mjs` on `parseFrontmatter` (frontmatter line count gives the offset), `splitHeadings`, `parseTables` and `classify`. Which table is which, inside its classified H2: item rows = tables under an area H3 of the items H2 whose first cell matches `^[A-Z]{1,3}\d+$`; display rows = tables under an H3 matching `/hiển thị|display/i` in the data H2, data rows = the other tables there; state rows = tables under an H3 matching `/trạng thái|state/i` in the AC H2; AC rows = first cell `^AC-\d+$`; message rows = tables in the messages H2. A line is claimed by a piece, a heading line, a table header or separator line, or is blank; anything else goes to `unclaimed`. Write the overlay files and `fixture-at.mjs`.
- [ ] **Step 4: Run** the new tests and the whole CLI suite (`pnpm --filter canonspec test`) → PASS.
- [ ] **Step 5: Commit** `feat(cli): extract source pieces with file lines from ssot spec folders`.

### Task 3: CLI — bundles v2 carry pieces

**Files:**
- Modify: `apps/cli/lib/import/formats/ssot.mjs` (`parseScreen`, `parseProject`), `apps/cli/lib/import/count.mjs`
- Test: `apps/cli/tests/import-ssot.test.mjs`, `apps/cli/tests/import-pieces.test.mjs`

**Interfaces:**
- Consumes: Task 2 extractors.
- Produces:
  - Screen bundle: `formatVersion: 2`, new top-level `pieces: Piece[]`, `screen.pieces: string[]`, and `pieces: string[]` on every section, item, rule, AC and question, per the element → pieces table in Global Constraints. `parseScreen` also returns `unclaimed`.
  - Project bundle: `pieces: Piece[]`, `files: string[]` (paths of every `_common`/`docs` `.md` read, `screen-flow.md` included), `complete: boolean` (set by the caller), `pieces: string[]` on each shared spec, the overview and each actor.
  - `comparePieces(bundle): Mismatch[]` in `count.mjs` — kind `pieces`; lists every element piece key missing from `bundle.pieces`, and every item / rule / AC / question key with no matching piece. Blocking like other mismatches.

- [ ] **Step 1: Write the failing tests:** on fixture v1, sc0101 bundle has `formatVersion === 2`; item `B1`'s `pieces` equals `['item:B1', 'data:B1', 'display:B1']` filtered to those present in `bundle.pieces`; `MESSAGES.pieces` equals all `msg:*` keys; question `sc0101/Q1` has `['Q1', 'Q1#state']`; section `A` has `['area:A']`; `screen.pieces` starts with `meta` and has every `intro:*`; `comparePieces` returns `[]` for both fixture screens; removing one AC piece from a bundle makes `comparePieces` report it. Project bundle: shared spec `_common/loan-rules` names every `_common/loan-rules#*` piece; `files` contains `docs/screen-flow.md`.
- [ ] **Step 2: Run** the CLI tests → FAIL.
- [ ] **Step 3:** Implement; `run.mjs`'s `parseOneScreen` adds `comparePieces` output to `mismatches`.
- [ ] **Step 4: Run** the CLI suite → PASS (existing `import-ssot` expectations updated for version 2 only).
- [ ] **Step 5: Commit** `feat(cli): import bundles name the source pieces of every element`.

### Task 4: CLI — reading a folder at a git ref

**Files:**
- Create: `apps/cli/lib/import/git-source.mjs`, `apps/cli/tests/import-git-source.test.mjs`

**Interfaces:**
- Produces:
  - `resolveSource({ path: string, ref?: string }): Promise<SourceSpec>` where `SourceSpec = { readPath: string, root: string | null, commit: string | null, dirty: boolean, ref: string | null, repoUrl: string | null, prefix: string, cleanup: () => void }`. `readPath` is what discovery reads: the given path, or the same path inside a temp extraction of the commit (`git archive --format=tar <commit> -- <prefix-of-path>` piped into `tar -x -C <tmp>`). `prefix` = `git rev-parse --show-prefix` of the import root (`''` outside git). Without `--ref` in a repo: `commit` = `HEAD`, `dirty` = `git status --porcelain -- <path>` not empty. Outside git: `commit` null; with `--ref` → `CommandError('--ref needs the folder to be inside a git repository')`. Unknown ref → `CommandError('git does not know <ref>; run git fetch first?')`. The CLI never runs `git fetch`.
  - `githubWebUrl(remote: string): string | null` — `https://github.com/<owner>/<repo>` for `https://github.com/o/r(.git)`, `git@github.com:o/r.git`, `ssh://git@github.com/o/r.git` and ssh host aliases whose host starts with `github.com` (`git@github.com-work:o/r.git`); null for anything else.

- [ ] **Step 1: Write the failing tests:** build a temp git repo (`git init`, user config set locally), copy `fixtureAt(1)` into `specs-x/`, commit, copy `fixtureAt(2)` over it, commit. Then: `resolveSource({ path: <repo>/specs-x, ref: 'HEAD~1' })` → `readPath` holds v1 (`specs/_common/messages.md` exists), `commit` equals `git rev-parse HEAD~1`, `prefix === 'specs-x/'`; after `cleanup()` the temp dir is gone. No `ref`, clean tree → `commit` = HEAD, `dirty === false`; after touching a file → `dirty === true`. `ref: 'nope'` → rejects with the message above. A plain temp dir with `ref` → rejects; without `ref` → `commit === null`. `githubWebUrl` cases above, including `git@github.com-work:org/repo.git` → `https://github.com/org/repo` and `git@gitlab.com:o/r.git` → null.
- [ ] **Step 2: Run** `node --test tests/import-git-source.test.mjs` → FAIL.
- [ ] **Step 3:** Implement with `execFile('git', [...], { cwd })`; on Windows `tar` is the system `tar.exe` (Windows 10+).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(cli): read a spec folder at a git ref without checking it out`.

### Task 5: Server — bundle v2, syncs and pieces

**Files:**
- Modify: `apps/web/src/lib/spec-import/bundle-schema.ts`
- Create: `apps/web/src/lib/source/hash.ts`, `apps/web/src/lib/source/pieces.ts`
- Test: `apps/web/tests/unit/source/pieces.test.ts`; update `apps/web/tests/unit/spec-import/helpers.ts` (`makeBundle` builds version 2 with pieces matching its elements)

**Interfaces:**
- Produces:
  - Schema: `piece = { key, kind, path, lineStart, lineEnd, text (≤ 200 000) }`; `sync = { runId: uuid, ref?, commit? (hex 7–64), dirty: boolean, repoUrl?, folderPath? }`; screen bundle `formatVersion: z.literal(2)`, `sync`, `pieces` (≤ 20 000, unique keys), `pieces: string[]` on screen/sections/items/rules/acs/questions; project bundle adds `sync`, `pieces`, `files: string[]`, `complete: boolean`, `pieces` on shared specs, overview, actors. A refinement rejects an element piece key not in `pieces`. A version-1 bundle → the refusal message of Global Constraints.
  - `sourcePieceHash(text: string): string` (normalisation of Global Constraints).
  - `upsertSync(tx, projectId: string, sync: SyncInput): Promise<{ id: string; previousCommit: string | null }>` — `previousCommit` = commit of the newest other sync of the project with `finishedAt` set and a commit.
  - `applyPieces(tx, args: { projectId: string; scope: string; screenDbId: string | null; syncId: string; pieces: PieceInput[]; remove: { kind: 'scope' } | { kind: 'files'; files: string[] } }): Promise<AppliedPieces>` with `AppliedPieces = { byKey: Map<string, { id: string; hash: string }>; added: string[]; changed: string[]; removed: string[]; restored: string[]; unchanged: number }`. Rules: new key → piece + revision (`added`); hash differs → update text/hash/lines/`lastChangedSyncId` + revision (`changed`); same hash, different lines → update lines only (no revision); key previously removed → clear `removedInSyncId` + revision (`restored`); `remove.kind === 'scope'`: pieces of the scope not sent → `removedInSyncId` + a `removed` revision; `'files'`: only those whose `path` is in `files`.

- [ ] **Step 1: Write the failing tests** (`pieces.test.ts`): first apply → all `added`, one revision each; same pieces again → `unchanged` = n, no new revision; a text change → `changed`, revision count 2; `whitespace-only change keeps the hash` (trailing spaces + CRLF) → unchanged; a line shift only → lines updated, no revision; a piece left out with `scope` → `removed`; sent again → `restored`; `files` mode removes only within listed files; `upsertSync` twice with one `runId` → one row; `previousCommit` ignores unfinished syncs; schema refuses `formatVersion: 1` with the exact message and an item naming an unknown piece key.
- [ ] **Step 2: Run** `pnpm --filter web test:unit -- source/pieces` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4: Run** → PASS; the existing `spec-import` unit tests still compile against the updated `makeBundle`.
- [ ] **Step 5: Commit** `feat(web): store source pieces and their revisions per sync`.

### Task 6: Server — links and the sync rule for screens, sections and items

**Files:**
- Create: `apps/web/src/lib/source/links.ts`, `apps/web/src/lib/spec-import/decide.ts`
- Modify: `apps/web/src/lib/spec-import/apply-screen.ts`, `apps/web/src/lib/spec-import/hash.ts` (keep `importRowHash`; remove `importVerdict` and `listKept` once Tasks 7–8 no longer use them)
- Test: `apps/web/tests/unit/source/links.test.ts`, `apps/web/tests/unit/spec-import/apply-screen.test.ts` (rewrite the kept-edit / conflict cases)

**Interfaces:**
- Consumes: Task 5 (`upsertSync`, `applyPieces`).
- Produces:
  - `ElementRef = { kind: 'node' | 'ac' | 'question' | 'section' | 'screen' | 'shared' | 'overview' | 'actor'; id: string }`; `LinkMode = 'verbatim' | 'rewritten' | 'dropped' | 'added'`.
  - `linksOf(tx, el: ElementRef): Promise<{ id: string; pieceId: string | null; mode: LinkMode; hashAtWrite: string | null }[]>`
  - `setLinks(tx, projectId: string, el: ElementRef, links: { pieceId: string; mode: 'verbatim' | 'rewritten'; hashAtWrite: string | null }[], syncId: string): Promise<void>` — the element ends with exactly these piece links (others deleted; an unchanged link keeps its row).
  - `coveredByOthers(tx, projectId: string, pieceIds: string[], self: ElementRef | null): Promise<Set<string>>` — pieces with a `rewritten` or `dropped` link from an element other than `self`.
  - `sourceStatus(tx, args: { projectId: string; scope: string }): Promise<{ stale: StaleRef[]; uncovered: string[] }>` with `StaleRef = { kind: string; key: string; pieces: { key: string; removed: boolean }[] }` — stale = rewritten links whose `hashAtWrite` differs from the piece hash or whose piece is removed (`hashAtWrite` null counts as stale); uncovered = pieces of the scope, not removed, with no link. `kind`/`key` as in 1a reports (`item`/`B4`, `rule`/`BR-3`, `ac`/`AC-6`, `question`/`sc0101/Q13`, `section`/`A`, `screen`/`sc0101`).
  - `decideRow(input: { exists: boolean; rowHash: string | null; wantHash: string; importHash: string | null; hasRewrittenLinks: boolean; allPiecesCoveredByOthers: boolean }): 'write' | 'unchanged' | 'edited' | 'rewritten' | 'covered'`, in this order: not exists → `covered` if all covered else `write`; `hasRewrittenLinks` → `rewritten`; `rowHash !== wantHash && rowHash !== importHash` → `edited`; all covered → `covered`; `rowHash === wantHash` → `unchanged`; else `write`.
  - `ScreenImportResult` loses `keptEdits`, `conflicts`, `keptNotInFile` (designs not in the file move to `designsNotInFile: string[]`) and gains `source: { added: string[]; changed: string[]; removed: string[]; restored: string[]; unchanged: number }`, `newlyRewritten: ImportRowRef[]`, `stale: StaleRef[]`, `uncovered: string[]`, `previousCommit: string | null`, `commit: string | null`.
- Behaviour in `applyScreenBundle` (screen fields, sections, items, rules; ACs and questions in Task 7):
  - Pieces are applied first (`remove: { kind: 'scope' }`, scope = `screenId`).
  - `write` → as 1a, then `setLinks` verbatim at the current piece hashes; `unchanged` → refresh `importHash` and verbatim links to current hashes; `edited` → content untouched, `setLinks` rewritten with `hashAtWrite` = the previous verbatim link's hash, or for a row with no links (1a data) = current hash when `importHash === wantHash`, else null; listed in `newlyRewritten`; `rewritten` → content untouched; `covered` → delete the row (or do not create it), counted in `deleted`.
  - Rows the file no longer has: verbatim → deleted (1a); rewritten → kept (they show as stale, source removed).
  - Geometry always follows the file: for an item in `edited` or `rewritten`, update `designId` / `bbox` / `anchorStatus` from the bundle when they differ, without touching other fields.
  - Node edit hash: from this part on `importHash` stores the node content **without** `design` and `bbox`. A node with no links is 1a data: its edit test uses the 1a hash (with geometry); after its first v2 import it always has links.
  - Sections: edit-detected like rows, by `Section.importHash` (hash of the name); a section with neither `importHash` nor links follows the file (1a), then gets both.
  - After writing: `sourceStatus` for the scope fills `stale` and `uncovered`.

- [ ] **Step 1: Write the failing tests:**
  - `links.test.ts`: `setLinks` replaces links; `coveredByOthers` ignores `self` and verbatim links; `sourceStatus` lists a rewritten link at an old hash as stale, a removed piece as `removed: true`, an unlinked piece as uncovered; `decideRow` table test of every branch.
  - `apply-screen.test.ts`: first import → every item, rule, section and the screen have verbatim links to exactly their named pieces; `idempotent re-import` → no write, no new revision, empty `stale`, `newlyRewritten` empty; edit `B1`'s name in Canonspec, re-import same bundle → `B1` unchanged, `newlyRewritten` = `[{kind:'item',key:'B1'}]`, its links `rewritten`, not stale; re-import with `item:B1` text changed → `B1` untouched, `stale` contains `B1` with piece `item:B1`; `B1`'s piece removed → `B1` kept, stale with `removed: true`; `removed then restored piece` (old text back) → not stale; a verbatim item whose piece is removed → deleted; geometry change in the file reaches a rewritten item's bbox; a 1a row (no links, `importHash` from the 1a hash) edited → `rewritten` with null `hashAtWrite` when the file also changed, current hash when not; an item all of whose pieces carry another element's `rewritten` link (inserted directly) → deleted as `covered`; an unclassified piece with no element (`related`) → in `uncovered`.
- [ ] **Step 2: Run** `pnpm --filter web test:unit -- source/links spec-import/apply-screen` → FAIL.
- [ ] **Step 3:** Implement `links.ts`, `decide.ts`, and rework the screen / section / item part of `applyScreenBundle` around `decideRow`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(web): imported rows link to their source pieces; edited rows become rewritten and go stale instead of conflicting`.

### Task 7: Server — ACs and questions under the sync rule

**Files:**
- Modify: `apps/web/src/lib/spec-import/apply-ac-questions.ts`
- Test: `apps/web/tests/unit/spec-import/apply-screen-ac-questions.test.ts`

**Interfaces:**
- Consumes: Task 6 (`decideRow`, `setLinks`, `coveredByOthers`).
- Behaviour:
  - ACs: same as items (no geometry). Vanished verbatim AC → deleted; vanished rewritten AC → kept.
  - Questions are split by field: the edit hash covers `{ body, node }` only; `status`, `answer`, `answeredBy`, `priority` are written from the file on every import, rewritten or not. An edited question gets a `rewritten` link to `Qn` and keeps a `verbatim` link to `Qn#state` (refreshed every import). A 1a question row (no links) uses the 1a question hash for its edit test.
  - Vanished questions are closed as in 1a (never deleted), whatever their links.

- [ ] **Step 1: Write the failing tests:** AC edited in Canonspec then its row changes in the file → AC untouched and stale; question body edited in Canonspec, then the file answers it (`Q1#state` changes, `Q1` unchanged) → body kept, `status` and `answer` taken from the file, question not stale, links `Q1` rewritten + `Q1#state` verbatim; then the file rewords `Q1` → stale; vanished rewritten question → closed and stale with `removed: true`; idempotent re-import writes nothing.
- [ ] **Step 2: Run** `pnpm --filter web test:unit -- spec-import/apply-screen-ac-questions` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4: Run** the whole `spec-import` and `source` unit folders → PASS.
- [ ] **Step 5: Commit** `feat(web): ACs and questions follow the source-link rule; question status and answer always follow the file`.

### Task 8: Server — project bundle (shared specs, overview, actors)

**Files:**
- Modify: `apps/web/src/lib/spec-import/apply-project.ts`, `apps/web/src/lib/spec-import/hash.ts` (drop `importVerdict`, `listKept`)
- Test: `apps/web/tests/unit/spec-import/apply-project.test.ts`

**Interfaces:**
- Consumes: Tasks 5–6.
- Produces: `ProjectImportResult` loses `keptEdits` / `conflicts` and gains `source`, `newlyRewritten`, `stale`, `uncovered` (shapes as Task 6); `uncovered` includes the `docs/screen-flow#*` pieces.
- Behaviour: pieces applied with scope `''`, `remove: complete ? { kind: 'scope' } : { kind: 'files', files }`. Shared specs, overview and actors decided with `decideRow` and linked as in Task 6. A shared spec whose file disappeared stays (1a) and, if verbatim, keeps its now-removed links (listed as stale only when rewritten).

- [ ] **Step 1: Write the failing tests:** first import links each shared spec to its file's pieces and the overview to `docs/project-overview#*`; `partial project bundle removes nothing outside its files` (`complete: false`, one file) → other files' pieces not removed; complete bundle without `_common/messages.md` → its pieces removed; overview edited in Canonspec then the file changes → overview untouched, stale; flow pieces listed in `uncovered`.
- [ ] **Step 2: Run** `pnpm --filter web test:unit -- spec-import/apply-project` → FAIL.
- [ ] **Step 3:** Implement; remove the last uses of `importVerdict` / `listKept`.
- [ ] **Step 4: Run** `spec-import` + `source` unit folders and `pnpm --filter web exec tsc --noEmit` → PASS.
- [ ] **Step 5: Commit** `feat(web): shared specs, overview and actors follow the source-link rule`.

### Task 9: MCP — import tools v2 and `finish_source_sync`

**Files:**
- Modify: `apps/web/src/lib/mcp/import-tools.ts`, `apps/web/src/lib/usage/registry.ts` (register the new tool like the import tools)
- Create: `apps/web/src/lib/source/finish-sync.ts`
- Test: `apps/web/tests/mcp/import-tools.test.ts`

**Interfaces:**
- Consumes: Tasks 5–8.
- Produces:
  - `import_screen_bundle` / `import_project_bundle`: input loses `force`; output schemas follow the new result shapes; descriptions rewritten (rows edited in Canonspec are never overwritten; they show as stale when the file changes them).
  - `finish_source_sync({ projectId, runId, complete: boolean, screenIds: string[], report: unknown })` → `{ syncId, commit, previousCommit, removedScreens: string[] }`, editor role. Sets `finishedAt` and `report`. When `complete`: pieces of every screen scope not in `screenIds` get removed (with revisions); `removedScreens` names those scopes that had live pieces. Dry runs never call it.
  - `finishSourceSync(tx, actor, input): Promise<…>` in `finish-sync.ts` holds the logic.

- [ ] **Step 1: Write the failing MCP tests:** a v1 bundle is refused with the Global Constraints message; a v2 screen import returns `source.added` with every piece key and empty `stale`; `force` is rejected as an unknown key; `finish_source_sync` after importing two screens with `complete: true, screenIds: ['sc1']` → `removedScreens: ['sc2']` and sc2's pieces removed; a viewer-role token is refused.
- [ ] **Step 2: Run** `pnpm --filter web test:mcp -- import-tools` (unit tests not running) → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(web): import tools speak bundle v2; finish_source_sync closes a sync`.

### Task 10: CLI — `--ref`, the sync run and the report

**Files:**
- Modify: `apps/cli/lib/import/run.mjs`, `apps/cli/lib/import/report.mjs`, `apps/cli/lib/import/discover.mjs` (accept the read path from `resolveSource`), `apps/cli/README.md` (import section)
- Test: `apps/cli/tests/import-command.test.mjs`, `apps/cli/tests/import-report.test.mjs`

**Interfaces:**
- Consumes: Tasks 2–4 (CLI), Task 9 (tool shapes).
- Produces:
  - `IMPORT_USAGE = 'Usage: canonspec import <folder|file> [--ref <git-ref>] [--project <id>] [--dry-run] [--json] [--force] [--yes]'`; `IMPORT_FLAGS` adds `ref`.
  - Run order: `resolveSource` → discover on `readPath` → one `runId` (`crypto.randomUUID()`) → project bundle (`complete` = folder import) → screens → unless dry run, `finish_source_sync({ complete, screenIds, report })` → `cleanup()` in a `finally`. Piece paths get `prefix` prepended. `sync` = `{ runId, ref, commit, dirty, repoUrl, folderPath: prefix }`.
  - `--force` only sends screens with count mismatches; its help text says so.
  - Exit codes: 0 written (stale rows, uncovered pieces and unclaimed text are information); 1 usage; 2 a failed or blocked screen or a failed project bundle. Unclaimed text is printed in yellow so the person sees content no piece holds (design §5.2 asks only that it be reported).
  - Report, per screen, replacing the kept-edit / conflict lines (`formatScreenReport`):
    ```
    sc0101  v0.6.0  (specs/sc0101/sc0101_SPEC.md)  abc1234..def5678
      …1a count lines…
      source     pieces 96   added 1 (AC-8)   changed 2 (AC-2, item:B2)   removed 1 (BR-2)
      edited in Canonspec since the last import, now kept as rewritten: B1
      stale (source changed): B1 ← item:B1;  AC-2 ← AC-2
      stale (source removed): BR-2
      not shown anywhere: related, crosscheck, history
      unclaimed text: specs/sc0101/sc0101_SPEC.md lines 57–57
    ```
    The range shows `<previousCommit short>..<commit short>`, or `at <commit short>` on a first sync, `(dirty)` after it when the tree was dirty, nothing outside git. Lists longer than 10 keys print the first 10 and `… and n more`. Header line of the run: `Source: <ref> @ <commit short> (<repoUrl>)`. A `removedScreens` answer prints `screens no longer in the folder: …`.

- [ ] **Step 1: Write the failing tests** (fake `connect` / `call` as the existing tests do): `--ref HEAD~1` on the Task 4 temp repo sends v1 content with `sync.commit` = that commit and piece paths prefixed `specs-x/`; `finish_source_sync` is called once, after the screens, with `complete: true` and both screen ids; a dry run never calls it and leaves no temp dir; a one-file import sends `complete: false`; the former I7 test becomes: server answers `newlyRewritten` and `stale` → printed, exit 0; `--force` still sends a mismatched screen; `formatScreenReport` prints exactly the block above for a fixed result object; `--json` output contains `source`, `stale`, `uncovered` per screen.
- [ ] **Step 2: Run** the CLI suite → FAIL.
- [ ] **Step 3:** Implement; update `apps/cli/README.md` (the `--ref` flag, what stale / uncovered mean, `--force` scope).
- [ ] **Step 4: Run** the CLI suite → PASS.
- [ ] **Step 5: Commit** `feat(cli): canonspec import --ref, source sync report with stale and uncovered parts`.

### Task 11: End-to-end and the real folder (dry run)

**Files:**
- Modify: `docs/design/2026-12-22-spec-rewrite-design.md` (append "Part 1 results" under §7)

- [ ] **Step 1:** Throwaway local install as in 1a §9 (temp `CANONSPEC_HOME`, `pnpm --filter canonspec build`, `canonspec init`, browser download skipped). Temp git repo with fixture v1 committed then v2 committed (Task 4 recipe).
- [ ] **Step 2:** `canonspec import <repo>/specs-x --ref HEAD~1 --yes` → exit 0, `at <sha>`, every screen `source … added n`, no stale, `not shown anywhere: related, crosscheck, history` and the flow pieces.
- [ ] **Step 3:** Same command again → everything unchanged, no new screen version (check `list_screen_versions` / board history).
- [ ] **Step 4:** Edit item `B2` with `canonspec call update_spec_item …`, then `canonspec import <repo>/specs-x --ref HEAD` → exit 0, range `<v1>..<v2>`, `edited … now kept as rewritten: B2`, `stale (source changed): B2 ← item:B2`, `AC-2` updated in place (verbatim), `AC-8` created, `BR-2` deleted (verbatim), `Q1` closed status from the file, `UI-1` unchanged (trailing spaces only), `_common/messages` pieces removed.
- [ ] **Step 5:** On the developer machine only, nothing copied: `canonspec import <the client's spec folder> --ref <the release branch> --project <throwaway project> --dry-run` → no mismatch; every unclaimed range looked at: a structure the extractor should have recognised is fixed in `pieces.mjs` with a synthetic fixture case (never real text), real stray text is left and listed in the results; timing noted.
- [ ] **Step 6:** Delete the throwaway install and temp repo. Append the results table to the design doc (§7 "Part 1 results"). Commit `docs: spec rewrite part 1 end-to-end results`.
