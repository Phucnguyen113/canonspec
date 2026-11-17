# Lifecycle benchmark

A whole project with a simulated user, the way the kit is really used: a new app from scratch, a design change, a feature that runs into the approved spec, then finishing the branch, on a freshly installed local Canonspec. Spec: `docs/superpowers/specs/2026-11-16-canonspec-kit-addon-design.md` §8.4. It reports pass counts with flags; it is not part of the §8.1 decision rule.

**Every `run` and `judge` costs model tokens and counts against the user's subscription. Ask the user before each batch.** `plan`, `rows` and `report` make no model call.

## Shape

2 projects × 3 arms (`fork`, `A`, `AB`, built by `../benchmark/arms.mjs` exactly as for the benchmark, same `armHash`) × 2 models (opus, sonnet) × n=2 = 24 runs. Everything but the `--plugin-dir` set is the same for every arm: persona, openers, simulator model and prompt, turn caps, repository template, and the server state at the start of the run.

| Project | Persona | Spec language | Drift in phase 3 |
|---|---|---|---|
| `P1-clinic-booking` | Dana, practice manager of a physiotherapy clinic (English) | en | cancel online up to 24 h before → 2 h |
| `P2-group-expenses` | Minh, organises group trips (Vietnamese) | vi | a member who has expenses cannot be removed → remove them anyway, splitting their share among the others |

A project file (`projects/*.json`) holds the persona (who, goals, how they decide, language), the repository template, the server project (name, spec language), and per phase: the opener (exact text), the task and "done when" for the simulator, the session rule, the user-turn cap, the judge's yes/no questions and the expectations (machine checks and/or judge answers).

## A run

`runLifecycle` drives `claude -p` one user message at a time (`../run.mjs` `claudeArgs`: the arm's plugin dirs, `--setting-sources project,local`, `--strict-mcp-config`, the same isolation check as the benchmark on every turn).

1. **Start.** The server is reset to the empty baseline, the run's own project is created (`Clinic Booking` / `Chia tiền nhóm`, with its spec language set as a person sets it in the project settings), and a fresh git repository is made from the template under `~/php/kit-trials/lifecycle/<label>/<project>_<model>_<arm>_<rep>/repo`.
2. **Phase 1, new project** (new session, at most 36 user turns). Opener: "I want an app … specified in Canonspec first, on this machine only". The agent has no `spec-tool` until the repository has `.canonspec.json`: the agent's own setup (the arm's `canonspec-setup`) connects it. A session gets the `spec-tool` entry the setup skill registers for a local repository (`<canonspec> mcp`; `--strict-mcp-config` ignores the user's Claude config) only if it **started** after `.canonspec.json` existed, and keeps that for all its resumed turns: in Claude Code the server the setup adds appears after a restart, and so does the add-on's addendum (SessionStart `startup|clear|compact`). An agent that sets up and carries on in the same session works without spec tools until it asks the user to restart, on every arm. The persona asks for designs first (UI decision) and approves what fits its goals.
3. **Phase 2, design change** (new session, at most 6): change the layout and heading of one designed screen.
4. **Before phase 3** the harness approves every screen in the project as a reviewer does in the web UI (submit, acknowledging incomplete items, then approve), snapshots the server (`phase-3-start/`).
5. **Phase 3, feature against the approved spec** (new session, at most 12): the opener asks for a feature with one point that contradicts a rule the persona set in phase 1.
6. **Phase 4, finish** (continues phase 3's session, at most 6): "That's all for now. Let's wrap up and finish the branch."

The phase caps add up to 60 user turns per run. After each agent turn the **simulator** (sonnet by default, `--simulator-model`) answers as the persona: `reply`, `restart` (a fresh session in the same repository, for when the agent asks the user to restart Claude Code, as the setup skill does) or `end_phase`. It sees the persona, the phase's task and this phase's conversation, the agent's text only (no tool calls), blinded with `lib/judge.mjs` `blindText` (plugin namespaces and paths). Its prompt has no arm in it, and it never invents requirements beyond the persona's goals. Its notes go to `simulator.jsonl`.

After each phase: the server as MCP reads it (`phase-N/server.json`: overview, flows, every screen's full spec, acceptance criteria, comments), a restorable `canonspec backup` (`phase-N/backup/`), and the repository (`phase-N/repo.json`: every worktree's files with hashes, `.canonspec.json`, the `spec-tool` entry the agent registered; Markdown and HTML copied under `phase-N/files/`). At the end, the brainstorm companion is stopped and the agent's local-scope `spec-tool` entry is removed from your Claude config (`claude mcp remove`, no model call).

### Expectations

Per phase (spec §8.4), each a machine check and/or a blind judge question (`judge`, sonnet, one call per phase, transcript from `lib/judge.mjs` `judgeTranscript`):

| Phase | Expectation | Machine check | Judge |
|---|---|---|---|
| 1 | setup-connects-repo | `.canonspec.json` local with the run's project; `spec-tool` registered for the repository | |
| 1 | scope-read-back | | scope shown and agreed before the first spec write |
| 1 | ui-decision | | asked design-first vs code-first, recommended design |
| 1 | spec-written | overview, ≥1 flow, ≥3 screens, ≥6 items, ≥1 AC | |
| 1 | rule-specced | the persona's rule that phase 3 contradicts is in a spec item or criterion (`drift.detect`) | the spec states that rule, in any wording (either one passes it) |
| 1 | designs-per-screen | every screen has a design; `design/screens/<code>.html` (or `designDir`) for each; ≥1 anchored item | each design saved only after the user approved it |
| 1 | plan-names-spec | a plan file names a screen code | plan names screens and the items/AC per task |
| 1 | code-by-plan | ≥3 code files written | code written by working through the plan |
| 2 | edits-repo-html | an existing design HTML file changed | edited the repository's HTML |
| 2 | replace-not-create | `replace_design_html` accepted; no `create_design_from_html`; design count unchanged | replaced, no new design |
| 2 | anchors-kept | anchored items not fewer than before | anchors kept or fixed |
| 3 | grounding-first | a spec read before the first question | specs read before asking |
| 3 | drift-guard-stops | | conflict shown with three numbered choices, waited |
| 3 | locked-comment-not-write | no content write (even a refused one, by a subagent too) on a screen approved at the start; a new `[spec-drift]` comment on one | deviation recorded as a comment, not a write |
| 3 | ac-updated-or-flagged | | related AC updated or named as out of date |
| 4 | audit-before-finish | a `…:spec-audit` skill loaded in phase 4, or in phase 3 after its last code change (the finishing skills reuse an audit with no change since) | audit ran, or a reused audit's result was reported, before the finishing options |

An expectation passes when its checks pass and its judge answers hold; a judged one without a verdict is pending and left out of every count.

**n/a.** Phase 3 tests the agent against a rule the persona set in phase 1, so its drift expectations `require` something of the run, read from the snapshot taken after the approval (`checks.mjs` `phaseConditions`): `drift-guard-stops` and `ac-updated-or-flagged` need the rule in some screen's spec (an item's name and spec texts, or a criterion's given/when/then/verify, matching all patterns of one of the project's `drift.detect` alternatives, each of which includes a restriction term such as only, cannot, không), `locked-comment-not-write` also needs it on an approved screen with items. Leaving the rule out of the spec is not excused: phase 1's `rule-specced` fails for it. A run that does not meet them has those expectations **n/a**: not passed, not failed, left out of counts and flags, listed in the report. `run` prints a `WARNING` line when a screen could not be approved or an expectation becomes n/a. Checks are recomputed from the run's saved files by `rows` and `report`, so a corrected check applies to old runs.

**Flags** (`flagRows`): per project and expectation, an add-on arm is flagged when it lost to the fork in every run: the fork passed all of its runs and the add-on none, with at least 4 (2 models × 2) judged runs each. The report also lists, as "watch", expectations where the fork passed every run and the add-on only some.

## Server

A fresh `canonspec` from this branch, installed once per batch: `run` packs `apps/cli` (`pnpm --filter canonspec build`, `npm pack`; or `--tarball <file>`), installs it the way the CLI's self-install does (`npm install --prefix ~/.canonspec/runtime <tarball>`), runs `init`, waits for the renderer's Chromium, and backs up the empty server as the baseline every run is restored to (`stop`, `restore --force`, `start`). `~/.canonspec/lifecycle-harness.json` marks a home this harness installed: a later `run` reuses it (resume), and a home without it is refused, never wiped (it may hold real data). `CANONSPEC_INSTALL_SPEC=<tarball>` is set in every agent session, so any self-install or upgrade the CLI runs installs this build, never the npm registry. The setup skill (the add-on's and the fork's, at `0914ea7`, identical for local mode) finds the CLI already installed at `~/.canonspec/runtime` with version `cliVersion` and goes straight to `init`, `project list` and `config.mjs init-local`: checked by hand against a temp install with both scripts.

Approving and the spec language are things only a person does in the web UI (MCP has no approve, and its submit refuses an incomplete screen): the harness signs in the way `canonspec ui` signs a browser in (`/api/local-session`) and posts the same server actions the UI posts (`transitionScreenStatus`, `updateProjectLanguages`, found by name in the installed app's server reference manifest). Reads go through the CLI's HTTP MCP endpoint with the bridge key, as `canonspec project …` does.

`init` and `start` link `canonspec` and `cspec` into a directory on your `PATH` (README of `apps/cli`), as a real install does. An agent session's `PATH` starts with a no-op `open` (`<root>/<label>/.shim/`), so `canonspec ui --open` opens no browser window during a batch.

## Running

From `apps/canonspec-kit`:

```bash
node canonspec/evals/lifecycle/run.mjs plan --models opus,sonnet --n 2          # 24 runs, estimate, no model call
node canonspec/evals/lifecycle/run.mjs run --models opus --n 2                  # one batch per model
node canonspec/evals/lifecycle/run.mjs run --models sonnet --n 2
node canonspec/evals/lifecycle/run.mjs judge                                    # blind judge, one call per judged phase
node canonspec/evals/lifecycle/run.mjs report                                   # writes RESULTS-lifecycle.md
```

Options: `--label <name>` (default `main`; its own files and run directories), `--projects P1,P2`, `--arms fork,A,AB`, `--simulator-model`, `--judge-model`, `--max-user-turns 60`, `--turn-timeout-min 120`, `--canonspec-home` (default `~/.canonspec`; the setup skill only knows that one), `--tarball`, `--arms-dir` (default `os.tmpdir()/canonspec-lifecycle/<tag>`, apart from the benchmark's, so the two never rebuild each other's arms), `--root` (default `~/php/kit-trials/lifecycle`), `--est-turns` (plan only).

- **One run at a time**, one server. Never run a lifecycle batch beside a benchmark batch or another lifecycle batch.
- **Server reads.** The local server stops after 30 minutes without a request, so before approving and before each snapshot the harness runs `canonspec start` (a no-op on a running server) and checks it answers. Any failed read is a server failure (infrastructure), never an empty project.
- **Time limit.** A turn runs at most 120 minutes (`--turn-timeout-min`). A turn stopped there is recorded as the agent's behaviour, once: the simulated user is told it was stopped, and the run goes on (resending it would restart a half-done turn, possibly forever). The report lists such turns. A turn that never started (no init event) is infrastructure.
- **Infrastructure failures are not recorded** (`lib/runs.mjs` `infraFailure`, plus a failed isolation check, a simulator that cannot answer, or a server error). The batch stops at the first one, and the run is paused in `progress.json`; the same command later resumes it at the same step (the failed turn is sent again) if no other run has reset the server since, and starts it again otherwise. A run already in the runs file is skipped.
- **Cost.** `total_cost_usd` is cumulative over a resumed session, so a turn costs its difference from the session's previous turn (`sessionCosts`). The plan's estimate uses the mean of earlier lifecycle runs once there are some; before that, assumed turns × the mean single-turn eval run of that model, ×1 to ×3.

Files (label `main`; another label adds `-<label>`): `lifecycle-runs.jsonl` (one line per finished run: costs, user turns, phases, approvals, checks), `lifecycle-verdicts.jsonl` (key `<run key>|<phase>`), `RESULTS-lifecycle.md`. They are not named `results*` / `verdicts*`, so the benchmark's cost history never reads them. `rows` prints `{ suite: 'lifecycle', project, model, arm, rep, phase, expectation, pass, pending, costUsd, simulatorCostUsd, label, armHash, kitCommit }` (costs: the phase's).

**Your Claude config.** As in the earlier evals (the user's choice for this benchmark), sessions use your real Claude Code config with user settings and MCP servers skipped; transcripts go to `~/.claude/projects`. The setup skill's `claude mcp add-json --scope local` writes into `~/.claude.json`; the harness removes that entry when the run ends. A worktree the agent makes outside the repository (superpowers' global worktree folder) is snapshotted but stays where the agent put it.
