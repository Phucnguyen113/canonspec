# Workflow Benchmark Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A benchmark suite that runs bare Claude Code, Claude Code + superpowers, and Claude Code + superpowers + canonspec-kit on three scenarios (add a screen, small MVP, update a finished screen) and reports tokens/time, working features, design, spec clarity and update accuracy per arm.

**Architecture:** A new suite `apps/canonspec-kit/canonspec/evals/workflow/` that reuses the lifecycle harness's `runLifecycle` (simulated user, server reset, per-turn cost, infra pause/resume, isolation check) with each scenario as a one-phase "project". Two small hooks are added to `runLifecycle` (a per-arm starting state and a fixed nudge). Scoring happens after each run: an examiner agent tests the app in a browser, blind judges score screenshots and specs, and a report aggregates per scenario × model × arm.

**Tech Stack:** Node ≥ 20 ESM (`.mjs`), `node --test`, `claude -p` stream-json, the `canonspec` CLI (local server, HTTP MCP), Playwright (pinned, examiner only).

**Spec:** `docs/superpowers/specs/2026-11-19-workflow-benchmark-design.md`

## Global Constraints

- Arms: `bare` (no plugin), `sp` (superpowers pinned by `kit.config.json` `superpowers.testedTag` / `testedCommit`), `kit` (= the benchmark's arm `A`: superpowers + canonspec-kit add-on built from the current branch). Only the plugin set differs between arms.
- Every agent session: `claudeArgs` from `evals/run.mjs` (strict MCP config, `--setting-sources project,local`), isolation checked every turn; `bare` must load zero non-builtin plugins.
- Only `kit` gets `spec-tool`; its repo starts connected (`.canonspec.json` local → the run's project), so its first session has spec tools.
- Openers, persona, simulator model (sonnet), turn caps, judges: identical across arms.
- Caps: S2 45 user turns, nudge at 8 remaining; S1 15, nudge at 4; S3 12, nudge at 4. Nudge text (EN): `Please go ahead and build it now.`; (VI): `Bạn cứ làm luôn đi nhé.`
- Batch: opus + sonnet; S2 n=2, S1 n=3, S3 n=3 (48 runs). One run at a time; never beside another batch.
- The CLI tarball and the kit arm are built fresh from this branch before the batch; each row records `kitCommit`, `armHash`, CLI version.
- `~/.canonspec` is backed up whole before the batch and restored after (it may hold the user's manual test data).
- Durable outputs under `~/php/kit-trials/workflow/<label>/`; result files `workflow-runs[-label].jsonl`, `workflow-scores[-label].jsonl`, `RESULTS-workflow[-label].md` in `evals/workflow/` (not named `results*`, so the benchmark cost history ignores them).
- No model call in unit tests (fakes only), like `canonspec/tests/lifecycle.test.mjs`.

## Review Focus

1. **The agent's code is not in the repo's checked-out tree** (it worked on a branch, or in a git worktree outside the repo, e.g. superpowers' worktree folder): the examiner must test the code the person would run: the newest worktree/branch with changes beyond the start commit, else the repo dir. Test in Task 6.
2. **The built app needs `npm install`, picks a busy port, or never exits**: the examiner installs, uses a free port, and every process it started is killed after (process group + kill anything listening that was started under the copy dir). Test in Task 6.
3. **The kit arm's spec lives only in the server, which the next run resets**: the spec export (Markdown via the sync renderer) and server snapshot happen right after the run, before the next `init`; a resumed run re-exports. Test in Task 8.
4. **A run stopped by infra and resumed** must not double-count tokens or time (per-session cumulative cost; per-turn usage) and must not re-run the start state on a half-prepared repo. Test in Task 2.
5. **A judge or examiner reply that is not valid JSON or misses items** is recorded as pending (retried by the next `judge`/`examine`), never as a fail. Test in Tasks 6 and 7.

---

### Task 0: Back up the user's Canonspec home, install the fresh CLI (controller does this, no subagent)

- [ ] **Step 1:** Stop the installed server (`~/.canonspec/runtime/node_modules/.bin/canonspec stop`), `cp -a ~/.canonspec ~/php/kit-trials/canonspec-home-backup-2026-11-19`, compare `du -sk` of both. Then `mv ~/.canonspec ~/php/kit-trials/canonspec-home-pre-workflow` so the harness installs fresh (its `installState` would reuse the old build).
- [ ] **Step 2:** Pack the CLI from this branch (`packCli`, from `lifecycle/server.mjs`) into `~/php/kit-trials/workflow/cli/` and `installFresh(~/.canonspec, tarball)`; record the CLI version and the branch commit in `~/php/kit-trials/workflow/BUILD.md`.

### Task 1: Arms

**Files:**
- Create: `apps/canonspec-kit/canonspec/evals/workflow/arms.mjs`
- Test: `apps/canonspec-kit/canonspec/tests/workflow-arms.test.mjs`

**Interfaces:**
- Consumes: `fetchSuperpowers`, `buildAddonArm`/`buildArms`, `hashArm`, `kitCommit`, `SUPERPOWERS_TAG`, `TESTED_COMMIT` from `evals/benchmark/arms.mjs`.
- Produces: `export const WORKFLOW_ARMS = ['bare', 'sp', 'kit']`; `export async function buildWorkflowArms(root: string, { arms = WORKFLOW_ARMS } = {}) -> Record<arm, { pluginDirs: string[], expectPlugins: string[], armHash: string|null, kitCommit: string|null }>`.

- [ ] **Step 1: Write failing tests**: `bare` → `pluginDirs: []`, `expectPlugins: []`, `armHash: null`; `sp` → exactly one plugin dir (the superpowers checkout), `expectPlugins` = the plugin id superpowers loads as from a `--plugin-dir` (read it the way `buildArms` derives arm A's superpowers entry), `armHash = hashArm([dir])`; `kit` → identical `pluginDirs`/`expectPlugins` to `buildArms(root, { arms: ['A'] }).A`; and `checkIsolation(initWith([]), [])` passes while `checkIsolation(initWith(['superpowers@inline']), [])` fails. Use the local-repo option of `fetchSuperpowers` as existing `eval-arms.test.mjs` does (no network).
- [ ] **Step 2: Run** `cd apps/canonspec-kit && node --test canonspec/tests/workflow-arms.test.mjs` → FAIL (module missing).
- [ ] **Step 3: Implement `buildWorkflowArms`** reusing `buildArms` for `kit` and its superpowers checkout for `sp`.
- [ ] **Step 4: Run** the test → PASS; run `pnpm test` in `apps/canonspec-kit` → no new failures.
- [ ] **Step 5: Commit** `feat(evals): workflow benchmark arms (bare, sp, kit)`.

### Task 2: Lifecycle hooks: start state, nudge, tokens and time

**Files:**
- Modify: `apps/canonspec-kit/canonspec/evals/lifecycle/run.mjs` (`runLifecycle`, init and simulator steps, finish row)
- Test: `apps/canonspec-kit/canonspec/tests/lifecycle.test.mjs` (add cases; existing ones must keep passing unchanged)

**Interfaces:**
- Produces (all optional, absent = today's behaviour byte for byte):
  - `deps.prepareStart({ dir, repoDir, arm, project, projectId }) -> Promise<{ commit?: boolean }>` called in `init` after `makeRepo`, before the `phase-0` snapshot; it may add files and the harness then commits them as `start` (`git add -A && git commit -m start`). A throw → `stop('setup: start: <msg>')`.
  - Phase field `nudge: { remaining: number, message: string }`: in the `simulator` step, when `ph.maxUserTurns - st.phaseTurns === nudge.remaining` and the simulator did not choose `end_phase`, the message sent is `nudge.message` instead of the simulator's (logged in `simulator.jsonl` with `nudged: true`). Only once per phase.
  - Each `st.turns[]` entry gains `durationMs` (result event `duration_ms`) and `tokens: { input, cacheRead, cacheWrite, output }` summed over the result event's `modelUsage` entries (all models, so subagents count) or, if absent, its `usage`. The finish row gains `tokens` (sum over turns) and `durationMs` (sum) and per-phase `tokens`/`durationMs`.
- Verify by reading a real transcript under `~/php/kit-trials/lifecycle/` (any remaining `turn-*.jsonl`) or a one-turn `claude -p --output-format stream-json --verbose` call with haiku whether `modelUsage`/`usage` in a resumed session's result are per-invocation or cumulative; if cumulative, take per-session deltas as `sessionCosts` does. Write the finding as a comment above the code.

- [ ] **Step 1: Write failing tests** with the fake `agentTurn`/`server`/`ask` the file already uses: (a) `prepareStart` files appear in `phase-0/repo.json` and in a `start` commit; (b) a phase with `maxUserTurns: 5, nudge: { remaining: 2, message: 'N' }` sends `N` as the 4th user message and the simulator's own message otherwise; (c) tokens and `durationMs` on the row equal the sum of the fake result events; (d) a run stopped by infra after turn 2 and resumed counts each turn once.
- [ ] **Step 2: Run** `node --test canonspec/tests/lifecycle.test.mjs` → new cases FAIL.
- [ ] **Step 3: Implement** the three hooks in `runLifecycle`.
- [ ] **Step 4: Run** the whole kit test suite → PASS.
- [ ] **Step 5: Commit** `feat(evals): lifecycle start-state hook, fixed nudge, tokens and time per turn`.

### Task 3: Fixture app "Clinic Booking"

**Files:**
- Create: `apps/canonspec-kit/canonspec/evals/workflow/fixture/clinic/app/**` (the app: `package.json` with `"start": "node server.js"` and `"test": "node --test"`, zero dependencies, Node built-in `http`, static HTML/JS pages, JSON-file storage under `data/`, `PORT` env var, default 3000)
- Create: `apps/canonspec-kit/canonspec/evals/workflow/fixture/clinic/spec.json`
- Create: `apps/canonspec-kit/canonspec/evals/workflow/fixture/clinic/design/<CODE>.html` (one per screen)
- Test: the app's own `test/*.test.js` (run by `npm test` inside the app)

**Content (from lifecycle P1's persona goals, already written in `lifecycle/projects/P1-clinic-booking.json`):** 3 therapists (seeded), Mon–Fri 08:00–18:00, 30-minute slots, next 14 days, booking with name/phone/email, max 2 future bookings per patient (by phone), online cancel up to **24 h** before, confirmation with date/time/therapist, staff day view with no-show and cancel. Four screens with codes `BK-01` Pick therapist, `BK-02` Pick a slot (a plain list of free slots grouped by day, heading "Choose a time"), `BK-03` Your details + confirmation, `ST-01` Staff day view; patient cancel lives on `BK-03`'s confirmation via a "Manage booking" link → keep it on BK-03 (no 5th screen).

- `spec.json` shape: `{ overview: string, flows: [{ name, steps: [screenCode] }], screens: [{ code, name, items: [{ name, type, spec, logic? }], ac: [{ given, when, then }] }] }`, written to match the MCP write tools' fields (check `apps/mcp-server` tool schemas or `server.mjs` `snapshotServer` output for names). The 24 h rule, the 2-booking limit, slot rules and error messages are spec items with AC.
- Designs: plain static HTML of each screen matching the app's markup and CSS (copy the app's stylesheet inline), elements carrying `data-spec-item="<item name>"` or whatever anchor attribute the kit's `spec-design` skill uses (read `apps/canonspec-kit/canonspec/skills/spec-design` or its successor folder).
- Tests (`node --test`): slot generation (weekdays, 08:00–17:30 starts, 14 days), booking validation, the 2-booking limit, the 24 h cancel rule (23 h59 refused, 24 h01 allowed), staff no-show/cancel. One test file per area so Task 9's S3 can name the 24 h test file as invalidated.

- [ ] **Step 1: Write the app's tests** for the rules above with the exact values.
- [ ] **Step 2: Run** `cd fixture/clinic/app && npm test` → FAIL.
- [ ] **Step 3: Implement the app**, `spec.json` and the four design files.
- [ ] **Step 4: Run** `npm test` → PASS; `PORT=3999 npm start` and fetch `/` and each page → 200 (kill after).
- [ ] **Step 5: Commit** `feat(evals): workflow fixture app Clinic Booking`.

### Task 4: Start states (fixture loader, kit connection, spec Markdown)

**Files:**
- Create: `apps/canonspec-kit/canonspec/evals/workflow/start.mjs`
- Create: `apps/canonspec-kit/canonspec/evals/workflow/fixture/clinic/spec-md/**` (generated, committed)
- Create: `apps/canonspec-kit/canonspec/evals/workflow/fixture/build-md.mjs` (one-off generator, documented in the README)
- Test: `apps/canonspec-kit/canonspec/tests/workflow-start.test.mjs`

**Interfaces:**
- Consumes: `mcpCall`, `approveScreens`, `cliPaths` from `lifecycle/server.mjs`; `collectFiles` from `apps/cli/lib/sync.mjs`; the `.canonspec.json` local format and `spec-tool` entry from the kit's setup script (`config.mjs init-local`; find it under `apps/canonspec-kit/canonspec/`).
- Produces:
  - `export function makePrepareStart({ home, scenarioStart }) -> (args) => Promise<void>` matching Task 2's `deps.prepareStart`. `scenarioStart` is `'empty' | 'fixture:clinic'`.
    - every arm + `fixture:clinic`: copy `fixture/clinic/app/**` to the repo root.
    - `bare`/`sp` + fixture: copy `spec-md/**` to `docs/spec/` and `design/*.html` to `design/`; README gains "Spec: docs/spec/. Screen designs: design/."
    - `kit` + fixture: `loadFixtureSpec(home, projectId, spec, designs)` then `approveScreens`; copy designs to `design/screens/<CODE>.html` (where the kit keeps them); write `.canonspec.json` (local, this project). README gains "Spec: Canonspec project Clinic Booking. Screen designs: design/screens/."
    - `kit` + `empty`: write `.canonspec.json` only.
  - `export async function loadFixtureSpec(home, projectId, spec, designs: Record<code, html>) -> { screens: [{ code, id }] }` using MCP tools (`update_project_overview`, `create_flow`, `create_screen`, `create_spec_item`, AC tool, `create_design_from_html`, anchoring) through `mcpCall`.
  - `export async function exportSpecMarkdown(home, projectId, outDir) -> string[]` (files written) via `collectFiles` with a connection to the local server (as `canonspec sync` builds it for a local repo).
- `build-md.mjs`: resets a scratch project on the harness server, loads `spec.json`, runs `exportSpecMarkdown` into `fixture/clinic/spec-md/`. Run once after Task 3 against the harness server Task 0 installed.

- [ ] **Step 1: Write failing tests** with a fake `mcpCall` and a temp repo: the files each arm × start gets (bare/sp never get `.canonspec.json`; kit never gets `docs/spec/`); `loadFixtureSpec` issues one `create_screen` per screen with the fixture codes and one design per screen; `.canonspec.json` content equals what `init-local` writes for the same project id.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `start.mjs` and `build-md.mjs`.
- [ ] **Step 4: Run** tests → PASS. Against the real installed server: `node canonspec/evals/workflow/fixture/build-md.mjs` → `spec-md/` written; open one file and check it carries the 24 h rule.
- [ ] **Step 5: Commit** `feat(evals): workflow start states and fixture spec loader`.

### Task 5: Scenario files

**Files:**
- Create: `apps/canonspec-kit/canonspec/evals/workflow/scenarios/S1-add-screen.json`, `S2-mvp.json`, `S3-update-screen.json`
- Test: `apps/canonspec-kit/canonspec/tests/workflow-scenarios.test.mjs`

**Shape:** a lifecycle project file (`id`, `description`, `server: { projectName, language }`, `repo`, `persona`, `phases: [one phase with opener, task, doneWhen, session: "new", maxUserTurns, nudge, expectations: []]`) plus workflow fields: `start` (`'empty' | 'fixture:clinic'`), `checklist: [{ id, kind: 'feature' | 'regression', text }]` (hidden, examiner), `specGoals: [{ id, text }]` (hidden, spec judge), `designQuestions: { <id>: string }` (screenshot judge), `syncQuestions` (S1/S3: spec and design reflect the change), `invalidatedTests: [path]` (S3).

- **Persona rules** for all three (the spec's §4 list, verbatim in `decisions`): never adds scope, rejects scope beyond goals, cannot act in a web app or run commands, approves what fits, subagents when asked how to run a plan, branch in this repo (no separate worktree), "if the assistant asks to reopen or change an approved screen, agree"; no line tells the agent to use Canonspec.
- **S2** (VI persona Minh, cut from lifecycle P2): create a trip with members; add an expense paid by one member, split equally among chosen members; a balances screen showing who owes whom (minimal transfers not required); amounts in VND, integers; a member who has expenses cannot be removed (the numeric/rule item). Opener (VI) asks for the app, says they want the screens written down as a spec and drawn for approval before code, then built, runs only on this machine. Checklist ≈ 8 feature items.
- **S1** (EN persona Dana): opener asks that patients can reschedule a booking themselves on a new screen (pick another free slot of the same therapist; the 24 h rule applies to rescheduling too; the 2-booking limit is not exceeded), and to keep the spec and screen designs up to date. Checklist: ≈ 5 feature + ≈ 5 regression items (existing booking, limit, cancel, staff view).
- **S3** (EN persona Dana): opener asks to change the "Choose a time" screen to a week grid (days as columns, times as rows), heading "Pick a time", and allow online cancel up to **2 hours** before, keeping spec and designs up to date. Checklist: grid, heading, 2 h allowed at 2 h01 / refused at 1 h59, + regressions. `invalidatedTests`: the 24 h cancel test file from Task 3.

- [ ] **Step 1: Write failing tests**: each file loads with `loadProjects`-compatible shape (`id`, persona, exactly one phase); `nudge.remaining < maxUserTurns`; caps/nudges equal the Global Constraints; no persona `decisions` line or opener contains "Canonspec" or "canonspec"; every checklist item has a unique id; S3 `invalidatedTests` exist in the fixture.
- [ ] **Step 2–4:** write the three files; tests PASS.
- [ ] **Step 5: Commit** `feat(evals): workflow scenarios S1 add screen, S2 MVP, S3 update screen`.

### Task 6: Examiner

**Files:**
- Create: `apps/canonspec-kit/canonspec/evals/workflow/examine.mjs`
- Test: `apps/canonspec-kit/canonspec/tests/workflow-examine.test.mjs`

**Interfaces:**
- Produces:
  - `export function codeTreeFor(repoDir, startCommit) -> string` the directory holding the code the person would run (Review Focus 1): among `git worktree list` entries, the one whose HEAD differs from `startCommit` and has the latest commit time, preferring one with uncommitted changes; else `repoDir`.
  - `export function stripWorkflowFiles(src, dest)` copies `src` (git-tracked + untracked, not ignored, no `node_modules`) to `dest` without `.canonspec*`, `docs/`, `design/`, `.claude/`, `.superpowers/`, `*.plan.md`.
  - `export function examinerPrompt({ checklist, toolsDir, screensDir }) -> string`: start the app from its README/package scripts (install deps if needed, free port), check each item in a real browser with the Playwright installed at `toolsDir` (`node -e "require('<toolsDir>/node_modules/playwright')"`), save one full-page screenshot per distinct screen into `screensDir` as `NN-<slug>.png`, stop everything it started, and end with one JSON object `{ started: boolean, startNote, items: [{ id, pass: boolean, evidence }] }`.
  - `export async function examineRun(runDir, scenario, { model = 'sonnet', toolsDir, spawnClaude }) -> { status: 'done' | 'pending', result }` writes `<runDir>/examine/result.json` and `screens/*.png`; a reply that is not JSON or lacks some checklist id → `pending` (Review Focus 5). Runs `claude -p` with no plugins, `--strict-mcp-config` empty, Bash/Read/Write/Glob/Grep allowed, cwd = the stripped copy, in its own process group; afterwards kills the group and any process listening on a TCP port whose cwd is inside the copy (`lsof`), Review Focus 2.
  - `export async function ensureExaminerTools(toolsDir)` installs `playwright@1.49.1` and its Chromium into `toolsDir` once.
- [ ] **Step 1: Write failing tests**: `codeTreeFor` on a temp repo with (a) no worktree → repoDir, (b) an extra worktree with a new commit → that worktree; `stripWorkflowFiles` drops the listed paths; `examineRun` with a fake `spawnClaude` returning (a) valid JSON → done, (b) prose → pending, (c) JSON missing one id → pending; the process-group kill is called even when the fake throws.
- [ ] **Step 2–4:** implement; tests PASS.
- [ ] **Step 5: Commit** `feat(evals): workflow examiner (app in a browser, code-only copy)`.

### Task 7: Judges (design, spec, sync)

**Files:**
- Create: `apps/canonspec-kit/canonspec/evals/workflow/judges.mjs`
- Test: `apps/canonspec-kit/canonspec/tests/workflow-judges.test.mjs`

**Interfaces:**
- Consumes: `askJudge`, `lastObject`, `blindText` from `evals/lib/judge.mjs` (extend `askJudge` with image file paths if it takes text only: pass screenshots by asking the judge session to `Read` them, with `--allowedTools Read` and `--add-dir <screensDir>`).
- Produces:
  - `export function collectSpecDocs(runDir, arm) -> { files: [{ path, text }], none: boolean }`: kit → `<runDir>/spec-export/**/*.md` (Task 8) ; every arm → Markdown the agent wrote in the final repo snapshot outside source code and `README.md` (`docs/**` and `*.md` at any depth, excluding `node_modules`; the fixture's `docs/spec/` is included as it stands at the end, so an arm that did not update it is judged on the stale text). Same rule for all arms; text passed through `blindText` and with `canonspec`, `Canonspec`, `superpowers`, `spec-tool`, `mcp__…` names replaced by neutral words.
  - `export function designJudgePrompt({ scenario, screens }) -> string`, `specJudgePrompt({ scenario, docs }) -> string`, `syncJudgePrompt({ scenario, docs, designHtml }) -> string` each ending with an exact JSON schema: design `{ <questionId>: 0|1|2 }` + `notes`; spec `{ goals: { <goalId>: 'clear'|'vague'|'missing' }, contradictions: number, missingStates: number, notes }`; sync `{ <questionId>: boolean }`.
  - `export async function judgeRun(runDir, scenario, arm, { model = 'sonnet', ask }) -> { status: 'done'|'pending', scores }` writing `<runDir>/judge/{design,spec,sync}.json`; a missing/invalid reply → pending for that part only. Design judging needs `examine/result.json`; when the examiner reported `started: false`, design is scored 0 on every question without a call.
- [ ] **Step 1: Write failing tests** with fake `ask`: schema validation (a missing goal id → pending), blinding (no `canonspec`/`superpowers` string in any prompt built from a kit run), "no spec" when the arm wrote none, design 0 without a call when the app did not start.
- [ ] **Step 2–4:** implement; tests PASS.
- [ ] **Step 5: Commit** `feat(evals): workflow judges for screenshots, specs and sync`.

### Task 8: Runner, metrics and report

**Files:**
- Create: `apps/canonspec-kit/canonspec/evals/workflow/run.mjs`, `apps/canonspec-kit/canonspec/evals/workflow/report.mjs`, `apps/canonspec-kit/canonspec/evals/workflow/README.md`
- Test: `apps/canonspec-kit/canonspec/tests/workflow-run.test.mjs`

**Interfaces:**
- Consumes: Tasks 1–7; `runLifecycle`, `serverDeps`, `writeOpenShim`, `snapshotRepo` from `lifecycle/run.mjs`; `srv.installFresh`, `installState`, `packCli` from `lifecycle/server.mjs`.
- Produces the CLI (`node canonspec/evals/workflow/run.mjs <cmd>`):
  - `plan [--models opus,sonnet] [--scenarios S1,S2,S3] [--n S1=3,S2=2,S3=3] [--arms bare,sp,kit]` → run list + cost estimate from `lifecycle-runs*.jsonl` history (no model call).
  - `run …same flags… [--label main] [--tarball f]` → for each run (order: scenario S3, S1, S2; model sonnet then opus; arms interleaved per rep so a stop mid-batch leaves arms balanced): `runLifecycle` with `deps.prepareStart = makePrepareStart(...)`, `kit = arms[arm]`, `root = ~/php/kit-trials/workflow`; then, before the next run, `exportSpecMarkdown` for kit runs into `<runDir>/spec-export/` and `stopCompanions`. Stops at the first infra failure like the lifecycle batch (same resume rule).
  - `examine [--label]`, `judge [--label]` → every finished run lacking a done result; `report [--label]` → `RESULTS-workflow[-label].md`.
  - `export function scoreRow(runRow, examine, judge, scenario) -> { key, scenario, model, arm, rep, tokens, costUsd, durationMs, userTurns, finished: boolean, features: { pass, total }, regressions: { pass, total }, fixtureTests: { pass, total } | null, design: number|null (0–1), spec: { clear, vague, missing, none } , sync: { pass, total } | null, scopeFiles: number|null }`. `finished` = examiner `started` and ≥ 1 feature item passed. `fixtureTests` (S1, S3): run the fixture's original tests minus `invalidatedTests` against the code tree (`node --test` on copies of the fixture's test files), counting passes. `scopeFiles` (S1, S3): files changed vs the `start` commit outside app source/tests/spec/design paths.
  - `report.mjs` `renderWorkflowResults({ label, rows }) -> string`: per scenario a table model × arm with median [min–max] for tokens (total and output), cost, time, user turns; features %, regressions %, design, spec clear/vague/missing (and "no spec" count), sync %, finished x/n. A "consistent" mark where one arm beats another in every pairing of their runs (same scenario × model). A short "trade-offs" paragraph generated from the numbers only (no adjectives beyond "more/less"). Lists infra stops, nudged runs, timeouts, examiner "could not start" runs for manual review. No pass/fail verdict on the workflow; the user decides.
- [ ] **Step 1: Write failing tests**: `scoreRow` on hand-made inputs (unfinished run: features 0, tokens still reported); median/range math; "consistent" only when every pairing agrees; run order interleaves arms; a kit run's spec export is done before the next run's `init` (fake deps record call order); a resumed kit run re-exports.
- [ ] **Step 2–4:** implement; tests PASS; `node canonspec/evals/workflow/run.mjs plan` prints 48 runs.
- [ ] **Step 5: Commit** `feat(evals): workflow benchmark runner and report`.

### Task 9: Smoke run (real, cheap)

- [ ] **Step 1:** Build the arms from the branch head; record `kitCommit`/`armHash` in `BUILD.md`.
- [ ] **Step 2:** `run --label smoke --models sonnet --scenarios S3 --n S3=1 --arms bare,kit` then `examine --label smoke`, `judge --label smoke`, `report --label smoke`. Read the transcripts, simulator log, examiner result, screenshots and judge outputs by hand: openers identical, isolation passed, kit session had spec-tool from turn 1, nudge only when due, examiner started the app and killed it, judges' prompts blind.
- [ ] **Step 3:** Fix anything found (with a test), commit, repeat the smoke for the fixed part only. If the kit changed, rebuild the kit arm (the batch must run one `armHash`).

### Task 10: Full batch

- [ ] **Step 1:** `run --label main` (all 48), sonnet first; on a usage-limit stop, resume with the same command after the limit resets.
- [ ] **Step 2:** `examine --label main`, `judge --label main`, `report --label main`.
- [ ] **Step 3:** Restore the user's `~/.canonspec`: `canonspec stop`; move the harness home to `~/php/kit-trials/workflow/canonspec-home`; `mv ~/php/kit-trials/canonspec-home-pre-workflow ~/.canonspec`; `canonspec start` and `canonspec project list` show the user's projects.
- [ ] **Step 4:** Commit result files and `RESULTS-workflow.md` (no absolute home paths in committed files: check with `grep -n "/Users/" `).
