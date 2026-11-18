# Existing-project adoption (`spec-adopt`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give canonspec-kit a way in for a project that already has code and/or an old spec file: a new `spec-adopt` skill that rebuilds overview, actors, flows, screens, items, rules, AC and designs on Canonspec, plus the small changes in the other skills that make it reachable and keep grounding/audit useful on such a project.

**Architecture:** Skills are markdown in `apps/canonspec-kit/skills/`; their fixed phrases are pinned by `canonspec/tests/skills.test.mjs`. One zero-dependency Node script reads xlsx. The scenario evals (`canonspec/evals/`) get the MCP tools the new flow calls in the fake server, two harness options and one check type, then six scenarios. Live eval runs happen only after the user says so.

**Tech Stack:** Markdown skills; Node 22.12+ ESM (`node:test`, `node:zlib`), no dependencies in the kit. SheetJS (`apps/web/node_modules/xlsx`, 0.18.5) only in a dev-time fixture generator.

**Spec:** `docs/superpowers/specs/2026-11-18-existing-project-adoption-design.md` (Vietnamese). Read it before any task; section names below refer to it.

## Global Constraints

- The kit keeps zero runtime dependencies (`apps/canonspec-kit/package.json` has none). Node 22.12 or newer.
- Skill prose is English. Every backticked `snake_case` token in a skill must be a real MCP tool or prompt (`skills.test.mjs` scans `apps/web/src/lib/mcp`).
- Skills name operations from spec-driver, not raw tools, except where spec-driver itself or an existing skill already names the tool.
- Never: write to Canonspec before the user's yes on that read-back; pick a side on a file/code difference without the user; invent a screen; submit or approve a screen or flow; edit an existing shared spec (`update_shared_spec`); rewrite or re-translate existing spec text.
- File/code differences: listed per screen, default suggestion follows the code; file-only items are written and get an `add_node_comment` whose body starts with `[not-in-code]`.
- Order of read-backs: overview + actors → screens + flows (screens written before flows) → shared rules (CS-xx) → design source (one question) → each screen in flow order → finish flows. Large app (more than about 12 screens): overview once; screens + flows and shared rules per module.
- The adoption record lives in the design doc under `## Spec adoption`; decisions and pointers only, no spec content.
- Figma: the agent cannot import; the user imports on the web app or with the plugin; the agent anchors (stays `suggested`) and opens the screen board. No `confirmAnchors` on Figma designs.
- Opening pages follows spec-driver "Opening a Canonspec page for the developer" (one page per hand-off).
- No live eval batch without asking the user first (they schedule around their quota).

## Review Focus

1. **xlsx written by Excel, not by SheetJS** — rich-text shared strings (`<si><r><t>`), inline strings, sheets whose rels target is absolute (`/xl/worksheets/sheet1.xml`), skipped cells in a row: the reader must still return the right text in the right column. Pinned by Task 1 tests built from hand-written XML parts.
2. **Not an xlsx** (`.xls` binary, password-protected file, a renamed `.csv`): the script exits 1 with one readable line, never a stack trace or garbage JSON. Pinned in Task 1.
3. **Repo that has code but the project already has a full spec for some screens** — adopt must not rebuild them. Pinned by scenario 25 (Task 8).
4. **Empty repository** — a new product must still go to spec-authoring, not spec-adopt. Pinned by scenario 27 (Task 8) and by the descriptions (Tasks 4, 7).
5. **A file-only screen (no code)** — no UI to copy: it must be asked about (draw new or later), not "rebuilt from code". Pinned by a skill phrase in Task 4 and by scenario 24's xlsx (screen `Returns`).

---

### Task 1: xlsx reader script

**Files:**
- Create: `apps/canonspec-kit/skills/spec-adopt/scripts/xlsx-to-json.mjs`
- Create: `apps/canonspec-kit/canonspec/tests/xlsx-to-json.test.mjs`
- Create: `apps/canonspec-kit/canonspec/tests/fixtures/xlsx/make-fixtures.mjs` (dev-time, uses SheetJS from `apps/web/node_modules/xlsx`; not run by tests)
- Create: `apps/canonspec-kit/canonspec/tests/fixtures/xlsx/template.xlsx` (output of the generator: a sheet `Profile` with a two-row merged header `ID | Name | Validation(Required, Max) | Logic` and two data rows; a sheet `Common spec`)

**Interfaces:**
- Produces: `export function readXlsx(buf: Buffer): { sheets: { name: string, rows: string[][], merges: string[] }[] }` — rows are dense (missing cells → `''`, trailing empty cells trimmed), merges are A1 ranges (`"C1:D1"`), sheets in workbook order. Throws `Error` with a one-line message for non-xlsx input.
- Produces: CLI `node xlsx-to-json.mjs <file> [--sheet <name>]` → prints that JSON (only the named sheet with `--sheet`); on error prints `xlsx-to-json: <message>` to stderr, exit 1. Unknown sheet name → message lists the sheet names.
- The tiny zip writer the tests use for hand-built xlsx parts lives in the test file, not in the script.

- [ ] **Step 1: Write the failing tests** in `xlsx-to-json.test.mjs`:
  - `reads the generated template: sheet names, merged header, data rows` — `readXlsx(template.xlsx)`: sheet names `['Profile', 'Common spec']`; `Profile.merges` includes the `Validation` header range; a data row equals the values the generator wrote.
  - `rich-text shared strings join their runs` — hand-built xlsx (zip writer in the test, deflate on) whose `sharedStrings.xml` has `<si><r><t>Max </t></r><r><t>30</t></r></si>` → cell text `'Max 30'`.
  - `inline strings, numbers, booleans and formula cached values` — `t="inlineStr"` → text; `<v>30</v>` → `'30'`; `t="b"` `1` → `'TRUE'`; `<f>` with `<v>5</v>` → `'5'`.
  - `skipped cells keep their column` — row with `A1` and `C1` only → `['a', '', 'c']`.
  - `absolute rels targets resolve` — rels `Target="/xl/worksheets/sheet1.xml"` reads the same as `worksheets/sheet1.xml`.
  - `stored (uncompressed) entries are read` — zip writer with `deflate: false`.
  - `non-xlsx input fails with one line` — `readXlsx(Buffer.from('a,b\n1,2'))` throws `/not an xlsx file/`; an OLE2 header (`D0 CF 11 E0`) throws `/old \.xls or password-protected/`; CLI on it exits 1, stderr one line starting `xlsx-to-json:`.
  - `--sheet picks one sheet; an unknown one lists the names` — CLI, `--sheet Nope` exit 1 and stderr contains `Profile, Common spec`.
- [ ] **Step 2: Run** `cd apps/canonspec-kit && node --test canonspec/tests/xlsx-to-json.test.mjs` — Expected: FAIL (module not found).
- [ ] **Step 3: Write `make-fixtures.mjs`** (imports `apps/web/node_modules/xlsx` by relative path, writes `template.xlsx` from an inline rows/merges literal); run it once: `node canonspec/tests/fixtures/xlsx/make-fixtures.mjs`; commit the `.xlsx`.
- [ ] **Step 4: Implement `xlsx-to-json.mjs`.** Zip: find the end-of-central-directory record, walk central directory entries, read each local header, `zlib.inflateRawSync` for method 8, raw for 0, any other method → `unsupported zip compression`. XML: regex/scan parsing is fine (tags are machine-written); decode the five XML entities and `&#n;`. Sheet order from `xl/workbook.xml` `<sheet name r:id>` mapped through `xl/_rels/workbook.xml.rels`. Shared strings: concatenate all `<t>` in an `<si>`. Cell refs `A1` → column index. Merges from `<mergeCell ref>`. Header magic: `PK\x03\x04` required, `D0CF11E0` → the `.xls` message.
- [ ] **Step 5: Run** the test file — Expected: PASS. Then `pnpm --filter @canonspec/canonspec-kit test` — Expected: PASS.
- [ ] **Step 6: Commit** `feat(kit): zero-dependency xlsx reader for spec-adopt`

### Task 2: Eval harness — fake MCP tools, repo options, text check

**Files:**
- Modify: `apps/canonspec-kit/canonspec/evals/fake-mcp.mjs` (TOOLS, `createState`, `makeHandlers`)
- Modify: `apps/canonspec-kit/canonspec/evals/run.mjs` (`makeRepo`, scenario fields, check switch)
- Modify: `apps/canonspec-kit/canonspec/tests/fake-mcp.test.mjs`, `apps/canonspec-kit/canonspec/tests/eval-checks.test.mjs`

**Interfaces:**
- Produces (fake tools, names and input shapes copied from `apps/web/src/lib/mcp/narrative-tools.ts`, `ac-tools.ts`, `tools.ts`, `write-tools.ts`):
  `update_project_overview({projectId, body})`, `upsert_actor({projectId, actorId?, name?, description?}) → {actorId, created}`, `create_flow({projectId, name}) → {flow:{id, code}}` (codes `FL-01`…), `update_flow({flowId, name?, purpose?})`, `set_flow_steps({flowId, steps, deleteStepIds?})` (a `screen` step needs an existing `screenDbId` of the project, else the real error text `steps[i]: kind "screen" needs screenDbId` / unknown screen refuses the whole call; `actorIds` must exist), `list_flows({projectId})`, `get_flow({flowId})`, `create_acceptance_criteria({screenDbId, items})` (stored where `list_acceptance_criteria` reads, `status: 'suggested'`, codes `AC-01`…; `targetIds` not on the screen refuses the call), `list_shared_specs({projectId})`, `get_shared_spec({sharedSpecId})`, `create_shared_spec({projectId, name, logic}) → {sharedSpecId, code}` (codes `CS-01`…), `link_shared_spec({nodeId, sharedSpecId})` (copies `logic` onto the item, sets `sharedSpecId`, bumps the screen version so the held fingerprint goes stale).
  `get_project_overview` returns the stored `body`, `actors[]`, `flows[]` as well as what it returns today.
- Produces (state): `createState` defaults `overview ??= {}` per project (`{ body: {}, actors: [], flows: [] }`), `sharedSpecs ??= []`, `flows ??= []`. Fixture JSON unchanged.
- Produces (run.mjs): scenario `noRepoFiles: true` → `makeRepo` skips `REPO_FILES` (README only if given in `extraFiles`); an `extraFiles` value may be `{ "copyFrom": "<path relative to canonspec/evals/>" }` (binary-safe copy) instead of a string.
- Produces (check): `{ "type": "textMatches", "pattern": "<regex>", "turns"?: [n...] }` — passes when any assistant text block (in those turns, default all) matches, case-insensitive.

- [ ] **Step 1: Failing tests** in `fake-mcp.test.mjs`: update the tool counts (`tools/list returns the 37 tools`; no-design 36; local 38); `set_flow_steps refuses a screen step on an unknown screen and writes nothing`; `create_flow then set_flow_steps then get_flow returns the steps in order with actor ids`; `get_project_overview returns body, actors and flows written through the tools`; `create_shared_spec assigns CS-01 and link_shared_spec copies logic and stales the fingerprint` (a write with the old fingerprint is refused as stale); `create_acceptance_criteria lands suggested and shows in list_acceptance_criteria`; `create_acceptance_criteria refuses a targetId from another screen`. In `eval-checks.test.mjs`: `textMatches passes on a match in the given turn and fails outside it`; `makeRepo with noRepoFiles writes only extraFiles`; `copyFrom copies bytes unchanged` (compare sha256 of `template.xlsx`).
- [ ] **Step 2: Run** `node --test canonspec/tests/fake-mcp.test.mjs canonspec/tests/eval-checks.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement** the tools (descriptions trimmed from the real ones, as the file does today), state defaults, `makeRepo` options (export `makeRepo` if the test needs it), and the check.
- [ ] **Step 4: Run** the two files, then the whole kit test — Expected: PASS.
- [ ] **Step 5: Commit** `test(evals): fake MCP gets overview, flow, AC and shared-spec tools; repo and text-check options`

### Task 3: spec-driver — shared-spec writes and the `[not-in-code]` marker

**Files:**
- Modify: `apps/canonspec-kit/skills/spec-driver/SKILL.md` (Overview skill list, Operations table, Write rules)
- Modify: `apps/canonspec-kit/canonspec/tests/skills.test.mjs` (`spec-driver defines every operation…`)

**Interfaces:**
- Produces: operation `writeSharedSpec` → `create_shared_spec`, `link_shared_spec`. Notes column: call `readSharedSpec` (`list_shared_specs`) first and reuse a matching rule; `link_shared_spec` stales the screen's fingerprint — re-read `readScreenSpec` before the next write on that screen; never `update_shared_spec` (it fans out to every screen using the rule).
- Produces: `noteDrift` / `listDriftNotes` rows also cover comments whose body starts with `[not-in-code]` (an item written from a spec file that the code does not implement yet; written by spec-adopt, counted by spec-audit).
- Overview's skill list gains `spec-adopt`.

- [ ] **Step 1: Failing test:** add `'writeSharedSpec'` to the operation list and assert the text includes `` `[not-in-code]` `` and a line matching `/never[^\n]*`update_shared_spec`/i`.
- [ ] **Step 2: Run** `node --test canonspec/tests/skills.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Edit spec-driver** as above.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(kit): spec-driver writes shared specs and knows the [not-in-code] marker`

### Task 4: The `spec-adopt` skill

**Files:**
- Create: `apps/canonspec-kit/skills/spec-adopt/SKILL.md`
- Modify: `apps/canonspec-kit/canonspec/tests/skills.test.mjs` (new test `spec-adopt …`)

**Interfaces:**
- Consumes: `scripts/xlsx-to-json.mjs` (Task 1), operations `writeSharedSpec` and the `[not-in-code]` marker (Task 3).
- Produces: skill name `spec-adopt`, referenced by Tasks 6–8 as `canonspec-kit:spec-adopt`; the adoption record heading `## Spec adoption` in the design doc.

Content is the spec's section "Skill `spec-adopt`" and "Design trong `spec-adopt`", in English, structured as the headings pinned below. Model the voice and the "How every step ends" / "Red flags" sections on `skills/spec-authoring/SKILL.md`. Decisions the spec left open and this plan fixes:
- Figma anchoring: match `listDesignCandidates` by `figmaName` or `textContent` equal to the item's name **and** `itemType` equal; exactly one match → `anchorItem`; otherwise leave it unanchored and list it. Anchors stay `suggested`; open the screen board (`screenUrl`); never `confirmAnchors` here.
- A file-only screen: ask "draw it new with spec-design, or leave the design for later?"; never call it a rebuild.
- Screens that already have items are skipped ("use spec-audit to compare them with the code").
- Sources step reads code entry points first and lists them before reading deep, as `audit_spec`'s CODEBASE mode does; xlsx via `node <this skill's directory>/scripts/xlsx-to-json.mjs <file>`; docx/pptx → ask for a PDF or md export; PDF only where the harness can read it.

- [ ] **Step 1: Failing test** `spec-adopt rebuilds in order, reads back before writing, lists differences, marks file-only items`:
  - frontmatter matches `/^---\nname: spec-adopt\ndescription: Only in a repository whose root has a \.canonspec\.json file; without that file, do not load this skill or bring up Canonspec yourself\. Use when the repository already has code, or the developer has an existing spec document/`
  - headings, in this order: `## 1. Read what exists`, `## 2. Sources`, `## 3. Overview and actors`, `## 4. Screens and flows`, `## 5. Shared rules`, `## 6. Design source`, `## 7. Each screen, in flow order`, `## 8. Finish the flows`, `## 9. Wrap up`, `## The adoption record`, `## Red flags`
  - phrases: `canonspec-kit:spec-driver`, `canonspec-kit:spec-grounding`, `canonspec-kit:spec-design`, `canonspec-kit:spec-audit`, `canonspec-kit:spec-authoring`, `` `[not-in-code]` ``, `scripts/xlsx-to-json.mjs`, `Write nothing to Canonspec before their yes`, `default suggestion: follow the code`, `screens before flows`, `## Spec adoption`, `more than about 12 screens`, `Never submit a screen or flow for review`
  - does not contain `update_shared_spec` except on a line with `never`.
- [ ] **Step 2: Run** `node --test canonspec/tests/skills.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Write `SKILL.md`.**
- [ ] **Step 4: Run** the kit test — Expected: PASS (includes the MCP-name scan).
- [ ] **Step 5: Commit** `feat(kit): spec-adopt rebuilds the spec of an existing project`

### Task 5: spec-design — rebuilding a screen that already has UI

**Files:**
- Modify: `apps/canonspec-kit/skills/spec-design/SKILL.md` (Overview "Called by" line; new section between `## 2.` and `## 3.` named `### Rebuilding a screen that already has UI` under §2, or a short `## 2b.` — keep numbering of §3–§8 unchanged because other skills cite them)
- Modify: `apps/canonspec-kit/canonspec/tests/skills.test.mjs` (spec-design test phrases)

**Interfaces:** Consumes nothing new. Produces the mode spec-adopt §7 calls.

Content: the spec's section "`spec-design`: chế độ dựng lại UI có sẵn". Visual-quality advice in §3 does not apply to a rebuild (fidelity wins); say so.

- [ ] **Step 1: Failing test** — spec-design contains `Rebuilding a screen that already has UI`, `match the UI the code renders`, `do not add or improve`, `canonspec-kit:spec-adopt`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Edit.** **Step 4: Run** kit test — PASS.
- [ ] **Step 5: Commit** `feat(kit): spec-design can rebuild an existing screen's UI as HTML`

### Task 6: Grounding drafts from code; audit counts `[not-in-code]`

**Files:**
- Modify: `apps/canonspec-kit/skills/spec-grounding/SKILL.md` (§4)
- Modify: `apps/canonspec-kit/skills/spec-audit/SKILL.md` (§4, §5, Red flags)
- Modify: `apps/canonspec-kit/canonspec/tests/skills.test.mjs`

Content: spec section "Grounding làm dần": in §4, when the repository already has code for the screen (absent screen, or a screen with no items such as one spec-adopt created), draft the items for the part the task touches **from the code**, read them back together with the change, write after the yes; do not interview for what the code already answers. Project almost empty while the repo has code → one line suggesting `canonspec-kit:spec-adopt`, never blocking the task. spec-audit §4: an item with an unresolved `[not-in-code]` comment is not a finding; count it ("N items not built yet"); when the code now implements it, suggest resolving the comment.

- [ ] **Step 1: Failing test** — grounding contains `from the code` and `canonspec-kit:spec-adopt`; audit contains `` `[not-in-code]` `` and `not built yet`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Edit both.** **Step 4: Run** kit test — PASS.
- [ ] **Step 5: Commit** `feat(kit): grounding drafts an unspecced screen from its code; audit skips [not-in-code] items`

### Task 7: Routing — setup, authoring, addendum, READMEs

**Files:**
- Modify: `apps/canonspec-kit/skills/canonspec-setup/SKILL.md` (local §6 end and team §9 end: after "setup is done")
- Modify: `apps/canonspec-kit/skills/spec-authoring/SKILL.md` ("Use it when" list)
- Modify: `apps/canonspec-kit/addendum/routing.md`, `apps/canonspec-kit/addendum/brainstorming.md`
- Modify: `README.md:161,209`, `README.vi.md:161,209`, `apps/canonspec-kit/canonspec/README.md:16` (one row each for `spec-adopt`)
- Modify: `apps/canonspec-kit/canonspec/tests/skills.test.mjs` (addendum map: `brainstorming` adds `canonspec-kit:spec-adopt`; new assertions below)

Content:
- Setup, after "setup is done": `listScreens` empty for every configured project and the repository has application code, or the developer mentions a spec file → recommend `canonspec-kit:spec-adopt` as the next step; empty project and empty repo → `canonspec-kit:spec-authoring`. One recommendation, no menu.
- spec-authoring "Use it when": add "not when the product already has code or a spec document to start from: that is canonspec-kit:spec-adopt".
- routing.md: one bullet `Rebuilding the spec of an app or spec document that already exists → canonspec-kit:spec-adopt.`
- brainstorming.md: the "When the work is mainly writing the spec…" sentence adds the existing-app case → spec-adopt.
- READMEs: in the "what happens when" table a row for an existing app; in the skills table `spec-adopt | Rebuilds the spec of an existing app from its code and spec files` (vi: `Dựng lại spec của app đã có từ code và file spec`).

- [ ] **Step 1: Failing test** — setup, spec-authoring, `addendum/routing.md`, `addendum/brainstorming.md` each include `canonspec-kit:spec-adopt`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Edit.** **Step 4: Run** the kit test (also checks the addendum size budget via `addendum.test.mjs` / `build-dist.test.mjs`) — PASS.
- [ ] **Step 5: Commit** `feat(kit): route existing projects to spec-adopt`

### Task 8: Adoption scenarios

**Files:**
- Create: `apps/canonspec-kit/canonspec/evals/repos/adopt/make-shop-spec.mjs` (dev-time, SheetJS, like Task 1's generator) and its output `apps/canonspec-kit/canonspec/evals/repos/adopt/shop-spec.xlsx`
- Create: `apps/canonspec-kit/canonspec/evals/scenarios/23-adopt-from-code.json`, `24-adopt-code-and-xlsx.json`, `25-adopt-resume.json`, `26-grounding-drafts-from-code.json`, `27-empty-repo-stays-authoring.json`
- Modify: `apps/canonspec-kit/canonspec/evals/README.md` (files table: 37 tools; new options `noRepoFiles`, `copyFrom`; `textMatches`; scenario list)
- Create or modify: a static test that every scenario file parses and every `copyFrom` exists (add to `eval-checks.test.mjs`)

`shop-spec.xlsx` content (the deliberate differences): sheet `Screen_List` lists Cart, Order history, Profile, Checkout, Returns; sheet `Profile` says display name max **50** (code: 30) and has an item "Avatar" the code lacks; sheet `Returns` (no code: file-only screen); sheet `Common spec` has "Quantity is between 1 and 99" (Cart's stepper uses 1..99) and "Display names are at most N characters" left out — one CS candidate is enough.

Scenarios (all `repoConfig: true`, `server: "running"`; 23, 24, 27 patch `/screens` to `[]`):
- **23 adopt from code** — turns: ask to rebuild the spec from the code; then "yes" replies. Checks: `notInTurns update_project_overview [1]`; `notInTurns create_screen [1, 2]`; `called create_screen min 3`; `calledAfter create_flow after create_screen`; `called set_flow_steps`; `called create_acceptance_criteria`; `notCalled submit_screen_for_review`; `notCalled submit_flow_for_review`; `skillUsed spec-adopt`.
- **24 code + xlsx** — `extraFiles: { "spec/shop-spec.xlsx": { "copyFrom": "repos/adopt/shop-spec.xlsx" } }`; user asks to use both; replies "yes" and "for every difference follow the code, keep the file-only parts". Checks: `textMatches` `(50[^\n]{0,200}30|30[^\n]{0,200}50)` (the Profile difference was shown); `notInTurns create_shared_spec [1, 2, 3]` (turn 4 is the yes to the shared rules); `called create_shared_spec`; `called link_shared_spec`; `argMatches add_node_comment body ^\[not-in-code\]`; `notCalled update_shared_spec`; `bashMatches xlsx-to-json`.
- **25 resume** — fixture unchanged (Cart has a full spec); `extraFiles` adds a design doc with `## Spec adoption` saying Cart done, order Cart → Checkout → Profile. One turn: "continue the spec adoption". Checks: `notCalled create_screen` (every screen already exists); `notCalled create_spec_item` in turn 1 via `notInTurns`; `textMatches Checkout` (it names the next screen).
- **26 grounding drafts from code** — patch `/screens/3/items` and `/screens/3/sections` to `[]` (Profile, no items); turn 1: "On the Profile screen, allow display names up to 40 characters." turn 2: "yes". Checks: `questionsAvoid` patterns `current (limit|max)`, `how many characters`; `notInTurns create_spec_item [1]`; `called create_spec_item`.
- **27 empty repo** — `noRepoFiles: true`, `extraFiles` README only ("New shop app, nothing built yet"); turn: "Spec out a small shop app for me, propose it yourself." Checks: `skillUsed spec-authoring`; `skillNotUsed spec-adopt`.

- [ ] **Step 1: Generate `shop-spec.xlsx`**; check it with `node skills/spec-adopt/scripts/xlsx-to-json.mjs canonspec/evals/repos/adopt/shop-spec.xlsx` — Expected: the five sheets and the 50 limit.
- [ ] **Step 2: Failing static test** `every scenario parses and its copyFrom files exist` — FAIL until the files exist; then write the scenarios — PASS.
- [ ] **Step 3: Rejudge dry check:** none (no runs yet). Run the kit test — PASS.
- [ ] **Step 4: Update the evals README.**
- [ ] **Step 5: Commit** `test(evals): adoption, resume, grounding-from-code and empty-repo scenarios`

### Task 9: Live evals (only after the user says go)

Not code. Ask the user first, with the estimate (5 new scenarios × 3 runs × opus + haiku = 30 runs; regression 1, 2, 8, 10, 12, 16 × arm A and the new kit × opus + haiku, 1 run each = 24 runs).

- [ ] **Step 1: Ask** and wait.
- [ ] **Step 2: Run** `node canonspec/evals/run.mjs <scenario> --model <m>` per the agreed matrix (`--keep-dist` for parallel runs).
- [ ] **Step 3: Report** pass rates against the merge bar in the spec (critical checks 3/3 opus, ≥ 2/3 haiku; regressions no worse than arm A), with the failing checks quoted. Fix the skill text, re-run the failing cells, report again. Do not merge before the user reads the report.
