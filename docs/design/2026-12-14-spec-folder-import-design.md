# Spec folder import (part 1a)

Date: 2026-12-14 · Branch: `phucrr/spec-folder-import` (from master `52380e9c`)

## 1. Intent

A BrSE team writes screen specs with an LLM as Markdown files in a folder (one `<screen>_SPEC.md`
per screen, a `<screen>_QA.md`, a screenshot PNG with item boxes, shared `_common/*.md` files and
project `docs/*.md`), plus an HTML rendering of each file for reading. The Markdown is the source of
truth. It is precise but hard for a person to read: items are named by code and Japanese label,
acceptance criteria are far from the items they test, and the HTML is a long page.

The person who reviews these specs cannot change how the BrSE team writes them and does not want
to. They want to load a folder into their own local Canonspec and read it there: the design on one
side with items pinned, each item's behaviour, rules and acceptance criteria together, Japanese and
Vietnamese names switchable, history between versions of the file.

Part 1a (this document) is the import: correct, checkable data in Canonspec. Part 1b is a reading
view (the viewer and its HTML export show each item with its acceptance criteria and questions,
list items without a box, switch Japanese labels); today the viewer shows neither ACs nor questions
and hides unanchored items, and the editing board shows ACs only inside the edit form (user decision
2026-12-14: split 1a / 1b). Part 2 is a skill that reviews an imported screen with an LLM and writes
comments only. Part 3 is sharing with the team (the HTML export, a team server later). 1b, 2 and 3
get their own documents after 1a lands.

## 2. Goals, non-goals, anti-goals

Goals
- `canonspec import <folder | file>` loads every screen spec of a folder (or one `_SPEC.md`) into a
  Canonspec project, deterministically: the same files always give the same content.
- Each import reports, per kind, how many things the files contain and how many were written, so the
  person can trust it without reading everything.
- Re-importing after the BrSE team edits the files updates the screens in place, keeps item identity
  (comments, history) and records a new screen version, so the history page shows what changed.
- Original IDs (`B6`, `BR-3`, `UI-6`, `AC-31`, `Q13`) stay visible in Canonspec.

Non-goals
- No LLM in the import. No rewriting, splitting or fixing of content (that is part 2, as comments).
- No writing back to the files. No two-way sync.
- No screen-flow import (the flows are Mermaid graphs; Canonspec flows are linear and cannot render
  Mermaid). `docs/screen-flow.md` is skipped and reported.
- No glossary tooltips inside sentences (Canonspec has no glossary feature); the glossary files
  become readable shared specs.
- No support for other spec formats yet; the parser is per format and other formats come later.

Anti-goals (a failure even if it "works")
- An import that writes part of a screen and then fails.
- Content in Canonspec that differs from the file without the report saying so (a dropped AC, a
  table read into the wrong fields).
- A re-import that deletes and recreates items, losing comments and history on them.
- An import that silently overwrites edits made in Canonspec.

## 3. Constraints

- The input format is fixed by another team and may drift. The parser must key on stable markers,
  not on exact heading text or column order, and must fail loudly when it cannot read a part.
- The source files are client material: tests use a synthetic folder written for the tests, never a
  copy of a real project's files.
- Runs against the local server (`canonspec` CLI, local mode). The same command works against a team
  server later (it goes through the server API like `canonspec call`), but local is the target.
- Server limits that apply: design image ≤ 10 MiB and ≤ 16384 px per edge
  (`apps/web/src/lib/design-ingest/html/limits.ts`); a screen write runs in one transaction.
- Approved screens are not writable (`assertScreenEditable`). Imported screens stay `draft`.

## 4. The input format (`spec_format: ssot`)

What the parser relies on, from the files a BrSE folder holds:

| File | Stable markers |
|---|---|
| `<screen>_SPEC.md` | YAML frontmatter with `screen_id`, `title`, `version`, `figma`, `spec_format: ssot`, `depends_on`. Business rules as list items `**BR-n. Name.**` with `<a id="br-n">`. Screen behaviours as `**UI-n. Name.**` with `<a id="ui-n">`. An item table per screen area (`### A. …`) with columns ID / Label (Japanese) / Vietnamese / Type / Behaviour, the behaviour cell linking `#ui-n` / `#br-n`. A data-spec table (field / required / default · placeholder / limits / trim / allowed values / error message / edit mode / source) and a display-data table, rows keyed by item ID. A message table. An AC table per area (`#### Khu X`) with columns AC / rule (BR-n, UI-n, item IDs) / Given / When / Then. A state-check table. Inline references `[Name · BR-n](#br-n)`, `*(Qn)*`, `*(_common/<file>.md BR-n)*`. |
| `<screen>_QA.md` | One table: # (`Qn`) / priority (high, medium, low in Vietnamese) / problem / source (item IDs) / asked by / options / answer / status. |
| `assets/<screen>_annotation-boxes.json` | `{ <designKey>: { image, boxes: { <itemId>: [x, y, w, h] } } }`, fractions of the image. |
| `assets/<screen>_screen.png` (path from the JSON `image`) | The design screenshot. |
| `_common/<name>.md` | Shared rules: scope, `BR-n` rules, value lists, messages, sources, open questions. |
| `docs/project-overview.md` | Project overview, with a section on users and roles. |
| `docs/*.md` (others) | Reference documents (glossary, status and role matrix, master data). |

Ignored and reported: `*.html` (renderings), `assets/*_source-docs.*`, `*.csv`, `*.txt`,
`annotated-*.png`, `annotation-map.json`, `docs/screen-flow.md`.

Headings are matched by their ID patterns and keywords, never by number ("## 4.") or exact text.
Table columns are matched by header keywords (e.g. a column whose header contains `Given`), not by
position.

## 5. Mapping into Canonspec

| Source | Canonspec |
|---|---|
| Folder | One project, chosen with `--project <id>` or created on the first import (name from the folder, languages `vi` primary + `ja`). |
| `screen_id`, `title`, `version`, `figma` | Screen: `screenId` = `screen_id`, `name` = title, `version`, `designUrl` = figma. Status stays `draft`. |
| Overview, purpose, out-of-scope, roles, how it works (the sections before the rules) | Screen `description` (Markdown). |
| Screenshot + boxes | One image design per `<designKey>`, label = the key. Each item with a box gets that `bbox` on that design, anchor confirmed. |
| Screen area `### A. Title` | Section, `code` = `A`, name = title. |
| Item table row | Item node: `itemName` = `{ vi: <Vietnamese>, ja: <Japanese label> }`, `itemType` mapped from the Type column (unknown → `Text`, listed in the report), external key = the ID (`B6`). Logic = the behaviour cell with links turned into Canonspec references, plus that item's data-spec row and display-data row (columns that have no `Spec` field go into the logic as a short list). `required`, `default`, `formatPlaceholder`, `max` come from the data-spec row when present. |
| `BR-n`, `UI-n` | Screen-scope rule nodes (`specScope: 'screen'`), external key `BR-n` / `UI-n`, name from the bold title, logic = the rule text (sub-bullets kept), references turned into links. |
| Message table, state-check table | One screen-scope rule node each, external keys `MESSAGES` and `STATES`, logic = the table as Markdown. |
| AC row | Acceptance criterion: `given`/`when`/`then` as written, section = the area code of its `Khu X` heading, targets = the item IDs found in the rule column, external key `AC-n`. Rule references in that column are kept as links at the start of `given`. Status `confirmed`, verify `manual`. |
| QA row | Question on the screen: body = problem + options, answer, priority (high/medium/low → `high`/`normal`/`low`), status mapped from the status text (unknown → `open`, listed), node = the first item ID in the source column, external key `<screen>/Qn`. |
| `_common/<name>.md` | Shared spec, name = its H1, logic = the file body (Markdown), external key `_common/<name>`. Screen references `*(_common/<name>.md BR-n)*` become a link to that shared spec, keeping `BR-n` in the label. Items are not linked to shared specs (linking copies the shared text over the item's logic). |
| `docs/project-overview.md` | Project overview body. Rows of its users-and-roles table become actors. |
| Other `docs/*.md` (except `screen-flow.md`) | Shared specs, external key `docs/<name>`. |
| Related screens, source cross-check, change history sections | Skipped, listed in the report (Canonspec keeps its own history). |

References: `[Name · UI-6](#ui-6)` becomes `[@UI-6 Name](spec:node/<id>)`; an item ID mentioned
in the item table's behaviour cell links to that item. In the bundle (§6) references carry external
keys; the server resolves them to ids inside the transaction. A key that resolves to nothing stays
plain text and is listed in the report.

## 6. Approaches considered

1. **CLI parses, then calls existing MCP tools one by one.** No server change, but a screen takes
   dozens of calls, a failure leaves a half-written screen, re-import must delete and recreate by
   hand, and no tool accepts an image.
2. **CLI parses into a bundle; one new server operation applies a screen's bundle in one
   transaction** — chosen (user, 2026-12-14). Atomic per screen, re-import is an upsert by external
   key, the format-specific parser stays in the CLI and the server only knows a generic bundle, so
   another format later is just another parser.
3. **An agent reads the folder and writes through the spec skill.** Works for any structure but is
   not deterministic and costs tokens, which brings back "who checks the import". Rejected.

## 7. Design

### 7.1 External keys (schema)

New nullable `externalKey String?` and `importHash String?` on `Node`, `AcceptanceCriterion`, `Question`, `SharedSpec`, `Actor`,
`Design` (`importHash` also on `ProjectOverview`), external keys unique per scope when set: `(screenId, externalKey)` for nodes, ACs and designs;
`(projectId, externalKey)` for questions and shared specs. One migration; `Screen.importHash` (the
screen's own fields, §7.6) came later in a second one. Nodes, ACs and questions
created any other way leave it null and behave as today.

Display: where Canonspec shows an item's code (`itemCodeLabel` in `packages/shared/item-code.ts`,
used by the viewer, the web board and exports), a node with an external key shows that key (`B6`,
`BR-3`, `UI-6`) instead of `#<badge>` / `BR-<ruleNumber>`. ACs with a key show it (`AC-31`)
where their code is shown. A question with a key shows the whole key (`sc0101/Q13`): the file's `Q13`
is numbered per screen, so the bare form repeats across screens of one project and would not name
one question. The question tools take that code back (and a bare `Q13` when only one screen has it);
`Q-n` resolves only among questions made in Canonspec, so it never reaches an imported question by
its hidden number (final review I3). Badge numbers and rule numbers are still assigned as
today (other code relies on them).

### 7.2 The bundle (one per screen)

```
{
  format: "ssot", formatVersion: 1, source: { path, sha256 }, // the _SPEC.md
  screen: { screenId, name, version?, designUrl?, description },
  designs: [ { key, label, imageBase64, sha256 } ],
  sections: [ { code, name } ],
  items: [ { key, section, name: {vi, ja?}, type, designKey?, bbox?, spec: { required?, default?, formatPlaceholder?, max?, logic } } ],
  rules: [ { key, name, logic } ],
  acs: [ { key, section?, given, when, then, targets: [itemKey] } ],
  questions: [ { key, body, answer?, priority, status, itemKey? } ]
}
```

Text fields are Markdown in the project's primary language; references inside them use
`[@label](key:<externalKey>)` (or `key:shared/<externalKey>`), resolved by the server.
Project-level parts go in a separate bundle: `{ sharedSpecs: [ { key, name, logic } ], overview?: { body, actors: [ { name, description } ] } }`.

### 7.3 Server operation

A new MCP tool `import_screen_bundle` (and `import_project_bundle` for the project-level parts) on
the existing endpoint, so the CLI reaches it the way it reaches every operation (local and team
mode). Editor role. In one transaction per screen:

1. Find or create the screen by `screenId`. `assertScreenEditable` (approved → refused with a clear
   message: reopen it first). Wrapped in `withScreenVersions` with a new source `'import'` and
   reason `"import <file> <version> (<sha256 short>)"`.
2. Designs by key: create from the image (reuse `createDesignFromImage` internals); if the key exists
   and the hash changed, replace the image (recording a design revision); if unchanged, keep.
3. Sections by code: create missing, rename changed.
4. Items and rules by external key: update in place (name, type, section, bbox, spec), create
   missing (badge / rule numbers as today), and delete nodes whose external key is no longer in the
   bundle. Nodes without an external key (made by hand in Canonspec) are left alone and listed.
5. Resolve `key:` references to `spec:` references now that every node exists.
6. ACs by key: update, create, delete missing keyed ones; targets replaced.
7. Questions by key: update body, answer, priority, status; create missing; keyed ones missing from
   the file are closed (not deleted — answers matter), and listed.
8. Return per-kind counts `{ created, updated, deleted, unchanged }`, the keys deleted, the sections
   renamed, unresolved references, skipped nodes, and the rows edited in Canonspec since the last
   import, split into `keptEdits` and `conflicts` (§7.6).

`dryRun: true` runs the same steps and rolls back, returning the same report.

### 7.6 Edits made in Canonspec, and other rules settled after the builder check

*(Builder calls, made by the designer after the builder check; the person can overrule.)*

- **Edit detection is per row, not per screen version.** Screen versions cover items only (ACs and
  questions are not in the version content, and changing that would be cross-cutting). Every keyed
  row (node, AC, question, shared spec, actor, the overview) also stores `importHash`: the hash of
  the content the last import wrote. The screen's own fields (name, description, version, design
  URL) are one more row, hashed in `Screen.importHash` (final review I5). At the next import, a row
  whose current content hash differs from its `importHash` was edited in Canonspec, and is never
  overwritten silently (final review I7):
  - the file wants what the last import wrote (`importHash` equals the file's hash): the file did
    not change that row, so the edit stays. Listed as `keptEdits`, report line "kept your edits
    (file unchanged): …"; information only, the exit code stays 0.
  - the file changed the row too: listed as `conflicts`, report line "changed in both Canonspec and
    the file: … (kept; use --force to take the file)"; exit 2 unless `--force`.
  A null `importHash` never equals a real hash: a row whose content already equals the file settles
  (gets its hash); any other one is a conflict. `--force` takes the file for conflicts only (and writes
  screens whose counts disagree); a kept edit stays kept even with `--force`, since the file has
  nothing new for that row (ruling after the final review). Section
  names are structure and always follow the file; renamed sections are listed. Keyed items, rules
  and ACs that left the file and were not edited are deleted, and their keys listed. Screen
  versions still record item changes (history); AC changes are already kept by the existing AC
  revisions, and the import writes them like any other edit.
- **Project-level parts** use the same `importHash` rule. `Actor` gets `externalKey` (the actor name
  as written) and `importHash` too; actors are updated in place, never replaced, because flow steps
  point at them. A `_common` / `docs` file that disappeared leaves its shared spec in place, listed
  in the report. A file with no text is skipped the same way (a shared spec needs text): the
  existing shared spec stays, none is created, and the key is listed under `skipped`. The import never links items to shared specs; if a person linked some by hand,
  updating the shared spec copies its text to those items as today, and the report names how many.
- **A screen that exists but was not made by an import** (same `screenId`, no keyed rows) is refused
  with a message; the person imports into another project or deletes the screen. No adoption or
  matching by name.
- **Question status mapping** (the status words the format uses): `Reflected` → `closed` (answered
  and applied to the spec), `Partial` → `answered`, `Waiting` / `Open` → `open`; any other word →
  `open`, listed. The file wins on every import (it is the source); a status changed in Canonspec is
  an edited row (rule above).
- **AC section**: the area all of the AC's target items belong to; if they span areas or there are
  none, the area of its `Khu X` heading. The report counts ACs whose heading area differs from
  their targets' area (in the sample format, many ACs sit under the last area's heading) — useful
  for the person, who reads ACs under the items anyway.
- **Node status**: imported items and rules get the status that makes them visible in the viewer
  and the export (not `draft`, which hides rules there); the screen itself stays `draft`.

The image travels base64 in the tool call (a screenshot is about 1 MB; the 10 MiB limit applies).

### 7.4 CLI

`canonspec import <path> [--project <id>] [--dry-run] [--json] [--force]`

- `<path>`: a folder (every `*_SPEC.md` under it, plus `_common/` and `docs/` found by walking up to
  the folder that holds them) or one `_SPEC.md` (that screen only, plus the shared files it
  `depends_on`).
- Order: project bundle first (shared specs, overview), then each screen; a screen that fails does
  not stop the others; exit code 2 if any failed.
- `--project` missing and `.canonspec.json` has one project → that one; none → creates a project
  named after the folder (asks first unless `--yes`).
- Rows edited in Canonspec since the last import (§7.6) are listed as kept edits (exit 0, never
  overwritten) or conflicts (exit 2, overwritten only with `--force`).
- For one `_SPEC.md`, the project name is the spec folder's (the folder above `specs/`), so a
  one-screen import and a folder import land in the same project.
- Parser modules: `apps/cli/lib/import/` — `discover.mjs` (find files), `formats/ssot.mjs` (Markdown
  → bundle), `markdown.mjs` (frontmatter, headings, tables, inline refs), `report.mjs`. The format is
  picked from `spec_format`; an unknown or missing value refuses the file with a message naming the
  value.
- Also in the `canonspec-sync` package? No: import targets the person's own server; not needed for
  part 1.

### 7.5 The report (the answer to "who checks the import")

Printed after every run (and as JSON with `--json`), per screen:

```
sc0101  v0.6.0  (specs/sc0101/sc0101_SPEC.md)
  items      in file 44   written 44   (created 2, updated 3, unchanged 39)
  anchors    in file 41   written 41
  rules      in file 34   written 34   (BR 13, UI 21)
  AC         in file 85   written 85
  questions  in file 60   written 60
  unresolved references: none
  skipped headings: "9. Related screens", "10. Source cross-check", "11. Change history"
  sections renamed: B "Nhập" → "Nhập liệu"
  deleted (not in the file any more): B9, AC-40 (ac)
  kept your edits (file unchanged): sc0101 (screen), B6
  changed in both Canonspec and the file: AC-12 (ac) (kept; use --force to take the file)
  → open: http://localhost:<port>/…/screens/<id>/curate
```

The link opens the screen board (items on the design, and the screen's version history there);
there is no separate history or compare page. Lines with nothing to say are left out.

"In file" is counted by a second, independent scan of the raw text (ID patterns: table rows starting
with an item ID, `<a id="br-…">`, `<a id="ui-…">`, AC rows, Q rows, box keys), not by the parser. A
mismatch prints a red line naming the kind and the IDs missing on either side, and the screen is not
written (with `--force` it is, and the report keeps the warning). This is what makes the import
checkable: the parser can be wrong, but not silently.

## 8. Practical workflow

One-time setup:
1. `npx canonspec init` — local server and the `canonspec` command (already exists).
2. Optional, for part 2: install the Canonspec skills in the agent (`/plugin install canonspec@canonspec`).

Each time the BrSE team updates the folder:
1. `git pull` in the spec folder (or however the files arrive).
2. `canonspec import <folder> --dry-run` → the report only: what would be created, updated, deleted;
   any count mismatch or unresolved reference shows here.
3. `canonspec import <folder>` → written; each screen prints a `→ open:` link to its board. Exit 2
   means something needs a look: a failed or blocked screen, or a row changed in both Canonspec and
   the file (keep your edit, or re-run with `--force` to take the file).
4. `canonspec ui` → the web app. After 1a: the editing board shows the items pinned on the design
   with their original IDs, behaviour and rules (ACs inside each item's form, questions on the
   project's Q&A page); the board's version history shows the item diff from the previous import. After 1b: the
   viewer shows each item with its behaviour, rules, ACs and open questions in one place.
5. (Part 2) In the agent: "review the spec of sc0101" → the review skill reads the screen with
   `canonspec call get_screen_spec …`, and writes comments labelled as LLM suggestions with
   `canonspec call add_node_comment …` (an AC that tests many things, missing sample data, duplicate
   ACs, gaps). The person reads them on the items, keeps or resolves them, and sends what matters to
   the BrSE team in their own words.
6. (Part 3) For a developer: export the screen as one HTML file from the web app (existing export),
   later a team server if the team wants it.

## 9. Testing

- A synthetic `ssot` folder under `apps/cli/tests/fixtures/ssot/` (two screens, `_common`, `docs`),
  written for the tests, covering every table and reference kind, plus drifted variants (renamed
  headings, reordered columns, an extra column, a missing AC table, an unknown Type).
- CLI unit tests: discovery, frontmatter, each table, reference conversion, the independent count,
  bundle shape, report text.
- Server tests (`apps/web/tests/mcp`): create, re-import unchanged (no new version content),
  re-import changed (in-place update keeps node ids and comments; deleted keys removed; questions
  closed not deleted), approved screen refused, a row edited in Canonspec is kept and listed (per kind), `dryRun` writes nothing,
  image replaced only when the hash changes, unresolved references reported.
- One end-to-end run on the local server with the fixture: import twice, check counts and the
  history diff.
- Display: external keys shown in place of `#badge` in the viewer and the web board.

### End-to-end results (2026-12-14)

Run on a throwaway local install (`CANONSPEC_HOME` in a temp folder, `pnpm --filter canonspec build`,
`canonspec init`, browser download skipped), deleted afterwards.

Fixture (`apps/cli/tests/fixtures/ssot`):

| Step | Result |
|---|---|
| `--yes --dry-run`, no project yet | files only, no mismatch, exit 0 |
| `--yes` | project created; 2 screens written (items 9 + 5, AC 7 + 3, questions 5 + 1), 3 shared specs, 2 actors, overview; exit 0 |
| `--yes` again | everything `unchanged`, no new screen version; exit 0 |
| edit item `B1` of sc0102 (`canonspec call update_spec_item`: name + `min`) and re-import | `edited in Canonspec: B1 (kept; use --force to overwrite)`, items written 4 of 5, exit 2 |
| `--force` | `updated 1, unchanged 4`, exit 0; versions: import, edit, import |
| history | `diff_screen_spec` v3→v4 shows the item's name and `min` going back; the item's revisions (what the board's item history lists) hold the edit and the overwrite; the printed link (the board) answers 200 |

These runs predate the final-review fixes. Today the edit step reports `kept your edits (file
unchanged): B1` and exits 0 (the file did not change B1), and `--force` leaves B1 as edited; exit 2
and `--force` are for rows changed in both places.

Real-sample check (one BrSE folder on the developer machine, dry run only, nothing copied):

- Files: 1 screen; 7 shared specs, 3 actors and the overview from the project bundle.
- Counts, file = read, no mismatch of any kind: items 44, anchors 42, rules 34 (BR 13, UI 21) plus
  the MESSAGES and STATES tables, AC 85, questions 60.
- Notes by kind: `skipped-file` 1 (the screen flow), `skipped-heading` 3 (related screens, source
  cross-check, change history), `item-without-box` 2 (true: the boxes file has 42 keys and lacks
  those two). No unknown type, status, priority or unresolved-ref note.
- Gap found and fixed: on a first dry run the shared specs do not exist yet, so all 29 references
  to them came back as unresolved. A dry run now counts them on a `shared-spec references` line
  instead (a real run of the fixture into an empty project resolves them all). After the fix:
  unresolved references none.
- Timing: the whole dry run (parse, independent count, both server calls with a full transaction
  rolled back, image prepared) takes 0.3–0.4 s wall clock, far below the 20 s transaction timeout.

## 10. Left to the builder

- Exact Markdown parsing approach (a small hand-written parser is enough; no new dependency unless
  it clearly pays).
- The Type → `itemType` mapping table.
- How the description and rule logic Markdown is cleaned (anchor tags removed, `*(Qn)*` kept as
  text).
- Report layout details within §7.5.
