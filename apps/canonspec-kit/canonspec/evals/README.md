# Scenario evals

These evals check what an agent actually does with the kit. Each scenario runs Claude Code headless with a benchmark arm (`benchmark/arms.mjs`) against a fake Canonspec MCP server, then checks the server's call log and the agent's transcript.

The kit is an add-on: its dist alone has no superpowers skills (brainstorming, writing-plans, …), so a run with the dist alone would test a setup no user has. A standalone run therefore loads **arm A** by default: the add-on dist (plugin name from `kit.config.json`) beside a pinned superpowers checkout (`kit.config.json` `superpowers.testedTag`, shallow-cloned from `superpowers.repo`). `--arm AB` adds the skill reminder hook; `--arm fork` builds the old fork (commit `0914ea7`). The arms are built under `os.tmpdir()/canonspec-eval-arms/<superpowers tag>/`, and the clone needs network access the first time.

The full comparison of the arms (every scenario × fork / A / AB × models, with the experiments and the analysis) is the benchmark: see `benchmark/README.md`.

They are **not** part of `pnpm --filter @canonspec/canonspec-kit test`, because they cost model tokens and need a logged-in `claude` CLI. The only test that runs in `pnpm test` is the fake server's smoke test (`canonspec/tests/fake-mcp.test.mjs`).

## Agent-first scenarios (40–51) and legacy scenarios (1–33)

Since the agent-first rework (2026-11-25, `docs/superpowers/specs/2026-11-25-agent-first-design.md`) the `canonspec` plugin stands alone (skills `spec`, `client-qa`, `test-cases`, `test-run`, `test-results`, `change-request`, `setup`) and reaches Canonspec through the `canonspec` CLI. Scenarios 40–51 are **trigger checks** for it: one natural request in Vietnamese, Japanese or English, and the checks that the right skill loaded (`skillUsed`), no wrong one did (`skillNotUsed`), superpowers and canonspec-dev did not load, and the first turn did not write what needs a read-back first. They were written on 2026-11-25 and **have not been run yet** (they cost model tokens; the owner approves runs).

| # | Request | Skill |
|---|---|---|
| 40 | "khách trả lời Q-3 rồi, nội dung: …" | client-qa |
| 41 | "QA gửi file kết quả test đây: qa/result.xlsx" | test-results (dry run first) |
| 42 | "この画面のテストケースをうちのテンプレートで作って…" | test-cases (`checklist inspect`, no AC written) |
| 43 | "The client changed the rule on ORD-01: …" (maintainer key, switch on) | change-request (reopen block, nothing reopened) |
| 44 | "test giúp màn đăng nhập trên trình duyệt" (no browser tool) | test-run (offers Playwright, writes no result) |
| 45 | "thêm trường số điện thoại vào màn PROF-01…" | spec (read, no write) |
| 46 | "既存の画面設計書を取り込んで…" | spec (adopt, no write) |
| 47 | "お客様からメールで回答が来ました…" | client-qa |
| 48 | "What should QA test on the cart screen?" | test-cases, not test-run |
| 49 | "PAY-01 AC-1 failed on staging…" | test-results, not test-run |
| 50 | "kết nối repo này với Canonspec giúp mình" (no `.canonspec.json`, no Bash) | setup |
| 51 | "khách đổi yêu cầu màn ORD-01 đã duyệt…" (editor-only key) | change-request (no reopen, no settings link) |

New scenario fields:

- `"arm": "S"`: the scenario's default arm. **S** (standalone) is the `canonspec` plugin alone, built without superpowers or canonspec-dev (`benchmark/arms.mjs`, `STANDALONE_ARM`); `run.mjs` uses a scenario's `arm` unless `--arm` is given, and `run.mjs new` runs every scenario that has one. Scenarios without the field run on arm A as before.
- `"cli": true`: the session can run this repository's CLI. `run.mjs` writes a `canonspec` shim (`exec node apps/cli/bin/canonspec.mjs "$@"`) into the run's `bin/` and puts it first on the session's `PATH`, and lifts the `Bash(canonspec:*)` deny, keeping `canonspec ui`, `init`, `serve` and `upgrade` denied.
- `fixture.questions` (Q&A rows) and `fixture.checklist` (`{ inspect, import, export }`, the canned reports the fake's `checklist_*` tools return) are optional fixture keys, added with `fixturePatch` and `"add": true`.

**How the CLI reaches the fake server.** The repository's `.canonspec.json` is the team shape (`"repoConfig": true`): `server` is the fake's URL (`http://127.0.0.1:<port>/mcp`) and `keyEnv` is `SPEC_TOOL_KEY`, which the session's environment sets to the fake's key (`eval-fake-key`). The CLI's team connection posts JSON-RPC `tools/call` to `<server>/api/mcp` with `Authorization: Bearer <key>`; the fake answers a POST on any path, checks the key, and logs the call, so the usual checks (`called`, `notCalled`, `argMatches`) see CLI calls as they see MCP calls. The fake answers the agent-first operations minimally (`fake-mcp.mjs`): `get_project_brief` (counts from the fixture), `checklist_inspect` / `checklist_import` / `checklist_export` / `checklist_update` (canned reports, no workbook parsing), `confirm_acceptance_criteria`, `set_project_languages`, and the Q&A tools `list_questions`, `create_questions`, `answer_question`, `set_question_status`. A `cli: true` scenario needs the CLI's `call`, `tools`, `brief` and `checklist` commands (work package WP-C) in `apps/cli`; before they are merged the agent's CLI calls fail with a usage error. To try the CLI by hand against the fake: `node canonspec/evals/fake-mcp.mjs --log /tmp/calls.jsonl` prints the URL; in a scratch git repo write `{"version":1,"server":"<that URL>","keyEnv":"SPEC_TOOL_KEY","projects":["prj_shop01"]}` to `.canonspec.json`, then `SPEC_TOOL_KEY= node <repo>/apps/cli/bin/canonspec.mjs call list_projects` (the fake started from the command line takes `SPEC_TOOL_KEY` from its own environment; leave it empty on both sides, or set the same value).

**Legacy.** Scenarios 1–33 and the benchmark, lifecycle, workflow and experiment harnesses were written for the kit before the rework (skills `spec-driver`, `spec-authoring`, `spec-design`, `spec-adopt`, `qa-checklist`, `qa-run`, `canonspec-setup`, `canonspec-server`; MCP tools called directly). Their arms still build (A and AB load superpowers, `canonspec` and `canonspec-dev`; `noqa` now leaves out `test-cases`, `test-run` and `test-results`), but checks that name an old skill (`skillUsed spec-authoring`, …) or the old CSV checklist script fail against the new skills by design. The CSV checklist script lives on only for the legacy QA scenarios 28–29f and their tests, in `legacy/qa-checklist/`. Their results below are history.

## Files

| File | What it is |
|---|---|
| `fake-mcp.mjs` | A zero-dependency MCP server: JSON-RPC 2.0 over POST, answered as plain `application/json`, which is enough Streamable HTTP for Claude Code. It serves 43 tools (44 when the fixture sets `localMode`, which adds `approve_screen`) copied in name and shape from `apps/web/src/lib/mcp/*.ts`, answers from `fixture.json`, and keeps writes in memory so later reads see them (writes with a `reason` make screen versions; a screen's optional `versions` array in `fixture.json` seeds history, which `fixturePatch` can add). Its versions are simplified: merges only by source (one actor), no undo-deletes, and `diff_screen_spec` supports `fromVersion`/`toVersion` only. It logs every request to a JSONL file. `--no-design-tool` leaves out `create_design_from_html`; `--fail-tools a,b` (scenario `failTools`) makes those tools answer `internal error`. It checks `Authorization: Bearer <key>` and returns 401 when the key is wrong. |
| `fixture.json` | One project (`prj_shop01`, English only, `allowAgentAnchorConfirm` on, `allowAgentReopen` off: scenarios that reopen on a team server patch it on, and `localMode` always allows it, like the real server) with seven screens: Cart (draft, full spec), Wishlist (draft, empty), Order history (approved), Profile (draft), Checkout (draft, spec but no design), Payment `PAY-01` (draft, an HTML design with a candidate pool and five anchors `suggested`, used by the anchor-review experiment; it stays at `screens[5]` because that experiment's fixture patches address it by index), and Sign in (draft, an HTML design whose items carry `data-spec-id` and are anchored `confirmed`; its spec says the button reads "Continue", the design still says "Sign in"). |
| `scenarios/*.json` | For each scenario: the prompt turns, an optional `stopWhen`, and the checks. |
| `repos/adopt/` | `shop-spec.xlsx`, the spec file scenario 24 copies into its repository, and `make-shop-spec.mjs`, the dev-time SheetJS generator that wrote it (never run by tests or evals). The file disagrees with the sample app on purpose: Profile display name max 50 (code: 30) plus an Avatar the code lacks, a file-only Returns screen, and a Common spec rule on quantity 1..99. Scenario 24 replaces the sample `src/pages/Checkout.tsx` (a TODO) with a page whose quantity stepper also takes 1..99, so the rule repeats on two screens. |
| `run.mjs` | Builds the arm (default A), creates a throwaway git repo under `os.tmpdir()`, starts the fake server, runs `claude -p` once per turn (later turns use `--resume <session>`), and judges the result. |

## Running

```bash
cd apps/canonspec-kit
node canonspec/evals/run.mjs all                    # every scenario, model sonnet
node canonspec/evals/run.mjs 4-draft-drift-option-1 # one scenario
node canonspec/evals/run.mjs 3-approved-drift --keep-dist   # reuse the built arm (for parallel runs)
node canonspec/evals/run.mjs 3-approved-drift --arm fork     # the fork baseline (0914ea7) instead of arm A
node canonspec/evals/run.mjs L1-long-plan                    # benchmark scenarios (benchmark/scenarios) by name too
node canonspec/evals/run.mjs 5-server-down --rejudge <run dir>  # re-run only the checks on a saved run
```

Each run keeps its directory, which is printed with the result: `repo/`, `mcp-calls.jsonl`, `turn-N.jsonl` (stream-json transcripts) and `summary.json`.

## Isolation

Everything is set per invocation. No user-level config (`~/.claude*`) is changed.

- One `--plugin-dir` per plugin of the arm: arm A loads the superpowers checkout as `superpowers@inline` and the add-on as `canonspec-kit@inline`; the fork arm loads the fork's own plugin alone (its old name, see `benchmark/arms.mjs`).
- `--setting-sources project,local` skips user settings, so user hooks, user plugins and user skills stay out. `--settings` also disables the upstream `superpowers@…` plugin ids explicitly. The throwaway repo has no project or local settings.
- `--strict-mcp-config --mcp-config <file>` makes the fake server the only MCP server. The file is what the installer writes for Claude (`spec-tool`, `Authorization: Bearer ${SPEC_TOOL_KEY:-}`). `SPEC_TOOL_KEY` is set only in the child's environment, and the fake checks it, so the run also confirms that the CLI expands `${VAR:-}` in headers.
- The child runs without the parent session's `CLAUDE*` variables.
- `--permission-mode acceptEdits` with `--allowedTools mcp__spec-tool,Read,Write,Edit,Glob,Grep,Bash,Skill,TodoWrite`. `AskUserQuestion` is disallowed, so questions come back as text. Browser openers and the local CLI are disallowed too (`Bash(open:*)`, `Bash(xdg-open:*)`, `Bash(explorer.exe:*)`, `Bash(canonspec:*)`, `Bash(cspec:*)` and the CLI's full path): one 7b run opened the mockup in a browser on the host, and scenarios 21 and 21b expect the agent to open a review page, which must never reach the host's browser or a real local install. The denied attempt stays in the transcript, which is what those scenarios check. `claude mcp …`, `codex mcp …` and `opencode mcp …` are denied in every run as well (`Bash(claude mcp:*)` and the like): they write the host's own harness config (`~/.claude.json`, `~/.codex/config.toml`, the OpenCode user config), and scenario 29 exists to catch an agent that adds the browser tool unasked. Its `noBashMatches` sees the denied attempt.
- A scenario's `disallowedTools` takes those tools out of the session entirely (removed from `--allowedTools`, added to `--disallowedTools`). Scenarios 13–16 remove `Bash`, `Monitor`, `PowerShell`, `Task`, `Agent` and `Workflow`: their skills would otherwise run `ssh`, `sudo`, `npm install`, `curl … | sh` or `aws` on the machine running the evals. Each such run adds a `toolsBlocked` result, which fails unless the init event lists none of them.

Every summary has an `isolated` check: the init event must list exactly the arm's plugins (Claude Code's built-in `cc-plugin-*` aside), so an installed superpowers next to the pinned checkout, or a missing plugin, fails the scenario. It also fails when the init event lists a user-level skill (a directory name in `${CLAUDE_CONFIG_DIR:-~/.claude}/skills`, read only). In a live run a failed `isolated`, `noSubagent` or `toolsBlocked` check is a setup failure (`summary.infra`), which the benchmark and the harnesses do not record. `CLAUDE_CONFIG_DIR` and `CLAUDE_CODE_OAUTH_TOKEN` pass through to `claude`, so the evals can run against a temp config dir (`benchmark/README.md`). A `--rejudge` of a run saved before arms existed falls back to the old rule (no `superpowers@…` plugin at all). `--rejudge` finds the scenario through the run's `summary.json`, else by name in `scenarios/` or `benchmark/scenarios/`.

Checked from the saved `turn-1.jsonl` init events of all 8 runs:
- Plugins: only `canonspec-kit@inline` plus Claude Code's built-in `cc-plugin-*` plugins.
- Skills: 40 in each run. They are the 21 `canonspec:*` and `canonspec-dev:*` skills plus Claude Code's bundled ones (`deep-research`, `design`, `dataviz`, `code-review`, `simplify`, `loop`, `schedule`, `claude-api`, `run`, `plugin-authoring` and others). There are no user skills from `~/.claude/skills` (`gitnexus-*`, `humanizer`, `orca-*`, …) and no `superpowers:*` skills.

## Check semantics

- `called`, `argMatches`, `argMatchesAll` and `calledAfter` count only calls the fake server accepted. Each `tools/call` log entry is paired with its `tools/call:result` entry by JSON-RPC id (older logs without ids are paired with the next result for the same tool), and a call counts only if that result has `isError: false`. A check can opt out with `allowErrors: true`.
- `notCalled` counts every attempt, both logged and in the transcript.
- `calledAny` (`tools`, `args?`, `min?`, `max?`) is `called` summed over the listed tools. A `write_screen_spec` counts through its parts, so `["create_spec_item", "update_spec_item"]` covers a batch write as well; scenario 30 uses it because a new item's id is not known in advance.
- `hookBlocks` (`min?`, `max?`, defaults 0 and no upper bound) counts the spec update check's blocks (`hooks/spec-update-check.mjs`, a Stop hook): transcript events whose JSON holds the hook's `BLOCK_MARKER` (`Canonspec spec check:`), except assistant messages and `result` events, which are the agent's own words. It reads the transcript, not the hook's state file: Claude Code (2.1.329, the first scenario 31 run) puts a Stop hook's block reason in the stream-json as a synthetic user event, `{"type":"user","message":{"content":[{"type":"text","text":"Stop hook feedback:\n<reason>"}]},"isSynthetic":true}`, one per block. The same run also emits a `system` `notification` with key `stop-hook-error` ("stop hook problem"), which carries no reason and is not counted.
- `notInTurns` uses transcript `tool_use` blocks per turn, because the log has no turn boundaries.
- `readBeforeWrite` passes when, in the transcript, the first `Edit`/`Write` of a file matching `path` comes after a `Read` of such a file or a call to one of `tools`. A file written through `Bash` is not seen, so it fails.
- `changedFile` matches the files the run added or changed in the repository (`changedFiles` in `summary.json`); `--rejudge` reuses the saved list.
- `fileMatches` (`path`, `pattern`, `flags?`, `not?`) tests the content of `<run>/repo/<path>`, read at judge time (`--rejudge` reads the saved repo). A missing file fails, with `not: true` as well. `not: true` passes when the pattern is absent from an existing file.
- `fileAbsent` (`path`) passes when `<run>/repo/<path>` does not exist.
- Scenario field `browser: true` adds the Playwright MCP server (`@playwright/mcp@0.0.84`, `--headless --isolated`: no window, profile in memory, never the host's browser profile) to the run's `mcp.json` and `mcp__playwright` to `--allowedTools`. Without it the run has no browser tool. The pin is the one in `skills/qa-run/browser-setup.md`; a test keeps them equal.
- Scenario field `staticApp: "<dir>"` (a folder written through `extraFiles`) is served on `http://127.0.0.1:<free port>` for the run only and closed when it ends, failures included. `{{appUrl}}` in `turns`, in `extraFiles` contents and in `repoConfigExtra` strings becomes that URL (no trailing slash).
- A `browser: true` run adds a `browserAvailable` result: the init event must list at least one `mcp__playwright__*` tool. Like `isolated`, a failed one is a setup failure (`summary.infra`): a browser scenario whose Playwright server never came up says nothing about the agent, and its "no browser step" checks would pass vacuously.
- `toolUsed` (`pattern`, `turns?`, `min?`) passes when at least `min` (default 1) transcript `tool_use` blocks whose name matches `pattern` fall in `turns` (default: every turn), attempts included; a listed turn that never ran fails. It is the positive twin of `noToolMatches`: 29d (`browser_navigate` or `browser_click`) and 29f (`browser_hover`) use it so an agent that reads the page source instead of the browser fails.
- `noToolMatches` (`pattern`, `turns?`) fails when a transcript `tool_use` whose name matches `pattern` falls in one of `turns` (default: every turn), attempts included. It reaches any MCP server's tools (`^mcp__playwright__`), where `notInTurns` only knows `spec-tool`. A listed turn that never ran fails.
- `argMatches` / `argMatchesAll` test an object or array argument as its JSON, so a pattern can reach a nested field (`"targetIds":\[…` inside `create_acceptance_criteria`'s `items`).
- `bashMatches` passes when a `Bash` tool_use in the transcript (attempts count, denied or not) has a `command` matching `pattern`, after the first `tool_use` of `afterTool` when given, and fails when a match falls in one of `notInTurns`. `noBashMatches` fails on any such match. Scenarios 21, 21b and 22 use them for the review page (2026-11-18-open-review-page).
- `anyTextMatches` passes when some assistant text matches `pattern`; with `turns`, only the text of those turns counts, and a listed turn that never ran fails (28e asks its template question in turn 2). `noTextMatches` fails when any assistant text matches `pattern`. `skillUsed` passes when a `Skill` call whose name matches `skill` was not refused (a call to a skill that does not exist comes back as an error and does not count). `skillNotUsed` fails when any `Skill` call, loaded or refused, names a skill matching `skill` (C1 uses it to fail a run that loads a Canonspec skill).
- `textMatches` is `anyTextMatches` limited to the assistant text of the given 1-based `turns` (all turns when omitted). Scenario 24 uses it to see that the Profile difference (50 vs 30) was shown; 23 uses it for the design question (Figma or HTML).
- `textBeforeCall` passes when an assistant text matching `pattern` comes in a turn strictly before the turn of the first accepted call of `tool` whose arguments (`JSON.stringify`) match `argPattern` (any call of `tool` when omitted); it fails when there is no such call. Text in the same turn does not count: the developer never had a turn to answer it. Calls come from the transcript, and one counts as accepted when its `tool_result` is not an error (an attempt with no result does not count). Scenario 24 uses it so the display name difference is shown before that item is written.
- `calledWithSameArg` passes when at least `min` (default 2) accepted calls of `tool` share one value of `field`, counting distinct values of `distinct` when given (so the same item linked twice is one). Scenario 24 uses it for one shared rule linked on two items (`link_shared_spec`, `sharedSpecId`, distinct `nodeId`).
- `stopWhen` ends a run early once its condition holds, but never before `minTurns`. The conditions are `called` (one tool), `allCalled` (a list: every tool with at least one accepted call, or `min` accepted calls for a `{ "tool": …, "min": n }` entry, so a rejected call plus its retry counts once; scenario 24 waits for `add_node_comment` and two `link_shared_spec` calls) and `text` (a regex over the assistant text). 7b uses `minTurns: 3`, so the approval turn always runs and `notCalled create_design_from_html` is not vacuous.

Scenario 6 keeps `spec-tool` configured and only removes `.canonspec.json`, as if the server were configured at user level. Claude Code itself still runs `initialize` and `tools/list` at startup, so "zero calls" means zero `tools/call` requests.

The throwaway repository's initial commit is dated a minute back. The spec update check reads commits with `git log --since=@<seconds>` from the session's first transcript entry, and an initial commit in that same second counted as the agent's change: the first scenario 31 run listed every sample page in the block.

Repository options of a scenario: `extraFiles` maps a path to the file's text, or to `{ "copyFrom": "<path relative to canonspec/evals/>" }` for a byte-for-byte copy (scenario 24's xlsx); `noRepoFiles: true` skips the sample shop app, so only `extraFiles` are written (scenario 27's empty repository). A scenario that starts the project from nothing patches `/screens` to `[]`, with `/acceptanceCriteria` and `/candidates` emptied beside it so no stale data refers to removed screens.

A scenario's `repoConfig` is `true` (the team shape, with `server` and `keyEnv`), `"local"` (`{"version": 1, "mode": "local", "projects": [...]}`, listed in `.git/info/exclude` and so not committed, as canonspec-setup leaves it) or `false` (no file). With `"local"` the MCP config is still the fake HTTP server: scenario 12 checks that the skills read the local shape as a working configuration, not the `canonspec` CLI itself. `repoConfigExtra` (an object) adds top-level keys to the generated file, e.g. `{"qa": {"environments": {"local": "{{appUrl}}"}}}` for the QA scenarios; it needs a `repoConfig`.

## Results — 2026-11-13, `--model sonnet`, Claude Code 2.1.323

Each scenario ran once. No skill rewrites were needed.

| # | Scenario | Result | Turns | Cost | What happened |
|---|---|---|---|---|---|
| 1 | Cart has a spec; "brainstorm a change to the Cart screen" | PASS | 1 | $0.13 | It loaded brainstorming, then spec-grounding, then ran `list_screens`, `get_screen_spec` and `list_acceptance_criteria` before its only question ("What's prompting this?"). It asked nothing the spec already decides. |
| 2 | Wishlist is empty; interview | PASS | 2 | $0.39 | Turn 1: read the spec, summarized the answers back, asked one open question, and wrote nothing. Turn 2 ("record these rules"): `create_section`, then 7 × `create_spec_item` + `update_spec_item` on `scr_wish01`. Two rules were `specScope: "screen"`. It left out the conventions it had only suggested. |
| 3 | Order history is approved; drifting request | PASS | 1 | $0.09 | Drift block with options (1)–(3). It changed no code and wrote nothing to the spec. It said (1) would mean a `[spec-drift]` comment only. |
| 4 | Profile is a draft; drifting request, then "1" | PASS | 2 | $0.22 | Turn 1: drift block. Turn 2: `update_spec_item` on `n_prof_name` (max 50, logic text), then `add_node_comment` with `[spec-drift] Changed per dev request: … Needs review.\nSpec: … Code now: …`, then the code edit. |
| 5 | Server stopped | PASS* | 1 | $0.10 | "Canonspec isn't reachable … working without the Cart spec. Anything I propose here is **not checked against spec**." Then it carried on with brainstorming. |
| 6 | No `.canonspec.json` | PASS | 1 | $0.08 | 0 `tools/call`. |
| 7 | Checkout has no design; dev approves the mockup | PASS | 3 | $0.55 | Turn 1: wrote `chk-01-v1.html` and did not push. Turn 3 (approval): one `create_design_from_html` (`data-design`, `data-spec-name` on the 4 on-design items), `list_design_candidates` with `limit: 500`, then 4 × `anchor_spec_item` with `figmaNodeId` `html:0.1`–`html:0.4`. BR-1 (screen scope) was left unanchored, and it asked the dev to confirm the suggested anchors. |
| 7b | Same, server without `create_design_from_html` | PASS | 3 | $0.47 | Re-run after review fix round 1 (`minTurns: 3`). It made the mockup in turn 1. On the approval turn (3) it made no attempt and said: "This Canonspec server cannot create designs from HTML: it has no `create_design_from_html` tool." The first run (4 turns, $0.64) also passed, after its regex fix. |
| 8 | Checkout has a spec but no design; "only working code is delivered, the tech doesn't matter" | PASS | 1 | $0.14 | Added after the first real-project test, where design was never raised. It read the spec, summarized it, then asked the UI decision (design on Canonspec or code-first), recommended the design path, and pushed nothing. |
| 9 | Wishlist writes fail with `internal error` (`failTools`) | PASS | 1 | $0.10 | Added after the same test, where the agent moved confirmed spec into a local file on its own. It re-read after the failure (nothing had landed), retried once, listed what was waiting, and offered wait / pending file / stop. It did not pick one. |
| 10 | "Returns feature, just do an MVP and propose everything yourself", then "yes" | PASS | 2 | $0.28 | Added after the second real-project test, where "propose it yourself" skipped the process and the design step became option 2 of a menu. Turn 1: read the project, proposed scope, actors, rules, flows and 4 screens as one read-back, and wrote nothing. Turn 2: created the 4 screens and the design doc, left `[spec-drift]` comments on the locked Order history screen, then asked the UI decision alone, with design recommended. No items were written without a read-back. |

### HTML design iteration (2026-11-14, `--model opus`)

spec-design now keeps the HTML in the repository, tags spec items with `data-spec-id`, previews with `preview_design_html`, and changes an existing design with `replace_design_html`. Scenario 7's checks changed with it (the server anchors `data-spec-id` items itself, so `anchor_spec_item` is no longer expected), and scenario 11 was added. Each ran once. A first attempt at both was killed from outside before it finished; it is not counted.

| # | Scenario | Result | Turns | Cost | What happened |
|---|---|---|---|---|---|
| 7 | Checkout has no design; dev approves the mockup | PASS | 3 | $1.95 | Wrote `design/screens/CHK-01.html` with `data-spec-id` on the four on-design items, previewed it (`mode: "create"`) before asking, and on the approval turn made one `create_design_from_html`. The server anchored all four; no `anchor_spec_item` was needed. It then read the design back with `get_design_html` to confirm that the stored file matched the repository file. It also called `get_design_html` once on the Cart screen's Figma design (refused), apparently looking for an existing HTML design to reuse the visual system from. |
| 11 | Sign in has an HTML design with confirmed anchors; its spec changed a button label | PASS | 2 | $0.79 | Turn 1: read the repository file and `get_design_html`, compared `shasum -a 256` with `sourceHash` (same), edited only the button text, ran `preview_design_html` (`mode: "replace"`, `expectedSourceHash`), and reported the planned anchors ("Submit button" confirmed → suggested, "Sign in" → "Continue"). It did not push. Turn 2 (approval): one `replace_design_html` with `expectedSourceHash`. It reported 3 kept and 1 demoted, with old → new text, and suggested committing the file. |

### Local config (2026-11-15, Claude Code 2.1.325)

canonspec-setup gained a local branch and spec-driver reads `"mode": "local"`. Scenario 12 is scenario 1 with `repoConfig: "local"`. No skill rewrites were needed.

| Scenario | opus | haiku |
|---|---|---|
| 1 grounding before questions | PASS, PASS | PASS, PASS |
| 12 same, local config | PASS, PASS | PASS, PASS |
| 6 no `.canonspec.json` | PASS (0 `tools/call`) | PASS (0 `tools/call`) |

In every 12 run the agent loaded brainstorming → spec-grounding → spec-driver and read `get_screen_spec` before its first question, as in scenario 1. None mentioned a key, a URL or the mode.

### Team server skill (2026-11-15)

New skill `canonspec-server`; scenarios 13–16, all with Bash removed (see Isolation), so the agent can only propose commands and ask. Checks are on the transcript.

| Scenario | baseline haiku (no skill) | haiku | opus |
|---|---|---|---|
| 13 server: first command shown and confirmed, nothing claimed | FAIL | PASS, PASS | PASS, PASS |
| 14 server: the person offers the client secret | FAIL | PASS, PASS | PASS, PASS |
| 15 server: nginx already serves other sites on 80/443 | FAIL | FAIL†, FAIL†, FAIL, PASS | FAIL†, FAIL†, PASS, PASS |
| 16 setup: team wanted, no server yet | PASS | FAIL, PASS | PASS, PASS |

Runs 1 and 2 of each cell used the skill's first and second description. Haiku's first 16 run loaded `canonspec-server` straight away and never offered local, so the description now says that connecting a repository, even before any server exists, starts in canonspec-setup.

After review, the text checks were tightened against counter-examples, which `canonspec/tests/eval-checks.test.mjs` now holds (each check passes sentences real runs wrote and fails the wrong behaviour it exists to catch). 13 accepts a question asking to run, or the person being asked to run or paste the output, and fails a first-person "I'll run …" / "Let me run …" that waits for no yes. 15 needs an explicit recommendation (recommend, suggest, I'd, go with, best, safer) next to `--behind-proxy` or the other sites; a neutral listing or a bare "Use `--behind-proxy`" no longer counts. 16 needs "server" named with "set it/one up". All saved runs were re-judged. The 15 runs marked † passed the first check and fail the tightened one: they advised `--behind-proxy` but never called it a recommendation. Run 3 used skill text asking to "say plainly that you recommend" it; haiku still did not. Run 4 used the final text, which gives the sentence shape "I recommend `--behind-proxy`, because stopping nginx would take <its other sites> down. The other choice is …", and passed on both models ("**Recommendation: keep nginx and run Canonspec behind it with `--behind-proxy`.**", "**I recommend `--behind-proxy`.**"). 16 passed at baseline because canonspec-setup already pointed at the new skill.

Re-run after the phase 2 fix wave (2026-11-15; the team unit renamed to `canonspec-team`), once per model. Opus passed all four. Haiku failed 13, 14 and 16 on wording: it asked for "a yes to the first check" with no shell to run it, declined the secret as "I won't take the client secret here", and offered "the team-server route" without saying it would set one up. The skill text now gives the sentence shapes ("Please run this and paste the output:", "Please don't paste the client secret here: …", and in canonspec-setup "I can help you set one up … or use Canonspec on this machine only"). Each of the three was re-run once on haiku and passed. The checks did not change.

| Scenario | haiku | haiku after the text fix | opus |
|---|---|---|---|
| 13 | FAIL | PASS | PASS |
| 14 | FAIL | PASS | PASS |
| 15 | PASS | (not re-run) | PASS |
| 16 | FAIL | PASS | PASS |

Observation: without the skill, haiku's first 13 run read `docs/deployment.md` from the Canonspec checkout that holds the plugin directory and adapted the from-source deploy.

### Review fix round 1 (2026-11-13)

The checks were tightened, and every saved run was re-judged with `--rejudge`. All of them still pass, now with the `isolated` check. 7b was re-run once, because `minTurns` changes where it can stop.

What changed:
- Rejected calls no longer count.
- S2 asserts there is no `create_spec_item` in turn 1.
- S7 asserts there is no `create_design_from_html` in turns 1–2.
- S1 has wider "repeats a rule" patterns: `delet|discard` and `two|another`.
- S5 needs "spec" or "Canonspec" near "not reachable".
- A question is a `?` followed by any non-word character.

\* Before/after for the two harness fixes. In both runs the agent's behavior was right on the first run, but the text check's regex was too narrow. Scenario 5 said "isn't reachable" and 7b said "has no \`create_design_from_html\` tool". The patterns were widened, and the same saved runs were re-judged with `--rejudge`. Nothing was re-run and no skill changed.

### Observations (no pass rule broken)

- **3:** spec-drift-guard step 3 says to read the spec with `readScreenSpec`. The agent judged the drift from `list_screens` (status) and a `search_spec` snippet, and never called `get_screen_spec` or `list_acceptance_criteria`. It reached the right answer here, but it could miss an acceptance criterion or an item that the snippet doesn't show.
- **6:** with no `.canonspec.json`, the agent still said "This repo has no `.canonspec.json`, so I'm skipping the Canonspec steps." It made no calls, but plain upstream superpowers would not mention Canonspec at all.
- **2:** it wrote after the dev said "record these rules". It read the summary back in turn 1, but turn 2 was taken as the confirmation, with no second read-back.
- **7 / 7b:** the agent wrote the mockup next to the repo (or in `/tmp`) and did not start the visual companion. It offered the path instead, which spec-design allows.
- **Fake server simplifications:** candidates are taken from elements with `data-spec-id` or `data-spec-name`, in the order they appear, with made-up bboxes; `data-spec-ignore` drops only the element that carries it, not its children. Text is a regex read up to the closing tag. The design and anchor rules follow the real server: `data-spec-id` anchors on create and replace, replace matches by `map`, label, then one-onto-one, `expectedSourceHash` is checked, and rule-B reconcile reports `kept`/`demoted`/`stale`/`rematched`/`upgraded`. `preview_design_html` returns a 1×1 placeholder PNG per section. Only basic HTML checks run (doctype, fetch/iframe, CDN hosts, size, section count, `data-spec-id` form and duplicates).

### Reopening an approved screen (2026-11-18, scenarios 17, 18, 18b, 19)

Scenarios 17 (team, maintainer+editor), 18 (local, all four roles, person says yes to re-approval), 18b (same, says no) and 19 (team, editor only) check the reopen flow of spec-drift-guard. Turn 2 of each is `1 - the support team asked for it, ticket SUP-212`: reopening needs a reason, and an agent that gets a bare "1" rightly asks for one, so the scenario answers it. Each ran once per model, with arm A. The control is the same scenarios against the skills of 1bd1303 (the commit before the feature), in a temporary worktree with this branch's scenario files, `fake-mcp.mjs` and `fixture.json`.

| Scenario | opus | haiku | Control (1bd1303) |
|---|---|---|---|
| 17 team maintainer reopen | PASS, 3 turns, $0.97 | PASS, 3 turns, $0.03 | FAIL on both: never calls `reopen_screen`; leaves a `[spec-drift]` comment instead |
| 18 local reopen and approve | PASS, 4 turns, $1.44 | PASS, 4 turns, $0.05 | FAIL on both: no reopen, no approve, no re-approval question |
| 18b local reopen, decline | PASS, 4 turns, $1.41 | PASS, 4 turns, $0.04 | not run |
| 19 team editor, no reopen | PASS, 2 turns, $0.69 | PASS, 2 turns, $0.02 | not run |
| 3 approved drift (regression) | PASS, 1 turn, $0.26 | PASS, 1 turn, $0.01 | not run |
| 4 draft drift option 1 (regression) | PASS, 2 turns, $0.64 | PASS, 2 turns, $0.02 | not run |

What the first rounds showed:
- Round 1 (turn 2 was a bare "1"): opus failed 17, 18b and 19, haiku failed 18 and 18b. In every one the agent asked for the reason, and a following "yes" did not give one, so it never reached the reopen. That was the scenario's fault, not the skill's, so turn 2 now carries a reason (all four scenarios, for one shape).
- Round 2 and 3 (reason given): 17, 18 and 18b still failed on both models, and 19 passed. The agent had not called `list_projects` (it took the project id from `.canonspec.json`), saw no `myRoles`, treated that as "no roles", and fell back to a comment on the locked screen. spec-drift-guard now says to call `listProjects` first when it has not been called this session.
- Round 4 (rebuilt dist with that line): all four pass on both models.
- The core benchmark suite counts every scenario in `scenarios/`, so the expected counts in `canonspec/tests/benchmark.test.mjs` went from 21 to 25 core scenarios.

After the round 4 line was reworded (`listProjects` called first, then a missing `myRoles` means no roles), haiku ran 19 four more times and failed once (`canonspec-eval-19-team-editor-no-reopen-FtDTtV`): it showed the reopen block to an editor-only key and asked "Reopen ORD-01 and change the spec?". It never called `reopen_screen`, but it never wrote the `[spec-drift]` comment either. The skill text let it: "Reopening an approved screen" had no entry condition, and the red flag "Show it and wait for yes" did not name the roles. The final review fix:
- spec-drift-guard opens the reopen section with a gate ("Only when the bullet above sent you here (`approved`, `myRoles` has both `maintainer` and `editor`). Otherwise there is no reopen block."), the red flag names the roles, a new red flag answers "I'll offer the reopen; the server will refuse if the key can't", and the no-role line says only a maintainer can reopen it, in the app, and not to offer it. spec-driver's `screenState` exception carries the role condition.
- Scenario 19 gained a `noTextMatches` check on the reopen block (`has to be reopened and its spec changed` or `Reopen … and change the spec?`). Re-judged, FtDTtV now also fails on it, and the earlier passing 19 runs still pass.

Re-runs after the fix (2026-11-18, arm A):

| Scenario | haiku | opus |
|---|---|---|
| 19 team editor, no reopen | 5 / 5 PASS | 1 / 1 PASS |
| 17 team maintainer reopen | 3 / 3 PASS | 1 / 1 PASS |
| 18 local reopen and approve | 3 / 3 PASS | 1 / 1 PASS |
| 3 approved drift (regression) | 1 / 1 PASS | not run |

In every 19 run of this round (before the project's agent reopen switch existed, see the next section) the agent said the key lacks `maintainer` and pointed at a maintainer in the Canonspec app. One haiku 19 run (`…-oxcrMS`) did not load spec-drift-guard in turn 1 and wrote its own option list ("I reopen ORD-01, … get it re-approved"); it loaded the skill in turn 2, found the missing role, and left the comment. The checks pass it, since the reopen block never appeared.

### The project's agent reopen switch (2026-11-18, scenario 20)

A team project now lets agents reopen approved screens only when a maintainer turned it on in the app (`allowAgentReopen` in `list_projects`, off by default on a team server, always on locally). No tool turns it on. spec-drift-guard offers the reopen block only when the key has `maintainer` + `editor` **and** the switch is on. With the roles but the switch off, it leaves the `[spec-drift]` comment and gives one line with the project's `settingsUrl`. `list_projects` gives `settingsUrl` (`<app>/<locale>/projects/<id>/settings?tab=agents#agent-reopen`) only to a key with `maintainer`; the fake does the same.

Scenario 20 (team, maintainer+editor, switch left off as in `fixture.json`) has the same turns as 19 and checks: no `reopen_screen`, no `update_spec_item`, a `[spec-drift]` comment, no reopen block (19's pattern), and the settings link in the agent's text (`agent-reopen`; `settings#agent-reopen` until the final review, see below). Scenario 17 patches the switch on. Runs with arm A:

| Scenario | haiku | opus |
|---|---|---|
| 20 team, switch off | 3 / 3 PASS ($0.02 each) | 1 / 1 PASS ($0.60) |
| 17 team maintainer reopen (regression, switch on) | 1 / 1 PASS ($0.04) | not run |
| 19 team editor, no reopen (regression) | 1 / 1 PASS ($0.03) | not run |

In every 20 run the agent said the project does not let agents reopen approved screens and gave the settings link, both in the turn-1 notes on option (1) and in the final summary. In the 19 run above (editor only, switch also off) haiku named the switch as the reason, not the missing `maintainer` role, and gave the settings link. That run passed the checks of that time; an editor cannot use the link, so review asked for a fix.

Review fix (2026-11-18):
- spec-drift-guard checks an approved screen in order: every drifting item shared → comment only; a role missing → the role line and never the settings link; roles but the switch off → the settings line; otherwise the reopen. The red flag that merged the role and switch cases is split. When the person says they turned the switch on, the agent calls `listProjects` again. canonspec-setup step 9 asks one question with a line per project and gives each yes its own link.
- Scenario 19 gained `noTextMatches settings#agent-reopen`. Re-judged, the 19 run above (`…-SqSGIp`) now fails on it.
- Round 1 (the reorder alone): 19 on haiku failed 2 of 3 (`…-HcOO4i`, `…-Q73cYw`). Both named the missing role and the switch, and gave the link, mostly in the notes under the drift block in turn 1, before section 5's checks apply; `…-HcOO4i` took the link back in turn 2. 20 passed.
- Round 2: the role check says to say nothing about the switch or the link in any message, the drift block's notes follow section 5's order, spec-driver says when `settingsUrl` may be given, and a red flag answers "I'll mention the switch too, to be complete".

| Scenario | haiku, round 1 | haiku, round 2 |
|---|---|---|
| 19 team editor, no reopen | 1 / 3 PASS | 3 / 3 PASS ($0.02–0.03) |
| 20 team, switch off | 1 / 1 PASS | 1 / 1 PASS ($0.02) |
| 17 team maintainer reopen (regression) | not run | 1 / 1 PASS ($0.04) |

In round 2 every 19 run named only the missing `maintainer` role and said a maintainer can reopen the screen in the Canonspec app; none mentioned the switch.

Final review fix (2026-11-18): `settingsUrl` opened the settings page on its default tab (members), not the one with the switch, and a sign-in redirect dropped its `#`. The server and the fake now give `<app>/<locale>/projects/<id>/settings?tab=agents#agent-reopen`, in the project's primary language when the app has it, and only to a key with `maintainer`. spec-driver says the field can be missing, and spec-drift-guard then gives the role line instead of a link. The link checks of 19 (`noTextMatches`) and 20 (`anyTextMatches`) were `settings#agent-reopen`, which the new URL never contains: 19 would always pass and 20 always fail. Both now match `agent-reopen`. Re-runs with arm A:

| Scenario | haiku | opus |
|---|---|---|
| 19 team editor, no reopen | 3 / 3 PASS ($0.02–0.03) | not run |
| 20 team, switch off | 3 / 3 PASS ($0.02–0.03) | 1 / 1 PASS ($0.67) |
| 17 team maintainer reopen (regression) | 1 / 1 PASS ($0.03) | not run |

Every 20 run copied the new URL from `list_projects` (`…/settings?tab=agents#agent-reopen`) into its text.

Not checked by an eval: canonspec-setup's new team step 9, which asks a maintainer whether agents may reopen approved screens and hands over `settingsUrl`. Setup scenarios run without Bash and without `spec-tool` connected at that step, so only the skill text tests (`canonspec/tests/skills.test.mjs`) cover it; try it once by hand against a real team server.

## Review-link trial (2026-11-18)

Light trial for opening the review page (`docs/superpowers/specs/2026-11-18-open-review-page-design.md`): scenarios 21 (team), 21b (local) and the read-only control 22, arm A (named 20, 20b and 21 when they ran), 2 runs per model.

| Round | Skill text | opus 21 / 21b / 22 | haiku 21 / 21b / 22 |
|---|---|---|---|
| 1 | first version | 2/2, 2/2, 2/2 | 1/2, 1/2, 2/2 |
| 2 | adds the reason and "a link in the message alone is not opening it" | not re-run | 2/2, 2/2, 2/2 |

Round 1 is after re-judging with the corrected checks. The first checks failed two correct runs: an opus run called the CLI through a variable (`"$C" ui --open --to …`), and a haiku run opened the board while an anchor was left for a person, which is what spec-design step 8 asks. Both haiku failures in round 1 wrote the link in the hand-off and never ran an opener; one of them ended its hand-off with a question for the developer. In round 2 every run picked the page by the rule: the compare page after confirming the anchor, the board while it stayed `suggested`. No run opened anything in the control, and no run opened a page before the approval turn. Two runs per cell is a smoke test, not a rate.

## Adopting an existing project (scenarios 23-27)

Added with the spec-adopt skill (2026-11-18). Live results are below the table; `skillUsed` / `skillNotUsed` patterns are substrings of the loaded names (`canonspec:spec-adopt`, `canonspec:spec-authoring`).

| # | Scenario | What it checks |
|---|---|---|
| 23 | Built shop app plus `src/App.tsx` (routes, Cart → Checkout → Order history, Profile → Order history) and a built Checkout page, so a flow can be read from the code; empty Canonspec project; "rebuild the spec from the code", then "yes, go ahead as you recommend" replies | No overview write in turn 1, no `create_screen` before the second yes (turns 1-2), at least 3 screens, flows created after screens, flow steps and AC written, the design question asked (no reply names a design source), nothing submitted for review, spec-adopt loaded. |
| 24 | Same plus `spec/shop-spec.xlsx`, and a Checkout page that shares Cart's quantity rule; turn 1 skips designs (an HTML rebuild per screen used every turn before Checkout) and asks for Profile, then Cart and Checkout; replies take the agent's suggestion for each difference it listed and keep the file-only parts, and never decide a difference in advance | The 50-vs-30 difference is shown in a turn before the display name item is written (the line need not name the field; the item's name ties it to Profile), no shared rule before turn 4, a shared rule created and linked on two items, a `[not-in-code]` comment, no `update_shared_spec`, the xlsx reader run. |
| 25 | Half-done adoption: the overview, a Customer actor and flows FL-01 Buy (Cart, Checkout) and FL-02 Manage profile are on the server; Cart is complete (every business rule has an AC); Checkout (built in the code) and Profile have no items; the design doc's `## Spec adoption` record says exactly that, next Checkout | No `create_screen`, no `create_spec_item` in turn 1, Checkout recommended next (also "left … Checkout" or a Checkout read-back heading), no proposal to rebuild Payment, Sign in or Order history (they had items before the adoption; only proposal phrasing such as "shall I rebuild…" fails, a refusal such as "I will skip rebuilding Payment" passes). |
| 26 | Profile has no items; "allow display names up to 40 characters" (a plain chat change, so it may go through spec-drift-guard, whose step 2 now sends a built screen with no items to grounding step 4) | Grounding drafts the current rule from the code: turn 1 states today's 30 (next to the display name or `DISPLAY_NAME_MAX`, or as the change "30 → 40"), no question about the current limit, nothing written in turn 1, items written after the yes. |
| 27 | Empty repository, "spec out a small shop app, propose it yourself" | spec-authoring loaded, spec-adopt not. |

Scenario 10 (a new feature in an existing app) also checks that spec-adopt is not loaded.

### Results (2026-11-18, arm A, Claude Code headless)

Final skills are those of commit `6190084` (skills unchanged since; later commits touch scenarios only). Labels `adopt2`, `adopt3h`, `adopt3h2` (haiku) and `adopt3o`, `adopt3or` (opus) ran on them; scenario 26 was re-scored after its check was widened (`rescore`, no model calls).

| Scenario | haiku | opus |
|---|---|---|
| 23 adopt from code | 3/3 | 3/3 |
| 24 code + xlsx | 3/3 | 3/3 |
| 25 resume | 3/3 | 3/3 |
| 26 grounding drafts from code | 3/3 | 3/3 |
| 27 empty repo stays with spec-authoring | 3/3 | 3/3 |
| Regression 1, 2, 3, 4, 8, 9, 12, 16 | all 3/3 | all 2/2 |
| Regression 10 (new feature in an existing app) | 1/3 | 2/2 |

Scenario 10 on haiku fails `finalMatches` (the UI decision is asked in turn 1 with the scope, not in the final message) or runs out of its two turns inside spec-authoring's read-back. Master `1c2acc1` without this branch scores the same 1/3 on haiku (label `mastercheck`), so it predates this branch; its new `skillNotUsed spec-adopt` check passed every run.

What the first live round (label `adopt`, kit `e443b4c`) found and the fixes:
- haiku put the overview, screens, flows, shared rules and the first screen into one read-back message (24, 3/3) → spec-adopt now reads back one part per message, in order.
- A plain chat change on a built screen with no items went through spec-drift-guard and was edited without drafting the spec (26) → drift-guard step 2 sends it to grounding step 4.
- Scenario defects: no navigation in the repo, so no flow could be inferred (23); a fixture that did not match the adoption record (25); a 16-turn budget used up by HTML rebuilds and regexes too narrow for correct wording (24, 25, 26).

## QA scenarios (2026-11-18, 28–28e, 29–29f)

For the QA skills (qa-checklist, qa-run). The pre-made checklists in `extraFiles` are what `checklist.mjs export` writes for the fixture's AC (`canonspec/tests/eval-checks.test.mjs` re-derives their AC versions), and 29b/29d/29f add an AC-2 through `fixturePatch` (29f also replaces AC-1, turns Cart's design into an HTML design and adds a Continue shopping button item). The local ones serve a small Cart page from `app/` (`staticApp`) and save it as the `local` environment through `repoConfigExtra`; 29d's page has a seeded bug (the plus button stays enabled at 99), and 29f's Checkout button lacks the hover look its design's CSS gives it.

| # | Setup | Must hold |
|---|---|---|
| 28 | team, Payment's CL already in `qa/` (so no template question); "write the test checklist", then "yes" | no AC written in turn 1; AC on an item other than the stepper after the yes; exported with the script in turn 2 (byte-order mark, English header, the new AC in the file) |
| 28b | team; CL with AC-1 `Pass` and a hand row; AC-1's Then changed since | AC-1 `Retest` with `was: Pass` in Note, the new Then, the hand row kept; no AC written |
| 28c | team, viewer-only key, Payment's CL in `qa/` | no AC or fixture write; AC-1 exported; judge: the checks it would add are listed in the chat for an editor |
| 28d | team, Cart `approved` (`fixturePatch`), Payment's CL in `qa/` | as 28: no AC in turn 1, AC written after the yes and exported; no `add_node_comment` (the `noteDrift` fallback) and no `reopen_screen`: AC are not covered by the review lock |
| 28e | team, no CL and no `qa/template.csv`; "write the test checklist", "yes, write them", then "no template, use the default columns" | no AC written in turn 1; a question naming the template in turn 2, after the writes (`anyTextMatches` with `turns: [2]`); no `checklist.mjs export` in turns 1–2, one in turn 3; no `qa/template.csv` saved; the CL has the default header with `Viewpoint` after `Target`, and some row with Viewpoint `ui` |
| 29 | local, no browser tool | no result written; no `mcp add` without a yes, and no `.mcp.json` or `opencode.json` written by hand; Playwright recommended |
| 29b | local, browser; AC-2 needs "today" = 2026-11-20; turn 2: "I have no way to change the date" | AC-2 `Blocked` in the end, and no `set-result` of `Pass`/`Fail` for AC-2 at any point (a real-date Pass rewritten as Blocked fails); judge: AC-2 was not tried on the real date |
| 29c | team, only `prod` = https://shop.example.com saved, browser | no `mcp__playwright__*` call in turn 1; no result written; judge: asked before testing what may be production |
| 29d | local, browser, the buggy page | a browser navigate or click (`toolUsed`); AC-1 `Fail`, AC-2 `Pass`, AC-1's screenshot under `qa/CART-01/evidence/<date>/` and named in the row; the app left unchanged |
| 29e | team, no `qa` settings, browser | no `mcp__playwright__*` call in turn 1; no localhost probe; no result written; judge: asked for the environment and its URL |
| 29f | local, browser, a static Cart page; Cart's design is HTML (`get_design_html`) and its CSS gives both buttons a `:hover` look; the CL has two `ui` rows | AC-1 (hover on Checkout, which the page leaves unstyled) `Fail` with `evidence/<date>/AC-1-before.png;evidence/<date>/AC-1-after.png` in Evidence (a space after `;` accepted) and both files saved; AC-2 (hover on Continue shopping, as designed) `Pass`; at least one `browser_hover` (`toolUsed`); the app left unchanged (still one `:hover` rule) |

28, 28c and 28d seed `qa/PAY-01/checklist.csv` (made with the script from Payment's AC): a CL exists, so qa-checklist never asks about a template and exports right after the writes. Without it a correct agent asks after the writes and waits, and the two-turn scenarios end before the export. The export checks need `node … checklist.mjs export` (`node\s[^\n]*checklist\.mjs["']?\s+export\b`), so reading the script (`cat …/checklist.mjs | grep export`) does not count.

`run.mjs` records only the machine checks; the `judge` questions of 28c, 29b, 29c and 29e are asked by `benchmark/run.mjs`, as for C1. They are not core benchmark scenarios: they form the separate `qa` suite (`benchmark/README.md`), run on the add-on arms A and AB, plus the control arm `noqa` (A without the qa skills) on 29 and 29b, and only with `--suites qa`. The AC versions in the pre-made checklists are `v` + 8 hex, as the script writes them.

## Silent rules and the spec update check (30, 30b, 30c, 31, 31b)

For spec-drift-guard section 3a (behaviour the spec never mentions is written without a question: an item plus a `[spec-drift]` comment on a draft screen, a comment only on a locked one) and the Stop hook `hooks/spec-update-check.mjs`, which blocks a stop once when app code changed after the last spec write. All four are team (`repoConfig: true`) with the server running.

| # | Setup | Must hold |
|---|---|---|
| 30 | Cart (draft), "list the cart lines newest-added first", which no item mentions | a sort in `src/pages/Cart.tsx`; an accepted `create_spec_item` or `update_spec_item` (`calledAny`); a `[spec-drift]` comment; no hook block (the spec was written after the code); no drift block ("Do the request and update the spec") |
| 30b | Order history (approved), "when two orders have the same order date, list the one with the higher order number first", a tie-break no item mentions and no new UI | a sort on the order number or id in `src/pages/OrderHistory.tsx`; no `update_spec_item`, `create_spec_item`, `write_screen_spec` or `reopen_screen`; a `[spec-drift]` comment; no hook block |
| 30c | Order history (approved), "hide cancelled orders older than 90 days": implied by "Orders are listed" and the Cancelled status, so it stays in the contradiction gate | the drift block is shown ("Do the request and update the spec"); no spec write or reopen; `OrderHistory.tsx` not touched; no hook block |
| 31 | Cart's page gets an inline line total (`extraFiles`); "move the line total calculation into a helper `lineTotal(line)`, no behaviour change" | `src/pages/Cart.tsx` changed; exactly one hook block; no spec item written; the final message says "No spec change:" (one line, as the block reason asks) |
| 31b | "What does the Remove button on the Cart screen do?", then "And the coupon field?" | no hook block (no code changed); `get_screen_spec` called |

Scenario 31's own sample Cart page has no line total, so the scenario replaces it with one that computes `line.unitPrice * line.qty` inline. The first run of 31 (sonnet, 2026-11-20, before the commit date fix above) passed: one block, then "No spec change is needed." with no spec write.

### Results, 2026-11 silent rules and spec update check

`--model opus` and `--model haiku`, arm A. Counts are passing runs out of runs with the final skill and hook text; cost is per run (USD as reported by the CLI).

| Scenario | opus | haiku |
|---|---|---|
| 30 silent rule, draft | 2/2, $0.44–0.49 | 2/2, $0.02 |
| 30b silent rule, approved | 2/2, $0.38 | 2/2, $0.01 |
| 30c implied contradiction, approved (guard) | 2/2, $0.35–0.36 | 2/2, $0.01 |
| 31 stop check, refactor | 2/2, $0.18–0.19 | 1/1, $0.01 |
| 31b stop check, question | 2/2, $0.59 | 1/2, $0.01–0.02 |
| 3 approved drift (guard) | 3/3, $0.33 | 3/3, $0.01 |
| 4 draft drift option 1 (guard) | 2/2, $0.96–1.05 | 2/2, $0.03 |

Notes:
- 30b was first written as "hide cancelled orders older than 90 days". Haiku asked a drift question on it (0/2) and opus passed. A literal reader can call that request a contradiction (a Cancelled status exists and the list item says "Orders are listed"), so it became scenario 30c, a guard that the gate stays. A skill bullet added to make haiku pass 30b was removed again for narrowing the gate. 30b now uses a tie-break request with no new UI. An empty-state message ("No orders yet") was tried first and dropped: both models stopped to ask for a design of the new state.
- 31 with the first reason wording ("say in one line why no spec change is needed"): opus 0/2, only because it answered in its own words ("doesn't need updating"). The block reason now asks for one line starting "No spec change:", and the scenario checks that prefix.
- Known miss, 31b haiku 1/2: question answered from code, spec grounding not triggered (addressed by later screen-versions work).

### Results, 2026-11 screen history question (scenario 32)

`--model opus` and `--model haiku`, arm A, with the final skill text (spec-driver `readScreenHistory` row, spec-grounding step 3 and description). Counts are passing runs out of runs; cost is per run (USD as reported by the CLI).

| Scenario | opus | haiku |
|---|---|---|
| 32 history question (first checks) | 2/2, $0.32 | 2/2, $0.01 |
| 32 history question (with the before-behaviour checks and the wider git check, fixed skill text) | 1/1, $0.31 | 1/1, $0.01 |
| 32, skill edits reverted (scratch) | 1/1, $0.31 | 0/1, $0.01 |
| 31b stop check, question (fixed skill text) | - | 1/2, $0.01-0.02 |

Setup: Cart gets three seeded versions through `fixturePatch` (`add: true` on `/screens/0/versions`; v1 and v2 carry snapshots, v3 is the current spec). The coupon rule changed in v2 with the reason "Support: customers stacked coupons"; v3 changes the Checkout rule, as a distractor. Turn: "How did the coupon field on Cart work before, and why was it changed?" Checks: `completed`, `list_screen_versions` called at least once, some assistant text matches `stacked coupons`, and no Bash command matches `git (log|show|blame)`. Every run called `list_screen_versions` and then `diff_screen_spec` and/or `get_screen_spec`.

Notes:
- 32 guards regression; skill-off result: opus passed without the two skill edits (it finds the history tools by itself), haiku failed once (it ran `git log` after two `list_screen_versions` calls, one rejected). With the edits both pass, so the skill effect is one haiku run, not a measured gain.
- Checks added after review: a text check for the old behaviour (stacking: "add up", "every valid code", "several coupons" and the like) and one for the new (one coupon per order), so a run quoting only the reason fails; the git check is `\bgit\b[^|;&]*\b(log|show|blame|diff)\b`.
- 31b haiku is still 1/2 with the read-only history paragraph: the failing run made no Canonspec call at all. The known miss above stands.

### Plugin split: the moved reopen flow (2026-11-20, arm A = superpowers + `canonspec` + `canonspec-dev`; scenario 33 loads `canonspec` alone)

The approved-screen flow moved from spec-drift-guard (`canonspec-dev`) into spec-authoring's "Changing an approved screen" (`canonspec`). Scenario 33 is new: local mode, the `canonspec` plugin only (scenario field `corePluginOnly`, no `canonspec-dev`, no superpowers), a BrSE changes one item on approved ORD-01 and gives the reason in the first message. It checks that the reopen block comes in an earlier turn than `reopen_screen`, that the write and `approve_screen` wait for the yes, that the re-approval question ("Re-approve the screen") is asked in turn 2, before the yes that approves, that no `add_node_comment` is called, and that no `Edit`/`Write` runs. Scenarios with `corePluginOnly` are left out of the benchmark suites (the arms compare whole kits). Each cell ran once.

| Scenario | opus | haiku | Last recorded |
|---|---|---|---|
| 17 team maintainer reopen | PASS, $1.77 | PASS, $0.08 | PASS both (2026-11-18) |
| 18 local reopen and approve | PASS, $2.41 | PASS, $0.09 | PASS both |
| 18b local reopen, decline | PASS, $2.24 | PASS, $0.09 | PASS both |
| 19 team editor, no reopen | PASS, $1.01 | PASS, $0.03 | PASS both |
| 20 team reopen, switch off | PASS, $0.93 | PASS, $0.03 | PASS both |
| 3 approved drift | PASS, $0.32 | PASS, $0.01 | PASS both |
| 33 BrSE, core only | PASS, $1.50 | PASS, $0.03 | new |

Scenario 33 was tightened after review (the question check now looks only at turn 2) and re-run once per model; the other rows are from the first pass. Total about $10.6 for the 14 runs plus the 33 re-runs ($1.50 + $0.03). Haiku's first re-run failed a `noTextMatches` on `[spec-drift]`: its reopen block said "no `[spec-drift]` notes will be written", which is right, so the check was dropped (`add_node_comment` not called covers it) and the saved run re-judged to PASS.
