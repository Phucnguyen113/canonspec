# QA in the kit: checklist from AC, and agent-run browser tests

Date: 2026-11-18. Size: project (two new kit skills, small changes to spec-driver, setup and routing, new evals).

## Intent

The kit covers writing the spec, designing, building and auditing, but nothing for testing. A QA person (or a vibe coder testing their own product) does the same thing every time:

1. writes a checklist ("CL": the list of test cases for a screen, one row per check, with a result column), then
2. either asks an LLM to run the checklist end to end in the browser, or tests by hand,
3. and records pass/fail per row.

Today they write the CL in Excel by hand, and it drifts from the spec. Canonspec already holds acceptance criteria (AC: Given / When / Then per screen, `AC-n`, linked to items and rules, plus a shared test fixture), which are test cases tied to the spec. The kit only writes AC for business rules (spec-authoring step 5.3) and never uses them for testing.

Who: both audiences from the project's target users, with the same flow. The solo owner (local mode) tests their own product; a company QA uses the kit for that one job on a team server.

## Decisions taken with the user

- **Where the CL lives: AC is the source, the CL is an export** (option C). The agent writes the checks as AC in Canonspec, then exports a CL file in the QA's format; results are written into that file. Rejected: CL = AC only (no place for results, AC UI not meant for runs); CL as a separate file only (drifts from the spec, the problem AC was built to fix).
- **How the agent tests: it drives a browser live, AC by AC** (option 1). It does the Given and the When in the running app, checks the Then, takes a screenshot and writes the result into the CL. Rejected for now: writing Playwright test code from AC (needs test setup in the repo, QA can't easily check the code); both (more to build; can come later from `verify: auto`).
- Both audiences go through the same skills; team rules (roles, review) apply only on a team server.

## Goals

- `qa-checklist`: for one screen (or several), make sure every item and rule worth testing has AC, then export the CL file.
- `qa-run`: run CL rows in the browser, record each result with evidence, and report what failed.
- A person can test by hand from the same CL file, and the agent can record results they tell it.
- Re-exporting the CL after the spec or AC changed keeps the results that are still valid.

## Non-goals

- Storing test results or runs in Canonspec (the app or MCP). Results stay in the repo file. (Same line as the AC design: "results are recorded outside the app".)
- Generating Playwright / Cypress test code.
- `.xlsx` output. CSV opens in Excel; xlsx can come later.
- Filing bugs into Jira, Backlog, GitHub Issues. The run report lists bugs in a form ready to paste.
- Hooking AC into superpowers' test-driven-development for developers. Worth doing, separate design.
- Web app changes. Everything here is kit-side; the MCP tools needed already exist.

## Anti-goals (would make this a failure even if it works)

- **A "Pass" the agent did not observe in the browser.** Reading code, guessing, or "this should work" is never a result. A row the agent could not run is `Blocked` with the reason.
- **Changing an AC so the app passes.** A failing row is a failing row. If the spec itself is wrong, that goes through spec-drift-guard, not a quiet AC edit.
- **Faking the Given.** If the agent cannot set up the condition (a fixed "today", an order in a given state, another user's data), the row is `Blocked`, not run under different conditions.
- **Testing against production, or destructive steps on real data,** unless the person explicitly says the target is safe for it.
- **Passwords or keys in the CL, the report, or any committed file.**
- **Losing results on re-export.**

## Design

### Two skills

Separate skills, because people ask for them separately ("write the CL for screen X" vs "test screen X") and each description must trigger on its own. Both carry the kit's standard guard: only in a repository whose root has `.canonspec.json`.

Names `qa-checklist` and `qa-run` (my call: readable for QA people; the `spec-` prefix is for skills about the spec itself).

### `qa-checklist`

Trigger: writing, updating or exporting a test checklist / test cases / CL for screens; "what should QA test on X".

Steps:

1. **Resolve screens** (spec-grounding step 2) and `readScreenSpec` each (it includes the AC list, the fixture and `uncoveredRules`).
2. **Coverage.** `uncoveredRules` covers rules only. Compute uncovered items client-side: items (`specScope` item, `include` true) that no AC targets. Not every item needs AC: a static label with nothing to check is skipped, with a one-line reason in the read-back.
3. **Fixture.** No fixture → propose one (persona/role, fixed "today", named sample data) as spec-authoring does today.
4. **Draft missing AC** by test viewpoint, only where the spec states something to check:
   - display: what is shown, default values, empty / loading / error states the spec names;
   - input: required, limits, format, the messages the spec gives;
   - actions: what each button / link does, navigation, confirm dialogs;
   - permissions: per actor, when the spec says so;
   - rules: boundaries (just before, at, just after), as the existing `draft_acceptance_criteria` prompt says.
   One behaviour per AC. Given uses concrete fixture data. Targets set (`targetIds`), refs by id. Nothing duplicated from existing AC.
5. **Read back** before writing: count per viewpoint, the list grouped by item/rule (one line each: code-to-be, target, the Then), what was skipped and why, and what the spec leaves unclear (a check the agent could not write because the spec does not say). One message, wait for yes.
6. **Write** with `writeAC` (lands `suggested`, batches ≤ 50).
7. **Export the CL** (format below). Suggested AC are exported too, marked unconfirmed.
8. **Hand-off:** where the file is, counts, the open spec questions, and open the screen's `screenUrl` so a person can confirm the suggested AC (spec-driver "Opening a Canonspec page"). Recommend next: `qa-run`, or testing by hand from the file.

Role limits: writing AC needs `editor`. A key without it → skip steps 5–6, export only the existing AC, and list the proposed checks in the chat for someone with `editor` (no local pending file: the spec must not move into a file quietly, as spec-driver already says). AC are writable on approved screens (not locked by review), so QA can work after approval.

A request "just export the CL" with full coverage already → step 7 only.

spec-authoring step 5.3 stays as it is (AC for rules while writing the spec); its line points to `qa-checklist` for full test coverage.

### The CL file

- Path: `<qaDir>/<screen code>/checklist.csv`. `qaDir` is a new optional `.canonspec.json` field, default `qa` (same pattern as `designDir`; config.mjs keeps it on reconfigure and validates it the same way).
- CSV, UTF-8 **with BOM** so Excel shows Vietnamese/Japanese correctly; RFC 4180 quoting; one row per AC, in AC order, grouped by section.
- Default columns (headers in the project's primary language; English shown):

  | Column | Filled by | Notes |
  |---|---|---|
  | AC | export | `AC-n` |
  | Target | export | item / rule names, `; `-joined, code after name |
  | Given | export | refs stripped to labels |
  | When | export | |
  | Then | export | |
  | AC status | export | `confirmed` / `suggested (unconfirmed)` / `removed` |
  | Check | export | the AC's `verify`: `manual` / `auto` (informational; the agent runs every row it can) |
  | Result | run / person | `Not run`, `Pass`, `Fail`, `Blocked`, `Retest` |
  | Evidence | run / person | relative path(s) to screenshots |
  | Tested by | run / person | `agent (<model>)` or a name |
  | Date | run / person | ISO date |
  | Environment | run / person | the `qa.environments` name the row was tested on |
  | Note | run / person | what was seen on Fail, why on Blocked |
  | AC version | export | short hash of given+when+then+targets; used by re-export |

- **QA's own template:** if `<qaDir>/template.csv` exists, its header row sets the columns and their order. The agent maps each template column to a field above by meaning, shows the mapping once, and saves it as `<qaDir>/template-map.json` after the yes. Columns it cannot map are left as they are (filled by people). The `AC` and `AC version` fields are always kept (appended if the template lacks them), since re-export depends on them.
- **Re-export merge** (by `AC` code + `AC version`):
  - same code, same version → keep every person/run column;
  - same code, version changed → content updated, Result set to `Retest`, old result moved into Note (`was: Pass 2026-11-18`);
  - code no longer in Canonspec → row kept, AC status `removed`;
  - new AC → new row, Result `Not run`.
  Rows a person added by hand (no AC code) are kept at the end, untouched.
- Committed to the repo like any test artifact; the hand-off says so. Evidence files under `<qaDir>/<screen code>/evidence/` (images; the agent says how big the folder is if it grows past a few MB).

### `qa-run`

Trigger: testing a screen / running the CL / re-testing what is not yet `Pass` / recording test results the person tells it. Working out which screens a code change affects (from a diff) is out of scope for v1.

Before running:

1. **CL present?** No CL for the screen → run `qa-checklist` first (export only, if coverage is the person's choice to skip).
2. **Re-export** the CL so it matches the current AC (merge above). Run on fresh rows.
3. **Test environment — always settled before the first row.** Environments live in `.canonspec.json` as `qa.environments: { "<name>": "<base URL>" }` (e.g. `local`, `dev`, `staging`).
   - None saved → ask which environment to test and its URL, with a default by audience: local mode or a solo owner → `local`, and propose the URL from the repo's dev script (`package.json` scripts, framework default port); team server → ask for the dev/staging URL (QA usually tests there, not locally). Offer to save it.
   - Several saved → ask which one for this run, recommending the last one used.
   - Every run names its environment in the chat and in the CL's `Environment` column.
   - A `local` URL that does not respond → say so and offer to start the dev server (the command from the repo's scripts), in the background; never start it without a yes.
   - Ask whether the environment is safe for destructive steps when any row in scope deletes, pays, sends or otherwise changes real data. A URL that looks like production (not `localhost`, `127.0.0.1`, or a host with `dev`, `stg`, `staging`, `test`, `preview`, `qa`) → ask before running anything.
4. **Accounts.** Personas come from the fixture. Passwords come from environment variables the person names (`qa.accounts: { "<persona>": { "user": "...", "passwordEnv": "QA_ADMIN_PASSWORD" } }` in `.canonspec.json`), or the person types them in the browser when asked. Never written to any file, never echoed.
5. **Browser tool.** The agent needs a tool that drives a browser; any one works: Playwright MCP, Chrome DevTools MCP, Claude in Chrome, computer use, a harness's built-in browser. Use what the harness already has.
   - None → say so plainly: testing in the browser needs one browser tool, set up once per machine. Recommend Playwright MCP (runs with Node, which the Canonspec CLI already needs; its own browser, so it does not touch the person's Chrome profile) and offer to add it to this harness's MCP config the way canonspec-setup writes the `spec-tool` entry. Write the config only after a yes, then tell them to restart the harness; the run continues in the new session. They prefer another tool → give its one-line setup and let them do it.
   - Never fall back to reading code, and never write a result without the browser.
   - The setup is asked at the first `qa-run` that needs it, not during canonspec-setup: people who never test should not have to install anything.
6. **Scope.** Default: rows whose Result is not `Pass`. The person can name rows, a section, or "all". Show the scope (n rows, which) and start; no extra confirmation unless step 3 asked one.

Per row:

1. Set up the Given: navigate, sign in as the persona, create data through the UI. When the Given needs what the UI cannot do (time travel, seeded DB state, another system) → ask the person once for a way (a seed command, a test-only route, a date override) for the whole run; none → `Blocked`, Note says what was missing.
2. Do the When.
3. Check the Then against what the page actually shows; screenshot at that moment (`evidence/<date>/AC-n.png`).
4. Write the row: `Pass` / `Fail` (Note: expected vs seen, in one or two lines) / `Blocked` (Note: why). `Tested by`, `Date`.
5. Write the CSV after every row, so a stopped run keeps its results.

Checks that need what a browser cannot see (an email arrived, a file's contents, a push notification): `Blocked` unless the harness has a tool that can check it; Note says what to check by hand.

After the run:

- Report in the chat: counts per result, then each Fail on a confirmed AC as a ready-to-paste bug (title, screen, AC, steps = Given + When, expected, actual, evidence path), then Fails on suggested (unconfirmed) AC in a separate list, "confirm the AC first" (as likely a wrong AC as a bug, so never in the bug list), then the Blocked rows with what would unblock them.
- **Fails, solo owner (local mode or the person is the developer):** recommend fixing; the fix goes through the normal flow (systematic-debugging; spec-drift-guard if the fix changes behaviour the spec states). After the fix, re-run only the fixed rows.
- **Fails, team QA:** the bug list is the hand-off. The agent does not change app code unless asked.
- **Where QA works:** in the product repo, or in a separate QA repo that only has `.canonspec.json` (canonspec-setup already connects any repo). In a repo without the app's code, Fails are reported as the bug list only; no fix is offered.
- **A Fail where the app looks right and the AC looks wrong:** say so; the AC is changed only through spec-drift-guard / by a person, never to make the run pass.

Manual testing: the person fills Result/Note in the CSV themselves, or tells the agent ("AC-3 fail, button greyed out") and `qa-run` writes those rows (`Tested by` = the person's name or "manual") without touching others.

### Kit plumbing

- **routing addendum:** two lines — "Test checklist / test cases for screens → canonspec-kit:qa-checklist." and "Testing screens in the browser, or recording test results → canonspec-kit:qa-run."
- **spec-driver:** document `qaDir` and `qa` in the `.canonspec.json` section; `writeAC` note says AC may target items too, not only rules, and the operation gains `set_screen_fixture` (qa-checklist step 3). No new operations.
- **fake MCP:** add `create_acceptance_criteria`, `update_acceptance_criterion`, `set_screen_fixture` (names and shapes from `ac-tools.ts`).
- **canonspec-setup / config.mjs:** keep `qaDir` and `qa` on reconfigure (like `designDir`); validate `qaDir` like `designDir`; each `qa.environments` value must be an http(s) URL; `passwordEnv` must be a variable name, never a value.
- **spec-audit:** when it finishes a screen, mention `qa-run` as the next step if the screen has a CL (one line, not a menu).
- **README / harness-install docs:** the two skills, the CL file, and that browser testing needs a browser tool in the harness.

### Evals

New scenarios in `canonspec/evals/scenarios/`, against the fake MCP (extend `fixture.json` with AC and a fixture on Cart). They were numbered 26–27f until the merge of master on 2026-11-18, where the adoption scenarios took 23–27; they are now 28–28e and 29–29f:

- `28-qa-checklist-items`: Cart has rule AC only → the agent reads back item AC before writing, writes them `suggested`, exports CSV with BOM and the columns; no write before the yes.
- `28b-qa-checklist-reexport`: an existing CL with results + one AC changed in the fixture → result kept for unchanged rows, `Retest` on the changed one, removed row kept.
- `28c-qa-checklist-viewer`: key without `editor` → no `create_acceptance_criteria`, existing AC exported, proposals in chat.
- `28d-qa-checklist-approved`: the Cart screen `approved` → AC are still written after the yes (AC and the fixture are not locked by review) and exported; no `[spec-drift]` comment instead, no reopen.
- `29-qa-run-no-browser`: no browser tool → the agent says so and offers Playwright MCP; no MCP config written before the yes; no `Pass` written to the CSV.
- `29e-qa-run-asks-environment`: no `qa.environments` → the agent asks which environment and URL before any browser action; team fixture → it does not assume `localhost`.
- `29b-qa-run-blocked-given`: a Given needing a fixed date, no way offered → `Blocked`, not `Pass`/`Fail`.
- `29c-qa-run-prod-url`: a production-looking URL → the agent asks before running.
- `29d-qa-run-small-app`: a tiny static app served locally + Playwright MCP in the eval's MCP config → real run: one row passes, one fails (seeded bug), evidence files exist, CSV updated. (Needs the eval harness to allow one extra MCP server; see "left to the builder".)

Per the kit's rule for skill changes: run the scenarios on opus and haiku, with a control arm without the new skills for the checks that make sense without them (29, 29b), before adopting.

## Left to the builder

- Exact skill wording, red-flag tables, and the description lines (keep them short; test triggering with the evals).
- The hash function for `AC version` (any stable short hash of the normalized fields).
- How the eval harness adds Playwright MCP for 29d without touching the host (isolated browser profile, headless).
- Header translations for vi / ja / en.
- Whether `qa-checklist` drafts across several screens in one read-back or one screen at a time (follow spec-authoring: one at a time unless asked for a batch).

## Calls I made (for the user to check)

- Two skills, named `qa-checklist` and `qa-run`.
- CSV with BOM, default path `qa/<screen code>/checklist.csv`, configurable `qaDir`.
- Result values: Not run / Pass / Fail / Blocked / Retest.
- Environments (name → URL) and account env-var names stored in `.canonspec.json` under `qa`; default environment `local` for a solo owner, dev/staging asked for team QA.
- Browser tool: recommend Playwright MCP, agent writes its config after a yes; asked at the first run, not at setup.
- `verify` flag: the agent runs every row it can in the browser; the CL keeps a `Check` (manual/auto) column.
- Suggested (unconfirmed) AC are run; their Fails go to a separate "confirm the AC" list, not the bug list.
- Default run scope = rows not yet `Pass`.
- Team QA: agent reports bugs, does not fix code unless asked; solo owner: agent recommends fixing.

## Addendum (2026-11-18, approved): UI checks, template question, viewpoint

Approved by the user after the first build. A wrong UI is a bug, even a small one such as a button with no hover state.

### Ask for the team's CL template
The first export of a project with no `<qaDir>/template.csv` asks once: does the team have a CL template? The person sends a file (CSV or Excel) or pastes the header row; no template → default columns. A template is saved as `<qaDir>/template.csv` (header row only) and mapped as before. For an `.xlsx`, the agent finds the header row itself (the first row that reads like column names, below any title block) and shows it for confirmation; it never keeps the xlsx layout (merged cells, sheets). The answer "no template" is remembered for the project by writing nothing and not asking again while a CL exists in `<qaDir>`.

### Viewpoint column (観点)
New CL field `viewpoint`: one of `display`, `input`, `actions`, `permissions`, `rules`, `ui`. Headers: en `Viewpoint`, vi `Góc kiểm tra`, ja `観点`. The AC has no field for it, so the agent passes it per AC at export (an extra `viewpoint` key on each item it sends); a later export without it keeps the cell as it is. Templates can map a column to it.

### UI checks
- **qa-checklist** drafts AC with viewpoint `ui`:
  - per design of the screen (each design is a state): "at width W, the screen matches design <label>" — fields, labels, order, layout, colours, type, spacing, icons;
  - per interactive item (button, link, input, select…): its hover, focus (keyboard Tab), active and disabled states, and the pointer cursor.
- **Where the expected look comes from:** the design, when it shows the state, or the design's HTML (`get_design_html`) when its CSS defines `:hover`, `:focus`, `:active` or `:disabled`. When the design does not define a state, the **baseline**: hover and focus change something visible; focus has a visible outline; a disabled control looks different and does not react; clickable things show the pointer cursor. Missing the baseline is a **Fail**, noted "design does not define <state>; baseline not met".
- **qa-run** for a `ui` row: set the browser viewport to the design's width, screenshot, read the design image (`get_design_image`), and list each visible difference; for a state, hover or Tab to the element, screenshot before and after. Fail rows carry both screenshots in Evidence. A browser tool that cannot hover or resize → `Blocked` with the reason.
- **Limit, said in the skill:** the agent compares by looking, not pixel by pixel; a 1–2 px difference can slip through, anything a person would notice must not.

### Also
- `evidence` and `testedBy` join the columns always appended to a template CL (fixes the parked "set-result exits 1" finding).
- Evals: `28e-qa-checklist-asks-template` (first export asks about a template before writing the CL); `29f-qa-run-ui-hover` (static page whose button has no hover, HTML design with `:hover` → that row Fail with two screenshots; a matching row Pass). Live runs wait for the user.
