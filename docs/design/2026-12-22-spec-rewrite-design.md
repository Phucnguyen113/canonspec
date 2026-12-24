# Spec rewrite with source tracking (two layers)

Date: 2026-12-22 · Branch: `phucrr/spec-rewrite` (from master `a50f55b3`)
Status: draft for review. Follows `2026-12-14-spec-folder-import-design.md` (part 1a, merged
a01a3b0a) and replaces `2026-12-14-reading-mode-design.md` (part 1b, never built).

## 1. Intent

A BrSE team writes screen specs as Markdown in a git repo (say `specs-x/`, format `ssot`). The
files are the source of truth, but developers and QA find them hard to read: abbreviations,
Japanese without meaning, item codes as names, one AC checking a dozen things, rules far from the
items they apply to. The format cannot be changed.

Today the person fixes this by hand outside Canonspec: for each screen an LLM-assisted rewrite
(a small prototype per screen: a `data.js` file and a page shell, published as claude.ai artifacts), written by six
rules (§5.8). Keeping it current is manual: compare the files with the last synced commit,
find what changed, fix `data.js`, rebuild, republish.

This project moves that work into Canonspec:

- the **source layer**: every piece of the BrSE files, verbatim, with file, lines, commit and a
  content hash, refreshed by each sync;
- the **reading layer**: the readable rewrite, stored as Canonspec's normal content (items, rules,
  ACs, questions, shared specs, overview, flows), so every existing view, export and tool uses it;
- **links** from each reading element to the source pieces it was written from, with the hash at
  the time of writing. A sync then tells exactly which reading elements are out of date and which
  source pieces nothing covers yet.

An LLM agent writes the reading layer through a skill that holds the six rules; deterministic
checks verify what can be verified. The viewer gets a reading mode that shows the reading layer as
cards, with the source one click away.

## 2. Goals, non-goals, anti-goals

Goals
- `canonspec import <folder> --ref <git-ref>` syncs the source layer from a git ref without
  checking it out, records the commit, and reports per screen: source pieces added, changed,
  removed; reading elements now stale; source pieces not covered.
- Changes are detected by content, never by the file's `version` field.
- Every reading element knows its source pieces. The viewer shows them (file, lines, a GitHub link
  pinned to the commit, the verbatim text) and flags a stale element with what changed in its
  source (old text, new text).
- Nothing in the source silently disappears: a source piece no reading element covers is shown
  verbatim, marked "not rewritten yet", until it is rewritten or explicitly dropped.
- The agent can rewrite one screen in one call, and after a sync can rewrite only what is stale or
  uncovered, or confirm that a source change needs no rewrite.
- Deterministic checks after each write: coverage, one AC = one target, Japanese with a meaning,
  quotes in spec issues are verbatim, etc. (§5.7).
- A spec issue (a contradiction or gap found while rewriting) is stored in the five parts the
  person uses (§5.5.4), with the crop of the design drawn from the item's box.
- The eight screens already rewritten by hand move in without being rewritten again (§6, step 0).

Non-goals
- No change to the BrSE files and no writing back to them.
- No rewriting during import: the import stays deterministic. The rewrite runs when the person asks
  the agent.
- No Mermaid rendering: the screen flow becomes Canonspec flows (ordered steps); the original
  graph stays readable as source text.
- The prototype's extra views (by function step, role picker, whole-page reading with a table of
  contents) are not in this project. The reading mode is one view grouped by screen area.
- No team server work; the existing HTML export carries the reading mode.

Anti-goals (a failure even if it "works")
- A reading element that states something with no source and no "added" marker.
- A source change that does not show up as stale or uncovered after a sync.
- An import that overwrites rewritten text.
- A quote in a spec issue that is not word for word in the source at the pinned commit.
- Losing the verbatim source text of a version that a reading element was written from (the old
  text must stay readable to compare).

## 3. Constraints

- The BrSE format may drift; the 1a parser rules hold (stable markers, header keywords, loud
  failure, independent count). One exception, orphan table rows (§5.2), decided during part 1.
- Client material never enters the repo: tests use the synthetic fixture
  (`apps/cli/tests/fixtures/ssot/`), extended for this project.
- Local mode first (`canonspec` CLI + local server); the same tools work on a team server.
- One viewer build (`packages/viewer`) serves the web app and the HTML export; bundle fields added
  for this project are optional so old exports keep working.
- Project languages for this use: `vi` primary, `ja` secondary (item labels on the design).
- The agent writes through MCP tools on the existing endpoint, editor role, fingerprint checks as
  today.

## 4. Approaches

1. **Two layers in one project (chosen, 2026-12-22).** Source pieces stored verbatim in their own
   tables; the reading layer is Canonspec's normal content; links with hashes between them. Every
   existing feature (viewer, export, Excel, QA checklist, change requests) works on the readable
   text; staleness is exact per element. Cost: new tables, a link per element, a source view.
2. **Rewrite over the imported rows.** No new tables; staleness = 1a's "changed in both places".
   But the verbatim text is gone from Canonspec (only in git), and the rewrite does not map one to
   one: AC-6 becomes AC-6.1 and AC-6.2, one card draws on an item row, a BR, a UI rule and a data
   row. Row hashes cannot follow that.
3. **BrSE adds the readable columns to the Markdown** (Vietnamese name column, one item per AC,
   Given tables…), imported as today with no LLM. Depends on another team changing its format,
   which the person ruled out.

## 5. Design

### 5.1 Words used below

- **Source piece**: one addressable part of a source file (an item table row, `BR-3`, `AC-6`,
  `Q13`, a heading block of a `_common` file…). Has a key, file, line range, verbatim text, hash.
- **Sync**: one run of `canonspec import` for a project, at one commit.
- **Reading element**: a row of Canonspec content (item, rule, AC, question, section, shared spec,
  overview, actor, flow, screen fields).
- **Link**: reading element → source piece, with the piece's hash when the element was written.
  Mode `verbatim` (the element is the 1a copy of that piece and follows it) or `rewritten` (the
  element was written from it, by the agent or by a person). An element with no source has one
  link of mode `added` with a reason (sample data the rewrite added, a card that groups shared
  rules).

### 5.2 Source layer

Tables (names are the builder's; content is not):

- `SourceSync`: project, ref as given, resolved commit sha, whether the tree was dirty (working-tree
  import), repo web URL (from the `origin` remote; GitHub only for links), folder path inside the
  repo, started/finished, the report (JSON).
- `SourcePiece`: project, screen (null for `_common` / `docs`), key, kind, file path (repo
  relative), line start/end, text (verbatim), hash, first sync, last changed sync, removed in sync
  (null while present).
- `SourcePieceRevision`: piece, sync, text, hash, lines. A row is added only when the hash changes
  (and when the piece is removed). This is what "what changed in the source" shows.

Hash: sha256 of the text with line endings normalised and trailing spaces trimmed; any other change
counts.

What becomes a piece (ssot format; the parser already finds all of these):

| Source | Key (per screen unless noted) |
|---|---|
| Frontmatter (title, figma, depends_on, …) without its `version:` line | `meta` |
| The frontmatter's `version:` line (always verbatim: the screen's version follows the file; none when the frontmatter has no version, §11) | `meta:version` |
| Each section before the rules (overview, purpose, out of scope, roles, how it works) | `intro:<heading slug>` |
| Screen area heading `### A. …`, the heading line only (a section shows only its name, so the piece holds nothing a section does not show) | `area:A` |
| The area's other text: anything under the area heading outside the row pieces and rule items (a note, a struck-out `~~A2~~` row); added in the sub-heading pass below, so H2 keys stay stable; no piece when there is no such text | `text:<area heading slug>` |
| Item table row | `item:B4` |
| Data-spec row / display-data row of an item | `data:B4` / `display:B4` |
| `BR-n` / `UI-n` | `BR-3` / `UI-6` |
| Message table row, state-check table row | `msg:<code>` / `state:<n>` (rows, not whole tables, so one changed message flags only what uses it) |
| AC row | `AC-6` |
| QA row | `Q13` (key scoped to the screen; shown as `sc0102/Q13`) |
| `_QA.md` text before the first H2 (title, intro, notes between rows), outside the question rows | `qa:top` |
| `_QA.md` text of each H2, outside the question rows | `qa:<heading slug>` |
| Text under a sub-heading (H3+) of a classified section that no other piece holds (a note, a table the section does not read, a struck-out row); added after every H2's own `text:<H2 slug>` piece, so a repeated title numbers the sub-heading | `text:<heading slug>` |
| Related screens, source cross-check, change history (skipped by 1a) | `related`, `crosscheck`, `history` |
| `_common/<file>.md` | project level: `_common/<file>#BR-n` for rules, `_common/<file>#<heading slug>` for other blocks |
| `docs/<file>.md` (including `screen-flow.md`) | project level: `docs/<file>#<heading slug>` |
| A row of the overview's roles table an actor is read from (left out of its heading's block, §11) | project level: `docs/project-overview#role:<slug of the actor name>` |
| Annotation boxes, screenshot | not pieces; geometry follows the files directly (§5.3) |

The independent count of 1a extends to every kind above; a mismatch refuses the screen as today.

Two reading rules added during part 1, applied the same way by the parser (`formats/ssot.mjs`), the
independent count (`count.mjs`) and the piece extractor (`pieces.mjs`) *(decided during execution —
needs the person's confirmation)*:

- **Struck-out keys are not elements.** A table row whose key cell is wholly struck out
  (`~~AC-12~~`, `~~ B5 ~~`) and a rule item whose key sits inside a strike (`- ~~**UI-4. …**~~`) are
  rows the BrSE removed and kept for history: the parser skips them, the count does not count them,
  and no piece has their key. Their text stays in the surrounding piece (the area's or sub-heading's
  `text:` piece, the section's `text:<H2 slug>`, `qa:top` / `qa:<H2 slug>`), so it is still tracked.
  A cell struck only in part (`A5 ~~A1~~`) is not a key; the parser's reading is reported as a
  mismatch.
- **Orphan table rows continue the table.** Pipe rows with no header and separator of their own,
  with the same cell count as the preceding table in the same heading block, continue that table
  across blank lines and prose lines (a note, a paragraph); the prose goes to the block's `text:`
  piece. This relaxes §3's "loud failure" for this one case: such rows were counted but not read, so
  every one was a mismatch. Cost: a stray row-shaped line could join a table (it was counted anyway).
Text between pieces that belongs to none (blank lines, separators) is ignored; any other unclaimed
text is reported as `unclaimed` with its lines, so the parser cannot drop content silently (since
part 1's real-folder run only text outside every H2, after a second H1, can still be unclaimed).

Reading at a ref: with `--ref <ref>` the CLI resolves the commit, extracts the folder at that
commit into a temporary directory (`git archive`), and imports from there; without `--ref` it
imports the working tree and records `HEAD` plus a dirty flag. The person's checkout is never
touched.

### 5.3 What a sync does to the reading layer

The rule, per source piece:

- **Not covered by any `rewritten` link** → handled as 1a does today, through a `verbatim` link:
  created, updated in place, or deleted with the piece. (A screen nobody has rewritten behaves
  exactly like 1a.)
- **Covered by a `rewritten` link** → the reading element is never touched. If the piece's hash
  differs from the link's hash, the element is **stale**. If the piece was removed, the element is
  **stale (source removed)**.
- **New piece** that nothing covers → created verbatim (as 1a), marked "not rewritten yet" when its
  screen has any rewritten element; counted as **uncovered**.

Editing a verbatim element in Canonspec (by hand or by the agent) turns its link into `rewritten`
with the current hash. This replaces 1a's `importHash` "kept edits / conflicts" logic: an edited
row is simply a rewritten one, and a source change to it shows as stale instead of exit 2. The
`--force` flag loses its conflict role (the per-element action "back to verbatim", §5.6, replaces it)
and keeps only its other job: sending a screen whose counts disagree.

**Verbatim elements are built from the uncovered pieces** *(designer's call after the builder
check)*. 1a builds some elements from several pieces (an item node from `item:B4`, `data:B4`,
`display:B4`; the `MESSAGES` and `STATES` nodes from all message / state rows; the screen
description from every `intro:*`). On every sync and after every rewrite write, the verbatim part
of a screen is rebuilt by the 1a builder from the pieces no `rewritten` link covers:

- A rewritten element owns its external key. When the rewrite writes `B4`, it takes over the
  existing `B4` node (same row: comments, box and history stay). A piece of that item the rewrite
  did not link (say `data:B4`) is shown inside the `B4` card as "Chưa viết lại" with its verbatim
  text, not as a separate node.
- A verbatim element whose pieces are all covered is deleted (verbatim `AC-6` goes once `AC-6.1`
  and `AC-6.2` link to `AC-6`). One built from several pieces shows only the uncovered ones
  (`MESSAGES` keeps the message rows no rewritten `ERRORS` part covers).
- A verbatim element that loses one of its pieces is rebuilt from the rest, as 1a does when a data
  row disappears.

**Questions split by field** *(designer's call)*. A rewritten BrSE question (`Q13`) owns its
wording (body, issue parts); the sync keeps owning its status, answer, answered-by and priority, so
"AC test được ngay" and "Chờ Qn" follow the BrSE's answers without waiting for a rewrite. The link
hash of a `Q` piece covers the problem text only; a new answer still shows as a change on the
question (badge "BrSE đã trả lời"), because an answer often means some card must change.

**Dropped pieces** *(designer's call)*. A piece the reading layer deliberately leaves out (a
duplicate AC the rewrite merged, the source cross-check section) gets a `dropped` link with a reason.
It counts as covered; it goes stale like any link when the piece changes.

Geometry always follows the files: design images by hash, and the box of an item whose external
key matches a box key, in both modes.

Sections: a verbatim section follows `area:X`; a rewritten one (Vietnamese area name) is a normal
rewritten element linked to `area:X`.

### 5.4 Links

`SourceLink`: reading element (kind + id), source piece (null for `added`), mode, hash at write,
the sync at write, note (reason for `added`, or the person's note when acknowledging). Deleting a
reading element deletes its links; deleting a piece's row never happens (pieces are marked
removed). An element may have many links; a piece may be linked from many elements.

Derived per element: `current` / `stale` / `stale (source removed)`. Derived per screen: counts of
stale elements and uncovered pieces, shown in the import report, the source page and the reading
mode header.

**Acknowledge**: when a source change does not affect the reading text (a typo fixed, a reworded
sentence with the same meaning), the agent or the person confirms the link: its hash and sync move
to the current ones, the element is current again, and an `ack` entry with the note is kept in the
element's history.

### 5.5 The reading layer: what Canonspec needs to hold

The person's card layout (rule 4) mapped onto content. Only the marked fields are new.

#### 5.5.1 Item card

| Card part, in order | Where it lives |
|---|---|
| Code + Vietnamese name | `externalKey` (B4) + `itemName.vi`; `itemName.ja` is the label on the design |
| Item type | `itemType` |
| Description, 1–2 sentences | `Spec.logic` |
| Open question | open questions whose `nodeId` is the item (existing) |
| Facts (Default, Max length…) | **new `Spec.facts`** (Loc Markdown, a list). `required`, `default`, `max`, `min`, `formatPlaceholder` still exist; the reading mode shows them first, then `facts` |
| Spec gap | **new `Spec.gaps`** (Loc Markdown, a list) |
| Acceptance criteria | ACs whose single target is the item |
| Source line | the element's links (§5.4), shown when "Source" is on |

#### 5.5.2 Screen parts

Rule-scope nodes with reserved external keys, shown in this order after the item cards, each with
its own ACs and links: `ROLES` (Role & quyền), `DEFAULTS` (Default khi mở màn), `COMMON` (Rule
chung), `ERRORS` (Lỗi), `RELATED` (Màn liên quan), `GLOSSARY`, `HISTORY` (Lịch sử thay đổi), and
`AC_CONTEXT` (the persona and today's date, written once, shown at the top of every AC list). Other
rewritten rules keep their own keys. No schema change; the reserved keys are a shared constant.

#### 5.5.3 Acceptance criteria

- **New `title`** (one line summary, e.g. "Gõ thiếu số → không khớp").
- **New `waitQuestionId`** ("Chờ Qn"): the open question that blocks testing it. "AC testable now"
  = ACs of the screen whose wait question is not open.
- Split ACs keep the source number: external key `AC-6.1`, linked to source `AC-6`.
- Given / When / Then stay Markdown: Given may hold a table, Then a list. When may be empty for a
  display-only AC.
- One target per AC in rewritten ACs (a check, §5.7; the table stays many-to-many for other uses).

#### 5.5.4 Spec issues

A question with a **new `issue` field** (JSON), holding parts 1–4; the existing `body` holds part 5
(the question to BrSE with its options), so the Q&A page and the Excel Q&A sheet keep working.

1. `title`: a user action ("Bấm nút Sửa cạnh tên sách: có sửa được phân loại không?").
2. The crop: drawn by the viewer from the design and the box of the question's item (`nodeId`), red
   frame, no stored image. An issue about something with no item may give `box: {designKey, x, y,
   w, h}`.
3. `context`: 1–2 sentences.
4. `sides`: two or more, each `{label, piece, quote}` or `{label, url, quote}` for a target outside
   the source layer. For a piece the viewer builds the GitHub link from the sync's commit at write
   time, the file and the lines the quote sits on; the check (§5.7) verifies the quote is in that
   piece's text at that commit.
5. `impact`: what happens to dev or QA if nobody decides, with sample data (Markdown).

Issues are reading elements like the rest: linked to the pieces they quote, so they go stale when a
quoted piece changes (the BrSE may have fixed it).

#### 5.5.5 Project level

- `_common` and `docs` pieces → shared specs (rewritten or verbatim, same rules).
- `docs/project-overview.md` → project overview and actors.
- `docs/screen-flow.md` → one or more Canonspec flows written by the agent (a branching graph
  becomes several linear flows, step notes say where it branches), linked to the flow's pieces.
  Verbatim mode has no flow (1a behaviour); the flow pieces count as uncovered until written.

### 5.6 Tools for the agent (MCP, also through `canonspec call`)

- `get_source`: a screen's (or the project's) pieces with key, kind, file, lines, text, hash; filter
  `all | stale | uncovered`; for stale ones, the text at the link's sync and now.
- `write_reading_screen`: one screen's reading layer in one transaction: sections, items (with
  `facts`, `gaps`), rules and reserved parts, ACs (with `title`, `waitQuestion`, one target), issues
  and questions, each with `sources: [pieceKey]` or `added: "<reason>"`, plus `dropped: [{piece,
  reason}]`. Upsert by external key;
  `replace: true` also deletes the screen's reading elements the call does not name (their
  pieces then fall back to verbatim). Recorded as a screen version with source `rewrite`. Returns
  the check result (§5.7).
- `write_reading_project`: the same for shared specs, overview, actors, flows.
- `ack_source_change`: elements (or pieces) and a note → links refreshed (§5.4).
- `revert_to_verbatim`: an element → deleted and its pieces re-created verbatim on the spot.
- `check_reading`: runs §5.7 for a screen or the project.

The builder may extend `write_screen_spec` and the AC/question tools instead of adding
`write_reading_screen`, as long as one call writes a whole screen atomically.

### 5.7 Checks (deterministic, no LLM)

Run after every write tool call and by `canonspec check [<screen>]`. Errors block the write only
where marked; the rest are warnings listed in the result, the report and the reading mode header.

- **Coverage**: every piece of kinds item, data, display, BR, UI, msg, state, AC, Q of a screen
  with any rewritten element is covered by a link, or is verbatim and counted as uncovered.
- **Links resolve** (error): every `sources` key names an existing, not removed piece.
- **Added needs a reason** (error): an element with no source has an `added` reason.
- **One AC, one target** for rewritten ACs; the target's area is the AC's area.
- **Every item card has an AC or a gap.**
- **Split numbering**: a rewritten AC linked to `AC-n` has key `AC-n` or `AC-n.m`.
- **Wait question** exists and belongs to the screen or project.
- **Japanese with meaning**: a run of Japanese characters in reading text is followed (within the
  same sentence) by a parenthesis containing Latin letters, or sits inside backticks followed by
  one. Item `itemName.ja` is exempt.
- **No bare screen references**: "màn này", "màn chi tiết" and similar listed phrases; a screen
  code (`sc0102`) not followed by its name.
- **Issue quotes** (error): each quote is found, whitespace-normalised, in its piece's text at the
  pinned commit; the side's lines are the lines the quote sits on.
- **Duplicate text**: the same sentence in two elements of a screen (rule 3, "one place only").
  A sentence repeated between two ACs is not one: each AC states its own Given, When and Then
  (since the part 2–3 trial, below).
- **Item code in boxes**: an item's key has a box, unless the card is marked no-box with a reason.

### 5.8 The rewrite skill

New skill `spec-rewrite` in `apps/skills` (the `canonspec` plugin), Vietnamese reading text. It
contains the person's six rules as given on 2026-12-22 (source and update, language, sentences,
card layout, ACs, spec issues), the card and screen-part layout of §5.5, and these procedures:

- **Rewrite a screen**: `get_source` → read the shared specs it depends on → write the whole screen
  with `write_reading_screen` (`replace: true`) → fix check warnings → report counts (cards, ACs,
  testable now, issues, warnings).
- **Update after a sync**: `get_source stale|uncovered` → for each stale element, compare old and
  new source text; rewrite the affected elements or acknowledge with a note → cover new pieces →
  check → report what changed for the reader.
- **Project parts**: overview, flows, shared specs.

Large screens may be split across subagents by area; the builder decides after a trial. Skill
changes are verified by running it on the fixture and on one real screen locally, with opus and
haiku (the person's standing rule for skill behaviour).

### 5.9 Reading mode (viewer) and the source page

> Changed on 2026-12-24: the Đọc mode was merged into Table (this section's mode, P1, P7 and P9),
> see `2026-12-24-merge-read-into-table-design.md`.

Reading mode, a third viewer mode beside Explore and Table, keeps the 1b layout: the design on the
left, sticky, with the item in focus highlighted and the rest dimmed, clicking a box scrolls to its
card; cards on the right grouped by area tabs; items without a box in their area's group; anything
that fits nowhere in a "Màn hình" group. On top of 1b:

- Header: screen code and name, source commit and sync date, "AC test được ngay x / y", open
  questions, stale elements, uncovered pieces, check warnings.
- Card content and order as §5.5.1, then the screen parts in the order of §5.5.2; `AC_CONTEXT` at
  the top of each card's AC list (collapsed after the first).
- "Nguồn" switch: shows each element's source line (keys, file:lines, GitHub link at the commit);
  clicking a key shows the verbatim text.
- "Chữ Nhật" switch: shows `itemName.ja` beside the Vietnamese name.
- Stale element: yellow badge "Nguồn đã đổi (abc1234 → def5678)"; expanding it shows the source
  text before and after. Source removed: red badge.
- Verbatim element in a rewritten screen: grey badge "Chưa viết lại".
- Issues in the five parts, with the crop.
- Markdown (tables in Given, lists in Then) rendered by the spec renderer.

The source page (project level, web app): the list of syncs (ref, commit, date); per screen the
counts above with links into the reading mode filtered to stale or uncovered; skipped and unclaimed
content of the last sync.

The HTML export embeds the viewer and so gets the reading mode, including the source lines and
GitHub links (the readers are the project's developers and QA).

§12 holds the decisions made while building this; where they differ from the text above, §12 wins
(the reading mode needs a source layer, the export carries it only on request, and the source page
shows per-screen statuses and counts rather than unclaimed lines).

### 5.10 Import report

1a's report gains, per screen: pieces added / changed / removed (by key), stale elements (key and
the piece that changed), uncovered pieces, and the source commit range (`abc1234..def5678`). The
"kept edits" and "conflicts" lines go away (§5.3). Exit code 2 stays for failed screens and count
mismatches only.

### 5.11 Publishing to the existing artifact links (last part)

The readers today open eight claude.ai artifacts (the client's prototype artifacts, one per screen) and an index page. The skill
gets a step "publish": export each screen's HTML and publish it to the artifact link listed in a
mapping file the person keeps in their workspace (screen → URL, plus the index), never creating a
new link for a screen that has one. Canonspec itself stores no artifact URLs.

## 6. Order of work

0. **Move in the hand-made rewrites** (one-off, done by the agent with the new tools, not product
   code), into a fresh project: sync at the last synced commit (the last commit the prototypes were
   synced to), write each screen's `data.js` content (kept in the person's workspace, outside the
   repo) through `write_reading_screen`, then sync the release branch. The stale list is the work to
   do since the last synced commit. Links need matching work: split ACs carry their AC id (`AC-6`,
   `AC-6.1`), but cards cite their sources as free text (a section number, question ids and a shared
   rule, in one string).
   The agent resolves those to piece keys and the coverage check (§5.7) lists what is still
   unlinked; no bulk-matching tool is built for this.
1. **Source layer and links**: tables, `--ref`, pieces and revisions, links, the §5.3 rule replacing
   `importHash` conflicts, report. Migration of existing 1a rows (1a is not pushed, so only local
   databases have them): a keyed row whose content equals its `importHash` content gets `verbatim`
   links; an edited one gets `rewritten` links at the hash of its last import.
2. **Reading layer fields and tools**: `Spec.facts`, `Spec.gaps`, AC `title` and
   `waitQuestionId`, `Question.issue`, reserved parts, §5.6 tools, §5.7 checks, `canonspec check`.
3. **Rewrite skill** (§5.8) and its evals.
4. **Reading mode and source page** (§5.9), export.
5. **Publish step** (§5.11).

Each part gets its own plan; step 0 needs parts 1–2 and is the first real test.

## 7. Testing

- Fixture: the synthetic `ssot` folder gains a second "commit" (a copy with an AC reworded, an AC
  added, a BR removed, a Q answered, one typo-only change) so syncs can be tested without git; one
  CLI test builds a throwaway git repo from both copies to test `--ref`.
- Server tests: pieces and revisions per sync; the §5.3 rule for each case (verbatim follows,
  rewritten goes stale, removed piece, new piece uncovered, edit turns verbatim into rewritten);
  acknowledge; revert to verbatim; `write_reading_screen` atomic and versioned; each §5.7 check.
- Viewer tests: card order, badges, source switch, issue rendering with crop.
- End to end on a throwaway local install with the fixture: sync v1, rewrite one screen through the
  tools, sync v2, check the stale and uncovered lists and the reading mode.
- Real data stays local (never copied into the repo): step 0 on the eight screens is the acceptance
  run.
- Struck-out keys and orphan table rows (§5.2) have their own invented fixture
  (`apps/cli/tests/fixtures/ssot-struck.mjs`): parser, count and extractor agree on it.

### Part 1 results (2026-12-22)

Run on a throwaway local install (`CANONSPEC_HOME` in a temp folder, `pnpm --filter canonspec build`,
`canonspec init`, browser download skipped) and a temp git repo holding the fixture as `specs-x/`
(v1 committed, then v2), all deleted afterwards.

Fixture (`apps/cli/tests/fixtures/ssot`, v1 → `ssot-v2`):

| Step | Result |
|---|---|
| `import specs-x --ref HEAD~1 --yes` | exit 0; `Source: HEAD~1 @ <v1>`, every screen `at <v1>`; project 3 shared specs, 2 actors, overview created; `source` added 18 (project), 53 (sc0101), 28 (sc0102); no stale; not shown anywhere: `docs/screen-flow#top`, `related`, `crosscheck`, `history`, and sc0101's two `text:` pieces (text at the head of the item and AC sections; since `area:X` became the heading line only, area A's text is a third, `text:a-tiêu-đề-蔵書検索`) |
| same command again | exit 0; everything `unchanged`, no `source` changes; `list_screen_versions` still 2 versions per screen (baseline, import) |
| `update_spec_item` B2 (name), then `--ref HEAD` | exit 0; range `<v1>..<v2>`; `edited in Canonspec since the last import, now kept as rewritten: B2`; `stale (source changed): B2 ← item:B2`; items updated 1 (B1, verbatim) and B2 left as edited; AC created 1 (AC-8), updated 2 (AC-2, AC-4); `deleted (not in the file any more): BR-2`; sc0101 source added 1, changed 8 (`meta`, `item:B1`, `item:B2`, `msg:M_01`, `AC-2`, `AC-4`, `state:1`, `Q3#state`), removed 1 (`BR-2`); `UI-1` not changed (trailing spaces only); Q3 closed with the file's answer, not stale; project: `_common/messages#meta`, `#top`, `#BR-1`, `#BR-2` removed, `docs/screen-flow#top` changed, `_common/messages` (shared) left alone; sc0102 untouched; sc0101 versions: import, edit, import |
| `--ref HEAD` again (after the extractor fix below) | exit 0; nothing changed; B2 still stale |

*Since part 2's narrower pieces (§11, plan Task 4) the counts differ (not re-run): each screen has one
more piece (`meta:version`), the project two more (one `docs/project-overview#role:…` per actor;
the roles heading block keeps the heading and the table header). v1 → v2 still changes sc0101's
`meta` (its `open_questions` and `depends_on` change, its version does not), and the v2 overlay now
also bumps sc0102's version, so sc0102 has exactly one changed piece, `meta:version`, and its version
updated.*

Real folder (the eight screens, on the developer machine, read with `--ref`, nothing copied; the
repo was not fetched, checked out or written):

- **Dry run, `--ref <the release branch>`, before the fix:** 0.37 s. 38 unclaimed ranges over all
  eight screens: the `_QA.md` intro under the title (8 files), other `_QA.md` text (a note of removed
  questions, an HTML comment, an extra H2 with a note: 7), struck-out table rows (`~~AC-n~~`,
  `~~C6~~`: 7), a note under a sub-heading of a classified section (inter-screen checks, display data,
  an AC area: 9), a state-transition table with its note under a rules sub-heading (6), AC rows
  continued after a blank line (1).
- **Fixed** (`fix(cli)` commit before this one): text under any sub-heading of a classified section
  is a `text:<heading slug>` piece, and a table row no row piece took counts as free text there;
  `_QA.md` text around the question rows is `qa:top` / `qa:<H2 slug>`. Keys of existing pieces are
  unchanged (fixture tests). Only text outside every H2 (after a second H1) can still be
  unclaimed. After the fix: 0 unclaimed ranges at both refs.
- **Not fixed at first, blocked 4 of 8 screens at both refs (count mismatch, exit 2); fixed since
  (below):** two structures 1a's
  parser (`formats/ssot.mjs`) and independent count (`count.mjs`) read differently, outside the
  extractor:
  - struck-out keys: a struck-out table row is read as an element whose key keeps the tildes
    (`~~AC-26~~`, `~~C6~~`), which the count skips and no piece matches (`! pieces: no source
    piece`); a struck-out rule item (`- ~~**UI-5. …**~~`) is counted but not read. 4 screens
    (12 rows, 1 rule item).
  - rows continued after a blank line or a note line (no header, so not a Markdown table): counted,
    not read. 2 screens (14 ACs, 27 questions). These are file defects the mismatch is meant to
    show; the struck-out keys need a decision (skip them in the parser, or import them as removed)
    before step 0.
- **Fixed after the run** (`fix(cli)` commits after the results commit; the two rules in §5.2,
  *decided during execution — needs the person's confirmation*): struck-out keys are skipped by the
  parser and the count, their text kept in the surrounding piece; orphan rows with the table's cell
  count continue the table across blank and prose lines. Dry run again at both refs: **8 of 8 screens
  clean** (no count mismatch), without `--force`.
- **Real import, `--ref <the last synced commit>` then `--ref <the release branch>`, `--force`, into throwaway
  projects:** exit 0 both; no server error.
  - last synced commit: project 192 pieces, screens 2,291 pieces; 2.6 s total.
  - release branch: project pieces added 7, changed 47 (shared specs updated 7 of 11, overview updated);
    screens pieces added 180, changed 215, removed 1; rows: items updated 47, created 1; AC created
    80, updated 40, deleted 1 (an AC struck out in the file: `--force` wrote the struck-out row as a
    new element, see above); questions created 41, updated 22. No stale (nothing rewritten yet).
    Not shown anywhere per screen: 7–12 pieces (`related`, `crosscheck`, `history`, `qa:*`,
    `text:*`); project: the 8 screen-flow pieces.
  - The numbers above are from before the struck-out and orphan-row fixes, with `--force`.
  - Line-only moves (same text, new lines): 996 pieces over the eight screens (1–288 per screen).
    Cost per screen call, release-branch import (pieces / ms): 602 / 153, 564 / 248, 431 / 112,
    340 / 81, 262 / 106, 132 / 36, 73 / 37, 66 / 30; project 199 / 81; total 1.15 s. The same
    import again (no change): 0.60 s. First import per screen: 73–637 ms. Far below the 20 s
    transaction timeout; no batching needed for line moves at this size.

### Parts 2–3 results (2026-12-23)

Same recipe as part 1: a throwaway local install (`CANONSPEC_HOME` in a temp folder, browser
download skipped, CLI run from source after `pnpm --filter canonspec build`) and a temp git repo
holding the fixture as `specs-x/` (v1, then v2), deleted afterwards. The agent sessions ran
`claude -p … --plugin-dir apps/skills/plugin --permission-mode bypassPermissions` in that repo,
with a `.canonspec.json` (local mode) and a `canonspec` shim first on PATH pointing at the
install; no MCP server, `open` and the install's own start/stop/restore denied. After the first
opus run the shim answered `canonspec ui` itself (no browser on the machine): that run had bundled
a text fix with `canonspec ui --open` in one command, which the deny list refused whole.

**Fixture, tools by hand** (steps 1–2):

| Step | Result |
|---|---|
| `import specs-x --ref HEAD~1 --yes` | exit 0; project 20 pieces, sc0101 55, sc0102 30; sc0101 not shown 6 |
| `write_reading_screen` by hand (all 9 items, `ROLES` `DEFAULTS` `ERRORS` `RELATED` `HISTORY` `AC_CONTEXT`, `AC-2.1` / `AC-2.2`, `Q1`–`Q5`, `I-1` with two quoted sides, one dropped piece; `replace: true`) | no error; 33 elements written, 8 verbatim rows deleted as covered (the 5 rule parts, `MESSAGES`, `STATES`, `AC-2`); `canonspec check sc0101`: 9 cards, 6 parts, 8 ACs (7 testable now), 1 spec issue, 0 stale / not shown / not rewritten; 6 warnings, 4 of them right about the hand text, plus the two check findings below |
| `import --ref HEAD` | exit 0; stale: the screen (`meta`), `B1`, `B2`, `DEFAULTS`, `ERRORS`, `AC-2.1`, `AC-2.2`, `AC-4`, `I-1`; removed piece: `B1` ← `BR-2`; `Q1` not stale; `Q3` closed from the file, not stale (its waiting AC now warns `wait-question`); `AC-8` created verbatim (one coverage warning); the import's "unresolved references" line lists 10 references to rule parts the rewrite had covered (noise, nothing wrong) |
| `ack_source_change` on `B2` (typo fix) with a note | `acknowledged` 1; `list_source_acks waiting` shows it, `via: agent`; next check `1 ack waiting for review`; a 5-character note refused |

**Skill trial on the fixture** (`viết lại spec màn sc0101 cho dễ đọc`, one run per model, from the
state after step 1):

| | opus | haiku |
|---|---|---|
| Skill loaded | yes | yes |
| Write calls | 1 (+1 fix refused by the harness, above) | 3 (two rounds of warning fixes) |
| Errors in the final `canonspec check` | 0 | 0 |
| Warnings left | `japanese-meaning` 2, `wait-question` 1 | `wait-question` 1 |
| Cards / parts / ACs / spec issues | 9 / 9 / 7 / 3 | 9 / 11 / 7 / 1 |
| `acsTestableNow` | 5 of 7 | 6 of 7 |
| Coverage left | 0 not rewritten, 0 not shown (3 dropped) | same |
| Wall time, turns | 109 s, 15 | 247 s, 25 |
| Cost, tokens | $1.00; out 14.2k, cache read 377k, cache write 81k | $0.15; out 62k (48k thinking), cache read 1.22M, cache write 124k |

Rule failures found by reading the text:

- opus: one detail the source does not hold in `ERRORS` (rule 1); the agent saw it itself, its
  fix was the command the harness refused, and the update turn fixed it. The generic actor
  "Người dùng" in 6 card descriptions where the roles are known (rule 3, weak form). The screen
  name kept the whole mixed-language title. Otherwise: every Japanese word glossed, screens named
  by id and name, one AC one target, splits keep numbers, three real issues (the two conflicts in
  the fixture and an unclear purpose) each in five parts with quotes and sample data.
- haiku: no subject in 7 of 9 card descriptions ("Ô nhập…", "Nút bấm để…", "Chọn một…"; rule 3).
  To silence a `japanese-meaning` warning it split the test input of `AC-4` into two glossed code
  spans, changing the string a tester types (rule 5, and the skill's "never reword the meaning
  away"). One fact turned "excludes `a | b`" into "accepts it, not as a command" (rule 1), and it
  missed both conflicts opus raised. Its one issue has no sample data in the impact, and the AC it
  blocks does not wait on it (rule 6).
- No skill wording gap clearly caused these (rule 3 already says who acts); no skill change, no
  re-run.

Check findings both models judged wrong (not fixed: fixture only, not seen on the real screen):

- `japanese-meaning`: a `|` inside a code span (`` `X | Y` (meaning) ``) ends the sentence, so the
  meaning after the span is not seen.
- `wait-question`: a question the file marks partly answered (status `answered`, the client still
  to confirm) is taken as no longer blocking; both models kept the wait and said why.

**Update after a sync** (opus, same session, after `import --ref HEAD`; prompt `spec gốc vừa đổi,
cập nhật bản viết lại`): 53 s, $0.47. Rewrote 7 elements without `replace` (`B1`, `C2`, `ERRORS`,
`AC-2`, `AC-7`, and the new `AC-8` split into `AC-8.1` / `AC-8.2`); acknowledged 8 links over 6
elements, each with a note (the screen's `meta`; the `B2` typo; `COMMON`, whose loading rule moved
from the removed shared file into the screen, 2 links; `AC-4`, which only lost its link to a
removed rule, 2 links; `I-1` and `I-2`, whose quotes are unchanged). Final
check: 0 errors, 0 stale, 0 not rewritten, 8 acks waiting for review, 4 warnings (the two classes
above). The acks are the cases the skill means; none hides a change the reader needs.

**One real screen** (the client folder at the last synced commit, its own throwaway install and a
git-less working folder; nothing copied): import 8 screens, exit 0; the screen holds 655 pieces
(102 items, 99 ACs, 161 questions, 40 rules). A first opus run stopped after 44 s ($0.80, nothing
written) because the harness denied `cat` on the agent's own temp files; the run counted here:

- 548 s, 42 turns, $4.20 (out 77k, cache read 3.35M, cache write 249k). No subagents, although the
  skill splits screens over 150 pieces by area; the one context held it.
- 3 write calls, 0 errors (one other command refused by the harness: the deny rule on the client
  repository's path matched a `cd` it could not resolve). 102 cards, 23 parts, 99 ACs split into 172 (164 testable now), 5 spec
  issues (each in five parts, with quotes and sample data), 5 open questions rewritten, 5 pieces
  dropped.
- Warnings: coverage 154 (the closed questions left verbatim: the skill named neither them nor
  how to pass the 100-question call limit; **skill text fixed**, not re-run), duplicate-text 79,
  all between two ACs (37 between splits of one source AC, 42 between unrelated ACs sharing a
  setup; 42 in Given, 29 in When, 8 in Then): a false-positive class, **fixed in `rules.ts`** with a
  synthetic test; the same check after the fix: 154 warnings, all coverage.
- No `japanese-meaning` or `bare-screen-ref` warning. Rule notes: 90 of 102 card descriptions use
  the generic actor "Người dùng"; a part cites other files' question keys as bare codes (rule 3,
  "no code the reader must decode").

Residual notes (collected over parts 2–3, not fixed):

- Residual 1a gap: a box moved both in Canonspec and in the file still reads as edited.
- Part-1 rewritten actors keep their old roles-block link until they are rewritten.
- ~~A project import takes no lock, so an ack on project elements can race a project import.~~
  Resolved: the project parts have one lock (§11, Ruling 22).

### Part 4 results (2026-12-23)

Same recipe as parts 2–3: a throwaway local install, a temp git repo with the fixture (v1, then
v2), both deleted afterwards. The fixture project's languages were set to `vi` + `ja` (the default,
`en`, gives English chrome and no `Chữ Nhật` switch). sc0101 written by hand as in part 2 (9 cards,
5 parts, 9 ACs, 1 spec issue, here with a crop box), then v2 and one ack. Pages driven with
Playwright.

| Check | Result |
|---|---|
| Đọc: order, tabs | cards in §5.5.1 order; areas, `Quy tắc màn`, `Màn hình`; the item without a box at the end of its area; every AC and open question once, 2 closed questions counted on their cards |
| Badges, `Nguồn` | changed, removed and not-rewritten badges; before / after text; GitHub links pinned to the commit of the piece's text (a `git@` origin becomes `https://`; a `javascript:` origin gives no link) |
| Spec issue | five parts, both quotes with link or `path:lines`, crop |
| Focus follows scroll | yes (the topmost card with a box) |
| Source page | its counts are not the reading mode's: the stale column counts elements whose source changed (areas, `AC_CONTEXT` and excluded items included) and the not-rewritten column counts source pieces, while the Đọc header counts cards, ACs and questions; the columns are labelled so and a note under the table says so (final review I1). Both count links open the filtered reading mode; marking the ack reviewed empties the list |
| Screen without a design (designs removed from sc0102) | Đọc tab, cards, no design panel |
| Sync of uncommitted files | marked `chưa commit` on the source page; the changed piece has no link (one defect, below) |
| Reading export, `file://`, network off | opens with Đọc, issue and crop; 0 external requests, 0 console errors; 208 kB |
| Customer export (option off) | no `reading` key, no question text, no Đọc tab; 165 kB |

**One real screen** (the screen rewritten in parts 2–3, on its own local install; numbers only):

| | |
|---|---|
| Cards / of them parts / ACs | 125 / 22 / 172 (90 cards with a box) |
| Bundle in the reading export | 4.93 MB JSON; the reading block 651 kB of it, the 461 cited pieces 342 kB |
| Reading export file | 5.09 MB |
| First card visible, app (3 loads) | 545 / 366 / 289 ms |
| First card visible, export from `file://` (3 loads) | 219 / 202 / 175 ms |
| Focus follows scroll | 8 of 8 positions |
| Scrolling the whole pane | median frame 11 ms, p95 26 ms, no long task |
| Console errors | 0 |

Found here, fixed in the final review:

- After a sync of uncommitted files, a stale element's "after" text was labelled with the HEAD
  commit, which does not hold it (the piece's own link is rightly left out, Ruling 21), and the
  reading header showed that commit. Now a dirty sync's commit is null in both (`chưa commit`).
- An AC kept its `Chờ Qn` label after `Qn` was closed, while the header counts it testable. Now
  the label shows only while `Qn` is open.

### Part 4b results (2026-12-23)

Same recipe: a throwaway local install and a temp git repo with the fixture (v1), both deleted
afterwards; one business rule given a test table (ref, shared-spec ref, escaped pipe, ragged rows,
a `|` line that is no table) with `canonspec call`. Pages driven with Playwright.

| Check | Result |
|---|---|
| Shared specs list and `search_spec` | cells' text joined by ` · `, no table pipes |
| Editor: shared spec, overview (editable and read-only guide) | shown as tables |
| One overview cell edited and saved | only that row changed among the table lines; the field's 4 `#` / `##` headings were saved as `####`; fixed in the final review: each heading keeps its level |
| Text typed after a table that ends a field (gap cursor) | saved after the table, table unchanged |
| Ragged table loaded, other text edited, saved | canonical table, rows padded / trimmed, bold, code and escaped pipe kept |
| Explore and Table modes, business-rule panel | tables rendered |
| Customer export, `file://`, offline | tables rendered, shared-spec ref shown as the generic label, 0 requests, 0 console errors |
| "Referenced by" excerpts (app and export) | were quoted with the table's raw pipes; fixed in the final review: a ref in a table is quoted with its row, cells joined by ` · ` |

Tests: shared 919, viewer 163, web unit 2,434 passed (15 skipped, 1 known failure), MCP 387 (1
known failure), export suite 82, CLI 717; `tsc --noEmit` clean.

## 8. Decisions this replaces

- 2026-12-14 "the LLM only writes comments, never edits content": the LLM now writes the reading
  layer; the untouched verbatim text lives in the source layer. Part 2 (LLM review comments) is
  dropped; spec issues replace it.
- 1a's `importHash` kept-edit / conflict logic, and `--force` for conflicts (§5.3).
- `2026-12-14-reading-mode-design.md` (1b): its layout is kept inside §5.9; its non-goal "no
  rewriting" no longer holds.

## 9. Left to the builder

- Table and column names, polymorphic link table or one nullable foreign key per element kind (the
  rule "deleting an element deletes its links" must hold either way).
- Whether `importHash` columns are dropped now or later.
- Extending existing write tools vs new ones (§5.6), within "one atomic call per screen".
- Exact heading-slug rules for `intro:` / `_common` / `docs` piece keys, as long as they are stable
  across syncs when the heading text does not change.
- The Japanese-meaning and bare-reference check heuristics, tuned on the real screens.
- Reading mode styling within the viewer's look; how collapsed `AC_CONTEXT` looks.

## 10. Part 2 carry-over

Found in part 1's reviews; part 2 must handle them.

- **Dropped links (must fix).** `linksForVerdict` with always-verbatim pieces (a question's
  `Qn#state`) keeps only `verbatim` and `rewritten` links and refreshes the state piece; `setLinks`
  then deletes any `dropped` link of that element. Part 1 stores no dropped links, so nothing is
  lost yet; once part 2 stores them, this must keep them.
- **"Uncovered" means two things.** In part 1 an uncovered piece is a piece with no link at all
  (the report's "not shown anywhere"). §5.3 and §5.7 mean more: a verbatim piece in a screen that
  has rewritten elements ("Chưa viết lại"). Part 2's `get_source` filter and the coverage check must
  implement that meaning.
- **Links too coarse for staleness.** The screen element links `meta` (the frontmatter), which
  changes on every version bump, so a rewritten screen goes stale on each one. One roles piece feeds
  every actor and the overview, so any change to the roles table makes all of them stale. Part 2
  should narrow these links (frontmatter fields the screen shows; one roles row per actor).
- **Covered rows.** Project rows (shared specs, overview, actors) whose pieces are all covered are
  skipped, not deleted, and are not counted. A covered row may still be the target of a `key:`
  reference, which could then point at a deleted node. A row kept with an `added` link that returns
  to the file stays owned, and its piece shows as uncovered.
- **Intro blockquotes.** Blockquotes at the head of the intro sections are filtered out of the
  screen description but stay in the `intro:*` pieces the screen links: linked, never shown.
- **1a geometry.** A 1a item whose box was moved in Canonspec counts as edited under the 1a hash
  (which includes geometry), so it becomes rewritten on the first import after the upgrade.
- **Split `apply-screen.ts`** (about 785 lines) into smaller modules before it grows further.

## 11. Decisions for parts 2–3 (2026-12-22)

Plan: `2026-12-22-spec-rewrite-part2-3-plan.md`.

- **The agent may acknowledge a source change on its own** (the person's decision). The note is
  required; each acknowledged link is kept as an ack with who made it (agent or person) and stays
  "waiting for review" until a person marks it reviewed. The count of acks waiting is in every
  check result. The skill never marks acks reviewed on its own.
- **Own-piece links are an error, not a warning** (the person's tightening): an owned item `X`
  links `item:X`, a rewritten `AC-n` / `AC-n.m` links `AC-n`, a rewritten `Qn` links `Qn`, when
  those pieces exist. Otherwise a source change to them would not make the element stale.
- **Partly covered verbatim elements stay whole** (part 1's limit, kept): rebuilding one from its
  uncovered pieces needs the 1a builder, which lives in the CLI. The coverage check lists the
  pieces still to cover.
- **Deleting an element does not rebuild its verbatim copy on the server** (`replace: true`,
  `revert_to_verbatim`): its pieces show as "not shown anywhere" until the next import recreates
  them; the tool result gives the command. Replaces §5.6's "re-created verbatim on the spot".
- **"Uncovered" is split in two:** `notShown` (no link at all, part 1's meaning) and
  `notRewritten` (only verbatim links, in a screen that has rewritten elements). `get_source
  uncovered` returns both (§10).
- **Narrower pieces:** the frontmatter `version:` line is its own piece `meta:version`, always
  verbatim; the screen's version always follows the file. Each roles-table row is its own piece
  `<overview>#role:<slug>`, named by its actor only (§10). The screen description keeps the intro
  blockquotes, so what the screen links is shown (§10).
- **Dropped links belong to no element** and imports never touch them (§10).
- **Questions from the BrSE are never deleted by a rewrite:** leaving one out of a `replace: true`
  call, or reverting it, turns its links back to verbatim so the next import rewrites its text.
- **A screen counts as rewritten once a rewrite ran on it** (Ruling 20): its coverage warnings
  start when the screen has a version written by `write_reading_screen` or `revert_to_verbatim`.
  A person's single edit in Canonspec, kept as rewritten by the next import, no longer turns them
  on. The project parts still count as rewritten once one of their elements is.
- **Quotes and source links point at the commit that holds the text** (Ruling 21): a spec issue's
  quoted side and a `get_source` link use the commit of the import that last changed the piece,
  with its lines there, not the newest import's. When that import read uncommitted files there is
  no commit, so no link.
- **One lock for the project parts** (Ruling 22): the project import, `write_reading_project` and
  an ack of project elements wait for each other, so an import never writes over a rewrite or an
  ack made while it ran.
- **A wait ends only on a closed question** (Ruling 23): `wait-question` warns when the question
  an AC waits on is closed; an answered one may still be partly open. "Testable now" still counts
  every AC whose question is not open.

## 12. Decisions for part 4 (2026-12-23)

Plan: `2026-12-23-spec-rewrite-part4-plan.md`. The builder's calls within §5.9, listed for the
person.

- **P1. Reading mode only where there is a source layer.** The Đọc tab appears when the screen has
  source pieces. Screens made by hand keep Explore and Table only.
- **P2. The reading block is its own card list.** It does not go through the design's nodes, so
  items without a box and parts still in `draft` are cards too. A card points at its node only when
  the node is on the design, for the highlight.
- **P3. The export carries the reading block only when the person asks for it** ("Bản đọc cho
  dev/QA (kèm nguồn, câu hỏi, link GitHub)", `?reading=1`). With it the file opens in Đọc, holds
  questions and source text, and leaves out the separate AC section. Without it the customer export
  is unchanged. Shared-spec refs stay scrubbed in both. Replaces §5.9's "the HTML export … gets the
  reading mode".
- **P4 (replaced by P8). Markdown tables only in reading mode.** The authoring editor and the flow export keep the
  old parser output, so their round-trip is untouched.
- **P5. The source page shows the last sync's per-screen status, error and unclaimed count.** The
  report stores no line ranges, so there are no unclaimed lines; the CLI output has them.
- **P6. A person marks acks reviewed on the source page** (one button per ack, one for all shown).
  The agent never does (§11).
- **P7. Deep link into reading mode:** `/screens/[id]/view?mode=read&filter=stale|notRewritten`.
- **P8 (replaces P4; 2026-12-23, plan `2026-12-23-spec-rewrite-part4b-plan.md`). Tables are read
  everywhere spec Markdown is read, and edited as tables in the authoring editor.** Cost: the
  editor's schema grows by four nodes and the doc conversion by one block type; a table typed by
  hand in the editor is saved in canonical form.
- **P9 (2026-12-24, asked for by the owner). Links to the source lines show without the `Nguồn`
  switch, in every mode.** Đọc: in the heading of each card, AC and question. Explore: in the
  callout of the selected item; Table: in the selected row; the rules panel: on each rule. Three
  links, the rest behind "+n"; the item's own row first. The switch still opens the full source
  line (keys, paths, verbatim text, acks). They come from the reading block, so a customer export,
  which has none, has no link. A Markdown link carries `?plain=1`: GitHub's rendered page has no
  lines to jump to.
- **P10 (2026-12-24, asked for by the owner). The project parts link to their source on their own
  pages:** the shared specs list, the overview (start page and flows page), each actor, the flows
  list and a flow's page. Up to three places of a file are linked one by one; a part made of a
  whole file links the file, its places (by heading) folded under it. The file link uses the commit
  that last changed one of the part's pieces, the oldest one that holds all of its current text.
  Not covered: the screen authoring pages, the flow cards on the start page (each is a link).
- **P11 (2026-12-24, asked for by the owner). The shared specs page is a list to scan, not the
  texts themselves:** name and a two-line summary (the text's first paragraph); opening a row shows
  the whole text formatted, with its top headings as a table of contents. An imported shared spec
  is a document of several pages, which the old table printed as one run of plain text.
- **P12 (2026-12-24, asked for by the owner). Four more marks of the source files are formatted
  wherever spec text is shown, and the editor keeps them:** `> ` quotes, `*italic*`,
  `~~strikethrough~~` and `<br>`. The rules are narrower than CommonMark where these texts use the
  same characters for something else:
  - `*` is italic only at the edges of a word and never closes inside an open bracket. `*必須`,
    `名前*と分類*`, `* bắt buộc` and `*(PM Abc* JP, Q1)*` read as their authors meant them.
  - `> 100 件` and `>100` are comparisons: a number starts a line of a quote only once the quote is
    open. A quote holds paragraphs, headings and lists; no table and no quote inside it.
  - `<br>` is a line break anywhere; the editor saves it as `<br>` in a table cell and as a new
    line elsewhere. Shift-Enter in a cell now makes one.
  - The lines of a closed ``` block are shown and saved as written (a diagram has `<br/>` too).
  - On save, an italic the parser would not read back (inside a word) is dropped, never its words.
    Bold, italic, strikethrough and links now stay on `code`; they used to be lost on save.

Decided during execution:

- A node left out of the spec (`include: false`) is not a card; its ACs and questions go to the
  screen group.
- The header counts match what the reader can find: stale counts the block's stale and removed
  elements; a stale element with no place in the block (a section, `AC_CONTEXT`, an excluded node)
  is listed as a `stale` warning. Not rewritten counts the elements not rewritten plus the cards
  with unrewritten pieces, the same rule as the filter.
- A spec issue's sides always show their file location and link, even with `Nguồn` off (the pinned
  link is part of the issue).
- The reading export leaves shared-spec refs scrubbed in author text but shows source text, quotes
  and ack notes verbatim.
- The project row of the source page counts project parts only.
- The source page keeps its cheap counts (from `readingStatus`): elements whose source changed,
  sections, `AC_CONTEXT` and excluded nodes included, and source pieces not rewritten. They are
  labelled as such, with a note that the Đọc header counts cards, ACs and questions.
