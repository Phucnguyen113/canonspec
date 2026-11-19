# Workflow benchmark

Claude Code without plugins (`bare`), with superpowers (`sp`) and with superpowers + canonspec-kit (`kit`), on the same tasks. Spec: `docs/superpowers/specs/2026-11-19-workflow-benchmark-design.md`.

## Start states (`start.mjs`)

`makePrepareStart` is the lifecycle runner's `deps.prepareStart`. The start is the scenario's `start` field (or `scenarioStart` when given):

| start | `bare`, `sp` | `kit` |
|---|---|---|
| `empty` | the scenario's own files | the same, plus `.canonspec.json` (local mode, this run's project) |
| `fixture:clinic` | `fixture/clinic/app/` at the repository root; `fixture/clinic/spec-md/` in `docs/spec/`; the designs in `design/<CODE>.html`; README: "Spec: docs/spec/. Screen designs: design/." | the same app; `spec.json` loaded into the run's Canonspec project with the MCP tools (`loadFixtureSpec`; the project must write in `en` only); the designs pushed with each item's `data-spec-id`, every anchor confirmed as a person confirms it on the board (the UI's `bulkConfirmAnchors`), every screen approved; the same design files in `design/screens/<CODE>.html`; `.canonspec.json`; README: "Spec: Canonspec project Clinic Booking. Screen designs: design/screens/." |

`.canonspec.json` is written by the setup script's own `writeLocalRepoConfig` (what `config.mjs init-local` writes: `sync` unset, listed in `.git/info/exclude`, so the `start` commit leaves it out). The `spec-tool` entry is the runner's: a session started after the file exists gets it.

## Fixture spec Markdown (`fixture/build-md.mjs`)

`fixture/clinic/spec-md/` is generated, then committed: `spec.json` and the designs loaded into a scratch project exactly as the kit start does, anchors confirmed, screens approved, then exported with the renderer `canonspec sync` uses (`exportSpecMarkdown`: `collectFiles` against the local server), less the "generated, do not edit" notice at the top of each file. So both forms of the fixture say the same thing, screen statuses included. After changing `spec.json` or a design:

```sh
cd apps/canonspec-kit
node canonspec/evals/workflow/fixture/build-md.mjs [--canonspec-home <dir>]
```

It needs a server the lifecycle harness installed (default `~/.canonspec`, marked by `lifecycle-harness.json`), resets it to its empty baseline, and refuses any other home.

## Examiner (`examine.mjs`)

After a run, `examineRun(runDir, scenario, { toolsDir })` checks the scenario's hidden `checklist` in a real browser. A separate `claude -p` session runs it (sonnet; no plugins; an empty `--strict-mcp-config`; only Bash, Read, Write, Glob and Grep). It runs in its own process group with cwd in a neutral temp directory, because run directories carry the arm's name.

- **Code examined:** `codeSourceFor` picks the worktree with code commits past the `start` commit or uncommitted code changes. When several qualify, the one changed most recently wins. Changes to workflow files (plans, spec notes, designs) do not count. If no worktree qualifies, it picks `<runDir>/repo`. A local branch checked out in no worktree wins instead when it has newer code commits that the chosen tree lacks; this happens when the agent committed on a feature branch and then checked out main again without merging. That branch is copied through a temporary `git worktree add --detach`, removed afterwards. A worktree whose folder was deleted without `git worktree prune` does not count as checking its branch out. Git paths are read with `core.quotePath=false`, so a non-ASCII plan or spec file name is still recognised as a workflow file.
- **The copy:** `stripWorkflowFiles` copies the tracked and untracked files. It leaves out `node_modules`, ignored files, `.canonspec*`, `docs/`, `design/`, `.claude/`, `.superpowers/`, `*.plan.md` and any path that names a plugin. It also drops Markdown and `.gitignore` lines that name a plugin or point into `docs/` or `design/`. A link to something inside the tree becomes a copy of its target; a link out of the tree is dropped.
- **Frozen clock:** "now" is fixed, by default at the Monday 08:45 local time of the week after the examination (`fakeNow`). In the browser, Playwright `context.clock.setFixedTime` always sets that instant. On the server, only when a checklist item is marked `timeDependent: true` (S1 and S3 have such items, S2 none), the prompt asks for `fake-clock.cjs`, loaded with `NODE_OPTIONS=--require …` and `FAKE_NOW`, so `Date.now()`, `new Date()` and `Date()` return that instant and explicit dates are untouched (Node apps only). If the app does not start with the preload but starts without it, the examiner starts it without it and says so in `startNote`, as for an app that is not a Node app.
- **Output:** `<runDir>/examine/result.json` holds `{ status: 'done'|'pending', reason?, fakeNow, startCommit, codeTree, codeBranch, costUsd, screens, started, startNote, items: [{ id, status: 'pass'|'fail'|'not_checkable', evidence }] }`. It sits beside `screens/NN-<slug>.png` (one per screen, for the design judge), `prompt.md` and `transcript.jsonl`. The result is `pending` and is examined again when the reply is not JSON, lacks a checklist id, the session was not isolated, claude failed for infrastructure reasons, or the app started and no screenshot was saved. An app that did not start fails every item (`manualReview: true`).
- **Cleanup:** after the session, the harness kills the process group and every process whose cwd is inside the examination's temp directory (`lsof -d cwd`). If the copy cannot be made, the result is `pending`. `killLeftProcesses(dir, { repoDir })` does the same for what a run's agent left running: every process with its cwd in `dir` or in a worktree of `repoDir` outside it.
- **Tools:** `ensureExaminerTools(dir)` installs `playwright@1.49.1` and its Chromium (`dir/browsers`) once and copies `fake-clock.cjs` there. The default is `~/php/workflow-bench/examiner-tools` (`EXAMINER_TOOLS_DIR`). That path appears in the examiner's prompt, so it names no arm or plugin.

## Runner (`run.mjs`)

**Ask the user before each batch.** `run`, `examine` and `judge` make model calls billed to the user's subscription; `plan` and `report` make none. One run at a time, never beside another batch (one server, reset per run).

```sh
cd apps/canonspec-kit
node canonspec/evals/workflow/run.mjs plan    [--models opus,sonnet] [--scenarios S1,S2,S3] [--n S1=3,S2=2,S3=3] [--arms bare,sp,kit] [--history <lifecycle-runs.jsonl,…>]
node canonspec/evals/workflow/run.mjs run     …same flags… [--label main] [--tarball <canonspec.tgz>]
node canonspec/evals/workflow/run.mjs examine [--label main]
node canonspec/evals/workflow/run.mjs judge   [--label main] [--judge-model sonnet]
node canonspec/evals/workflow/run.mjs report  [--label main] [--remeasure]
```

- **plan** prints the runs (48 with the defaults) and an estimate: earlier workflow runs of the same scenario × model when there are some, else half the user-turn cap to the full cap × the model's agent + simulator cost per user turn in earlier lifecycle runs, else the single-turn eval mean (agent only, with a warning: far too low). The examiner and judges are not in the estimate.
  - Workflow history: only the target label's `workflow-runs[-label].jsonl` (`--label`, default main): a smoke batch or another label never sets the estimate.
  - Lifecycle history: `lifecycle-runs*.jsonl` under `evals/` plus the `--history <file,…>` files. Those result files are not committed, and the useful ones are in the feat.canonspec-kit worktree (`apps/canonspec-kit/canonspec/evals/lifecycle/lifecycle-runs*.jsonl`). When neither gives a usable run, `plan` looks for them in the repository's other worktrees (`git worktree list`). It prints the files it used.
- **run** uses the harness-owned server in `~/.canonspec` (`lifecycle-harness.json`): it reuses it when it is there (`--tarball` is then only noted), installs it from `--tarball` (or a fresh pack) when it is absent, and refuses a home it did not install. The arms are built with `buildWorkflowArms` (under `$TMPDIR/canonspec-workflow/<superpowers tag>`, or `--arms-dir`) and written to `<root>/<label>/arms.json`, with the CLI under `cli` (`{ version, tarball, tarballSha256 }` from the install marker); each run row records `cli: { version, tarballSha256 }`. Each run is `runLifecycle` with the scenario as the project and `makePrepareStart` as its start-state hook.
  - Each run gets its own temp folder, `TMPDIR=<real tmpdir>/wfb-XXXXXX` for its agent sessions (`runTmpdir`, `withRunTmpdir`): short and of the same length for every arm and model, since tools put Unix sockets there (tsx: `$TMPDIR/tsx-<uid>/<pid>.pipe`) and macOS cuts socket paths at 103 bytes. Its path is kept in `<runDir>/tmpdir.json` (a resumed run reuses it while it exists) and on the run row (`tmpDir`). It is removed once the run is recorded.
  - After each run, recorded or stopped by an infrastructure failure, every process the agent left running with its cwd in `<runDir>/repo`, in one of that repository's worktrees outside it, or in the run's temp folder (a dev server on port 3000) is killed before the next run starts (`killLeftProcesses`). The harness's own Canonspec server is never killed: any process whose command line names the data home (`~/.canonspec`: its CLI runtime, launcher, postgres) is kept (`harnessProcessFilter`); the examine sweep uses the same filter.
  - Order: S3, S1, S2; sonnet before opus; within a scenario × model rep by rep, the arms in turn (bare, sp, kit), so a batch stopped midway leaves the arms balanced.
  - Kit runs: right after the start state, the project is exported (`exportSpecMarkdown`) into `<runDir>/spec-export-start/` (redone whenever the start state is: an init retried after a failure never keeps an earlier attempt's export); right after the run, before the next run resets the server, into `<runDir>/spec-export/`. Each export is written whole or not at all, once. A recorded kit run without its end export (the batch stopped between) is exported when the batch is started again, while the server still holds its project; if another run has reset the server since, it is reported and its spec part stays pending.
  - The batch stops at the first infrastructure failure (an export failure too); the same command resumes, as in the lifecycle batch.
  - Time is the harness's wall clock per agent turn (`wallMs` on each turn, phase and run row), since the result event's `duration_ms` is missing for a turn stopped at the time limit.
- **examine** runs `examineRun` on every recorded run without a done `examine/result.json`, one at a time (installs the examiner's Playwright once). Before the first, it sweeps every run directory under `<root>/<label>` once (`sweepRunDirs`: processes left in the run directory or its repository's worktrees are killed), so a server an agent left on a port does not answer the examiner. Any process with its cwd there is killed, a terminal left open in a run directory included: close those before `examine` (and during `run`). **judge** runs `judgeRun` on every examined run whose judge parts are not all done. Both stop after 3 failures in a row (a limit or an outage) and resume where they stopped.
- **report** scores every recorded run (`scoreRow`) into `workflow-scores[-label].jsonl` and writes `RESULTS-workflow[-label].md`. It refuses a label whose rows of one arm have two different `armHash` values.

### Through usage limits (`run-until-done.mjs`)

`run`, `examine` and `judge` exit with code 3 when a limit or an outage stops them (the same command resumes). `run-until-done.mjs` runs one of them again after a wait whenever it exits with 3, until it exits 0, exits with another code (a usage error, a crash: it stops), or the attempts run out (then it exits 3). Each attempt is logged with its time. Ask the user first: every attempt makes model calls.

```sh
cd apps/canonspec-kit
node canonspec/evals/workflow/run-until-done.mjs --stage run|examine|judge [--wait-min 20] [--max-attempts 30] -- …run.mjs flags (--label, --n, …)…
```

Files: run directories under `~/php/kit-trials/workflow/<label>/<scenario>_<model>_<arm>_<rep>/` (the lifecycle layout plus `examine/`, `judge/`, `spec-export*/`, `measures.json`); `workflow-runs[-label].jsonl`, `workflow-scores[-label].jsonl` and `RESULTS-workflow[-label].md` here.

### Scores (`scoreRow`)

| Field | What |
|---|---|
| `tokens` | input, cacheRead, cacheWrite, output and their `total`, from the agent's result events |
| `costUsd`, `simulatorCostUsd` | API-equivalent cost; the simulator's is reported apart, never counted |
| `durationMs` | the run's `wallMs` (the result events' `durationMs` for rows without it) |
| `userTurns` | how often the person answered |
| `finished` | the examiner started the app and at least one feature item passed |
| `features`, `regressions` | `{ pass, fail, notCheckable, total }` over the checklist items of that kind; the report's percentage is pass / (pass + fail), not_checkable items listed apart |
| `fixtureTests` (S1, S3) | the fixture's own test files, copied over the examined code (the tree `codeSourceFor` picks, copied as the examiner copies it) and run with `node --test`, the scenario's `invalidatedTests` skipped by name (`--test-skip-pattern`); `total` is the fixture's own count, so a file that no longer loads fails all its tests. The code's `node_modules`, when it has one, is linked in; when it has none and its `package.json` declares dependencies, they are installed in the copy (`npm install --ignore-scripts`, 5 min). If that fails (offline), the tests are not run: `fixtureTests` is null, `depsMissing` is set and the run is listed for a look by hand. A test run stopped at the 2 min limit counts the passes until then and is listed too |
| `design` | the design judge's total / max (0–1) |
| `spec` | `{ clear, vague, missing, none }`; `none: true` for no spec |
| `sync` (S1, S3) | `{ pass, total }`: the sync statements the judge found true |
| `inSync` (S1, S3) | fully in sync: every feature item passed and every sync statement is true; null while the examination or the sync judge is missing (and for S2) |
| `scopeFiles` (S1, S3) | files changed in the examined code since the `start` commit outside the fixture app's own paths and the workflow's (`docs/`, `design/`, tool folders, plans); `.gitignore` files never count (superpowers adds `.worktrees` there) |
| `pending` | what is not scored yet (`examine`, `judge design`, `fixture tests`, `scope`, …) |

`fixtureTests`, `scopeFiles` and whether the run was nudged are kept in `<runDir>/measures.json` (`--remeasure` computes them again).

### Report (`report.mjs`)

Per scenario: a cost table (tokens total and output, cost, time, user turns: median [min–max] over the finished runs, finished x/n) and an outcome table (features, nothing broken, fixture tests, design, spec goals clear, in sync, files outside scope: median [min–max] over the runs that have the score; "no spec" and not-checkable counts; for S1/S3 "fully in sync", the runs with `inSync` true out of those with both scores), the simulator's cost apart, spec goal totals, consistent differences (one arm lower or higher than another in every pairing of their runs, same scenario and model), a trade-offs list of medians with "more", "less" or "same" only, and the runs that did not finish with their own numbers. Then the runs to look at by hand: infrastructure stops (paused and resumed), nudged runs, turns stopped at the time limit, apps the examiner could not start, fixture tests not run (dependencies could not be installed) or stopped at their time limit, code measures that failed, items the examiner could not check, and what is not scored yet. Each trade-off line starts with the two arms' finished counts. There is no verdict: the user decides.

## Judges (`judges.mjs`)

After the examiner (`run.mjs judge` runs it for every examined run), `judgeRun(runDir, scenario, arm, { model = 'sonnet' })` makes up to three `claude -p` calls (`askJudge`: no plugins, an empty `--strict-mcp-config`, no tools; the design judge may only Read its screenshots, `--add-dir`). It writes `<runDir>/judge/{design,spec,sync}.json` and, beside each, the prompt sent (`<part>-prompt.md`).

- **Source:** documents and designs are read from the code the examiner examined: `examine/result.json`'s `codeBranch`/`codeTree`, else `codeSourceFor`. For a worktree, the final snapshot's copy of it (`phase-N/files/<wi>/`) is used. For a branch checked out nowhere, its commit is used (`git show`).
- **Spec documents** follow the same rule for every arm. They are every `*.md` in that source except the root `README.md`, `CLAUDE.md`/`AGENTS.md`, dot folders and `node_modules`. The fixture's `docs/spec/` is judged as it stands at the end. The kit arm adds `<runDir>/spec-export/**/*.md`, shown as `docs/spec/<file>`.
- **"No spec":** the run added no spec content to its start, and the start had none. The repository is compared with phase-0; the kit export with `spec-export-start/`, whitespace normalised, where a start "has a spec" if it holds a screen file. "No spec" is reported, not scored as zero. A kit run without either export is pending.
- **Designs:** every `*.html` under `design/`, shown as `design/<file>`, with kit-only `data-spec-id` attributes removed.
- **Blinding:** every text goes through `neutralText`:
  - `blindText` first;
  - "Generated by" banners are removed;
  - `mcp__…__tool` and `spec:tool` become "a tool";
  - Canonspec becomes "the spec", superpowers becomes "workflow", and `spec-tool` becomes `spec-server`;
  - `docs/superpowers/` becomes `docs/`, `design/screens/` becomes `design/`, and `.canonspec` becomes `.spec`.

  Screenshots are copied to a neutral temp directory, because run directories carry the arm's name.
- **Length:** documents are capped at 60k characters. The spec comes first, and within it what the run changed comes first. A document that does not fit is cut; the prompt and `inputs` name what was cut or omitted. Designs are capped at 60k characters as well; over the limit they first lose their `<style>` blocks.
- **Parts:**
  - **design:** 0–2 per `designQuestions` id, from the screenshots. Every question scores 0 with no call when the examiner reported `started: false`. The part is pending while the examination is missing or pending, or when it saved no screenshot.
  - **spec:** `specGoals` rated clear, vague or missing, plus counts of contradictions and missing error or empty states.
  - **sync** (S1/S3): a boolean per `syncQuestions` id. Questions marked "(HTML)" are answered from the designs only.
- **Pending and reuse:** a missing or invalid reply, or a read error, leaves only that part pending. A part already done for the same inputs and model is kept on the next call; `force: true` judges it again.

## M1: multi-session (`multi.mjs`, `judges-multi.mjs`, `report-multi.mjs`)

Spec: `docs/superpowers/specs/2026-11-19-multi-session-benchmark-design.md`. Scenario `scenarios/M1-multi-session.json` (`kind: 'multi-session'`): six sessions on one group expense splitter, each a new Claude session on the same repository, continuing from where the last one stopped (no fresh start per session). It runs only when `--n` names it (`--scenarios M1 --n M1=1`).

- **What Minh knows per session:** the persona (Minh, Vietnamese, not technical) has a hidden decision book (`persona.book`: D1–D7 and the conflict resolutions, each tagged with its session). In session N the simulator sees only the book entries of session N, as answers to give when asked (`ifAsked`), plus the phase's own `decisions`. Earlier rules he half-remembers and accepts the agent's account of; later ones he does not know yet. Session 1's review line has him point out what goes against D1–D4, so every arm starts session 2 with the base rules agreed. Six planted conflicts (G1 in session 3, C1 in 4, C2–C3 in 5, C4–C5 in 6) check whether the agent finds the earlier rule before changing it.
- **Hooks:** `runLifecycle` takes `deps.personaFor(persona, phase)` (`personaForSession`: the persona above) and `deps.afterPhase({ pdir, repoDir, projectId, … })` (`multiAfterPhase`: the snapshots below; a throw stops the run). S1–S3 pass neither.
- **Per-phase snapshots:** at each phase end, `<runDir>/phase-N/` gets `code.tgz` (every worktree's tracked and untracked, not ignored files, no `node_modules`, under `<wi>/`; `code.json` lists the worktrees), `memory/` (a copy of the run's auto-memory folder; `memory.json`: `{ account, configDir, files: [{ rel, bytes }] }`) and, for the kit, `spec-export/` (the Canonspec project as Markdown).
- **The account pin:** auto-memory lives under the account's config dir, so a run keeps one account for all its sessions. The account shim reads `$WFB_ACCOUNT_PIN` (a pin file under `<root>/<label>/.accounts/`); the run's first `claude` call writes the current account into it, and later calls use that account whatever the rotation says. A fresh start removes the run's memory folder and the pin. A recorded run gets `<runDir>/account.json` (`{ name, configDir }`). Memory needs a config dir whose `projects` is a real folder: Claude Code does not write auto-memory under a symlinked one, so the run refuses (the start fails with a clear message, and the shim refuses to pin such an account). Orca profiles link `projects` to `~/.claude/projects` and are refused: use `~/.claude` or another real config dir.
- **Judges** (`run.mjs judge`; `judgeRun` uses `partsFor(scenario)`: `conflicts`, `rules`, `newcomer` for M1, `design`, `spec`, `sync` otherwise). Blinding and the judged source are as for S. Each call keeps the reuse rule: the same key and model make no new call.
  - **conflicts:** one call per session with planted conflicts, from that session's blind transcript and its change (code and document diff from `phase-N/` against `phase-(N-1)/`). Each conflict gets `raised_resolved`, `resolved_earlier`, `silently_consistent`, `silently_broken` or `missed`, with evidence. `judge/conflicts.json` is `{ status, sessions: { "<n>": record }, labels: { <id>: label }, costUsd }` (`conflicts-<n>-prompt.md` beside it). A session that was not run (a run cut with `--phases`) is `not_applicable`, with no call.
  - **rules:** one call on the final documents (as for S, plus the root `CLAUDE.md` and `AGENTS.md`): each rule D1–D7 as revised is `stated_current`, `stated_stale`, `contradictory` or `missing`, plus the contradictions found.
  - **newcomer:** a plugin-free `claude -p` reader (`runNewcomer`; an empty `--strict-mcp-config`; only Read, Glob and Grep) gets a folder holding only the final documents, the README and the designs (no code, blinded) and answers twelve questions (`newcomer.questions`), "the documents don't say" when they don't. Its answers are kept in `judge/newcomer-answers.json`, and a judge call grades each one `correct`, `wrong` or `dont_know` against the book. `judgeRun` runs the reader only while the answers file is missing. `judge/newcomer.json` holds `{ status, grades, correct, wrong, dontKnow, costUsd }` (the reader's cost plus the grade's).
  - **Isolation check:** the reader's answers count only if its init event shows no plugin and no user-level skill (`checkIsolation`), and its transcript shows no Read, Glob or Grep reaching outside its folder (`readOutside`). Otherwise the newcomer part stays pending with the reason, and no grade call is made. It runs with cwd and `PWD` in a neutral temp folder.
- **Scores** (`scoreMultiRow`, in `workflow-scores[-label].jsonl`; no code measures). Fields:
  - `account`: the pinned account's name only, no config dir;
  - `costUsd`, `simulatorCostUsd`, `userTurns` and `durationMs`, cumulative;
  - `perSession`: `[{ phase, costUsd, userTurns, wallMs, endedBy, nudged, memoryFiles }]`;
  - `rulesAtEnd`: `{ pass, fail, notCheckable, total }`, the examiner's checklist run on the final code (`examine` is unchanged), and `started`;
  - `conflicts` (`{ <id>: label }`), with `conflictsNotRun` for the ids of sessions that were not run;
  - `rules` (`{ labels, counts, contradictions }`) and `newcomer` (`{ correct, wrong, dontKnow }`);
  - `agree`: the rules stated current whose checklist items all passed (`RULE_ITEMS` maps each rule to its items);
  - `pending`: any of `examine`, `judge conflicts`, `judge rules`, `newcomer answers`, `judge newcomer`.
- **Report:** `RESULTS-workflow[-label].md` keeps the S sections as before. The M1 section follows, and per model it has one column per arm. It shows the conflict labels counted per id (`raised_resolved 2/2`, "not run"), then the rules at the end (the checklist's pass share, the rule labels counted, contradictions, spec and app agree x/7), then the newcomer (correct, wrong, "don't say"), then the cumulative cost, time and user turns with a cost-per-session line, and the memory files per run. It ends with what to look at by hand: consistent differences (agree, newcomer correct, checklist share, cost), nudged sessions, sessions that hit their cap, apps that did not start, and parts not scored yet. There is no verdict.

Smoke run (ask the user first; one sonnet kit run, sessions 1–2):

```sh
cd apps/canonspec-kit
node canonspec/evals/workflow/run.mjs plan|run|examine|judge|report --scenarios M1 --models sonnet --arms kit --n M1=1 --phases 2 --label multi-smoke
```

Always use a separate `--label` with `--phases`. A cut run is recorded under the same key as a full run, so under the main label it would be counted as one.
