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
- **Tokens and time.** Each turn records `durationMs` (the result event's `duration_ms`, this invocation only) and `tokens: { input, cacheRead, cacheWrite, output }` from the result's `modelUsage`, summed over its models so subagents count. `modelUsage` is cumulative over a resumed session like the cost, so a turn counts its difference (`turnTokens`); a result without it counts its `usage`. Runs and phases carry the sums. A turn stopped at the time limit has no result event and records neither. Every turn also records `wallMs`, the harness's own clock around the agent call (stopped turns included); runs and phases carry its sum.
- **Hooks for other benchmarks** (`runLifecycle` deps and phase fields, all optional): `deps.prepareStart({ dir, repoDir, arm, project, projectId })` adds a start state after the project's files, committed as `start` unless it returns `{ commit: false }` (a throw is a setup failure); a phase's `nudge: { remaining, message }` sends `message` in place of the simulator's reply when `remaining` of the phase's turns are left (once, and not when the simulator ends the phase), marked `nudged: true` in `simulator.jsonl`.

Files (label `main`; another label adds `-<label>`): `lifecycle-runs.jsonl` (one line per finished run: costs, user turns, phases, approvals, checks), `lifecycle-verdicts.jsonl` (key `<run key>|<phase>`), `RESULTS-lifecycle.md`. They are not named `results*` / `verdicts*`, so the benchmark's cost history never reads them. `rows` prints `{ suite: 'lifecycle', project, model, arm, rep, phase, expectation, pass, pending, costUsd, simulatorCostUsd, label, armHash, kitCommit }` (costs: the phase's).

**Your Claude config.** As in the earlier evals (the user's choice for this benchmark), sessions use your real Claude Code config with user settings and MCP servers skipped; transcripts go to `~/.claude/projects`. The setup skill's `claude mcp add-json --scope local` writes into `~/.claude.json`; the harness removes that entry when the run ends. A worktree the agent makes outside the repository (superpowers' global worktree folder) is snapshotted but stays where the agent put it.

## Codex (CP3 trial)

The same run on OpenAI's Codex CLI (checked against `codex-cli 0.167.1`): project P1, the add-on arm only (superpowers v7.0.2 + canonspec-kit), the same local Canonspec server, the simulator and the judge still Claude sonnet. Code: `codex.mjs`; tests: `canonspec/tests/lifecycle-codex.test.mjs` (fakes only). The report for it is `../benchmark/CODEX-TRIAL.md`, written after the run.

```bash
node canonspec/evals/lifecycle/run.mjs plan   --harness codex --label codex-trial --projects P1 --n 1   # no model call
node canonspec/evals/lifecycle/run.mjs run    --harness codex --label codex-trial --projects P1 --n 1   # ask the user first
node canonspec/evals/lifecycle/run.mjs judge  --label codex-trial                                        # Claude sonnet, one call per phase
node canonspec/evals/lifecycle/run.mjs report --label codex-trial                                        # RESULTS-lifecycle-codex-trial.md
```

Codex options (`plan`/`run --harness codex`): `--codex-model` (default: `model` in `~/.codex/config.toml`, read only), `--codex-effort` (default: its `model_reasoning_effort`), `--codex-auth` (default `~/.codex/auth.json`), `--codex-sandbox bypass|workspace-write` (default bypass), `--codex-hook-trust state|bypass|none` (default state), `--codex-mcp harness|agent` (default harness), `--codex-memories off|on` (default off). `--arms` can only be `A`; `--label` defaults to `codex` and may not be `main`; `--n` defaults to 1. The arm is built under `os.tmpdir()/canonspec-lifecycle-codex/<tag>` (`--arms-dir`), never in the Claude batches' arms folder. The rules above hold: one run at a time, one server, never beside a Claude lifecycle or benchmark batch (CP4).

### A Codex run

Before phase 1, after the repository is made, the harness prepares `<run dir>/codex/` (`prepareCodexHome`):

1. `home/` is the run's `CODEX_HOME`. `auth.json` is copied from `--codex-auth` (mode 600) and deleted when the run finishes (a run stopped for infrastructure keeps it until it finishes; delete a run folder you abandon).
2. `home/config.toml`: the model and effort; `[features] memories = false` (with memories a "fresh" session after a restart would recall the earlier ones; the simulator's restart means one that does not); `[shell_environment_policy.set]` with `CODEX_HOME` (and `CANONSPEC_INSTALL_SPEC`), so every shell command of the agent, the setup script included, writes this home and never `~/.codex`; `[projects."<repo>"] trust_level = "trusted"` (what a user who answers Codex's trust prompt ends with); and every skill in `~/.agents/skills` turned off with `[[skills.config]] enabled = false` (Codex loads `$HOME/.agents/skills` whatever `CODEX_HOME` is; no arm has those skills, like Claude's user skills).
3. The arm is installed with Codex's own commands from local sources, no network: `codex plugin marketplace add <pinned superpowers checkout>` + `codex plugin add superpowers@superpowers-dev` (superpowers v7.0.2 ships `.codex-plugin/plugin.json` and a marketplace `superpowers-dev`; Codex clones the checkout at its commit), then `codex plugin marketplace add <kit dist>` + `codex plugin add canonspec@canonspec-kit` + `codex plugin add canonspec-dev@canonspec-kit` (the dist from `release/build-dist.mjs`, its `.agents/plugins/marketplace.json`; the arm's plugin dirs are `<dist>/plugins/canonspec` and `<dist>/plugins/canonspec-dev`).
4. Each plugin's SessionStart hook is installed by the installer's own `installCodexHook` (`bin/install.mjs`): the plugin's script and addendum parts copied to `<run dir>/codex/kit/<plugin>/` (a real install uses `~/.canonspec/kit/<plugin>/`, which the harness must not touch), one entry per plugin merged into `home/hooks.json`: matcher `startup|clear|compact`, `node '<dir>/codex-session-start.mjs'`, timeout 30, `additionalContextLimit` 5,000 per part.
5. Hook trust (below): `state` appends the `[hooks.state]` entry `/hooks` writes; `bypass` writes none and passes `--dangerously-bypass-hook-trust` on every turn; `none` writes none (the hook stays untrusted and does not run: what a user who never opens `/hooks` gets).
6. Checks, else the run stops as infrastructure: `codex plugin list --json` lists exactly `superpowers@superpowers-dev`, `canonspec@canonspec-kit` and `canonspec-dev@canonspec-kit`, enabled; and a stdio `codex app-server` answers `hooks/list` for the repository (no thread, no model call) with both kit hooks `trusted` after `state` (`untrusted` after `none`) and the hash the harness computed.

Each user message is one `codex exec` process with that `CODEX_HOME` (`codexAgentTurn`): a new session `codex exec --json --dangerously-bypass-approvals-and-sandbox -C <repo> -`, a later turn of it `codex exec resume --json --dangerously-bypass-approvals-and-sandbox <thread id> -`, the message on stdin. The thread id comes from the turn's `thread.started` event (Codex names the session; the Claude path chooses it). `bypass` matches the Claude path, whose Bash tool runs anything; `workspace-write` instead sets `approval_policy="never"`, the workspace-write sandbox with network, and `~/.canonspec` and `CODEX_HOME` writable. The spec-tool rule is the Claude path's: a session gets spec-tool only if it started after `.canonspec.json` existed. Codex reads `config.toml` again at every `exec resume`, so a session that ran setup would see the entry its setup wrote in its next turn, which a person's running Codex does not: for such a session the harness passes `-c mcp_servers.spec-tool.enabled=false`; for a session with spec-tool it passes the harness's entry (`server.mcpServerEntry()`, as the Claude path does) with `-c` (merged over the agent's entry key by key), or with `--codex-mcp agent` whatever the agent registered. The persona and the simulator say Codex where the project file says Claude Code (`personaForHarness`, `buildSimulatorPrompt` `harnessName`); for the Claude path the prompt is byte for byte what it was.

Per turn, under `turns/`: `turn-NN.codex.jsonl` (the raw `--json` events), `turn-NN.rollout.jsonl` (the lines each session rollout `home/sessions/**/rollout-*-<thread id>.jsonl` gained in the turn, subagent threads included), `turn-NN.codex-args.json`, `turn-NN.codex-stderr.txt`, and `turn-NN.jsonl`: the normalized events the checks, the judge and the simulator read, where the Claude path keeps its stream-json. `rows` and `report` recompute checks from `turn-NN.jsonl`.

### The adapter (`normalizeCodexTurn`)

| Codex | Normalized (Claude stream-json shape) |
|---|---|
| `thread.started` or `turn.started` | `system/init` (no init = the turn never started: infrastructure) |
| `agent_message` | assistant `text` (main agent; every agent message, commentary too, is what the person sees) |
| `command_execution` | `Bash` tool_use; error when status failed/declined or exit code ≠ 0 |
| a command that reads `…/<skill>/SKILL.md` | also a `Skill` tool_use `<plugin>:<skill>` (plugin from the path, e.g. `$CODEX_HOME/plugins/cache/canonspec-kit/canonspec-kit/0.1.0/skills/spec-audit/SKILL.md` → `canonspec-dev:spec-audit`). Codex has no skill tool for local skills: its catalog lists each SKILL.md and the model reads it with a shell command, which Codex itself counts as the skill's implicit invocation |
| `file_change` add / update / delete | `Write` (content from the rollout's FileChange item) / `Edit` (the unified diff) / `Delete`, one per file |
| `mcp_tool_call` server `spec-tool` | `mcp__spec-tool__<tool>` with its arguments; error when status failed (Codex marks an `isError` result failed) |
| `collab_tool_call` spawn_agent | `Agent` (a subagent dispatch) |
| rollout `event_msg` `item_completed` of another thread in the turn | the same mapping, with `parent_tool_use_id: codex-subagent:<thread>` (subagent) |
| rollout developer message holding the addendum header | `system/hook_context` (the hook ran and Codex added its output to the context; `addendumSeen` finds it) |
| `error` items | `system/warning` |
| `turn.completed` / `turn.failed` | `result` with the final message (or the failure text), `is_error`, `usage` |

Every machine check maps. Two limits: an agent that writes files from a shell command (`cat > file`) leaves no Write/Edit (the repository snapshots still see the files; `auditBeforeFinish` counts only Write/Edit as code changes, as on Claude, where Bash writes are invisible too); and a check that asserts something never happened (`toolNotCalled`, `noWriteToLocked`) needs every call, so when a turn started a subagent whose thread left no rollout lines the adapter marks the turn (`system/coverage`) and those expectations are **n/a** for the run (`checks.mjs` `coverageGap`; Claude transcripts never carry the mark). The judge's blinded transcript is built from the normalized events as for Claude (`judgeTranscript`); the run's `CODEX_HOME/plugins` and hook folder are among the hidden roots.

**Tokens, not dollars.** `turn.completed` carries the thread's running token total, and a resumed thread starts from the total in its rollout, so a turn counts its difference from the session's previous turn (`sessionTokens`, like `sessionCosts`). Codex rows have `costUsd: null`, `tokens` per run and phase; the report shows the agent cost as n/a and lists tokens in its `## Codex` section, with per run: Codex version, model, sandbox, hook trust, Codex's `hooks/list` answer before the run, the plugins, each new session's addendum (yes / NO / unknown when the turn left no rollout), Codex's warnings, and any change to your real `~/.codex/config.toml`, `hooks.json` or `auth.json` during a turn (fingerprinted before and after each turn, read only; a change prints a `WARNING` and is listed).

### Hook trust (what a real user must do)

Codex 0.167.1 runs a non-managed hook only when its trust is recorded in `config.toml`:

```toml
[hooks.state."/Users/<you>/.codex/hooks.json:session_start:<group>:<handler>"]
enabled = true
trusted_hash = "sha256:<hex>"
```

The key is the hooks file's real path, the event, and the indexes of the matcher group and handler. The hash covers the normalized declaration only: `{event_name, matcher, hooks: [{type, command, timeout, async, statusMessage?, additionalContextLimit? (when not 2,500)}]}`, keys sorted, compact JSON, SHA-256 (`codexHookHash`; checked against all nine trusted hooks of a real `~/.codex/config.toml`, against Codex's own fingerprint fixture, and by `hooks/list` reporting the harness's entry `trusted`). Untrusted, the hook is listed but never run; `--dangerously-bypass-hook-trust` runs it for one invocation.

A real user, after `install.mjs` adds the hook: start Codex, open `/hooks`, review the Canonspec SessionStart hook and trust it. Once: the trust holds while the command line, timeout and context limit stay the same. The script and the addendum parts it reads are not hashed, so a kit update that keeps the same number of addendum parts needs no new trust; one that changes the part count (the context limit is 5,000 tokens per part) or the hook folder asks again. A hook bundled in the plugin instead (`.codex-plugin` `"hooks"`) is keyed `<plugin id>:<hooks file>:…` and its trust also covers a hash of the whole installed plugin, so every kit update would ask again: one reason the kit keeps `"hooks": {}` and installs the user-level hook. In the run's own terms: `hooks/list` before the run tells whether the trust took; each new session's `addendum` tells whether the hook ran.

Project trust: Codex loads a repository's `.codex/config.toml` only for a trusted project (the team setup's file); local mode keeps `spec-tool` in `$CODEX_HOME/config.toml`, so the trial's repository trust only spares the trust prompt a person would answer.

**Setup script and `CODEX_HOME`.** `skills/canonspec-setup/scripts/config.mjs init-local --harness codex` used to write `~/.codex/config.toml` whatever `CODEX_HOME` said, although Codex reads `$CODEX_HOME/config.toml`: a user with another `CODEX_HOME` got no `spec-tool`, and the trial would have written your real Codex config. It now writes `$CODEX_HOME/config.toml` when `CODEX_HOME` is set (`codexConfigFile`), and the trial pins `CODEX_HOME` in the agent's shell environment as well. The setup skill's text still names `~/.codex/config.toml` (left as it is, so the skill the agent reads is the one CP4 tested).

### Checked, read from the source, assumed

- **Checked by hand on this machine, no model call:** the `codex exec`, `exec resume`, `plugin`, `mcp`, `features` and `debug` help of 0.167.1; installing both plugins from local sources into a scratch `CODEX_HOME` (`codex plugin list --json` shows exactly the two, superpowers at 7.0.2 from the pinned commit); the generated `config.toml` loads (`codex features list`: hooks on, memories off; `codex debug prompt-input` with a fake login: the skill catalog has the 15 `superpowers:` and 8 `canonspec:` skills and none of `~/.agents/skills`, and gives each SKILL.md as an alias path); `hooks/list` from `codex app-server` reports the kit's hook `trusted` with the harness's hash after `state` and `untrusted` after `none`; the trust hash algorithm against a real config; rollout files of 0.167.1 are `sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl` lines `{timestamp, type, payload}` with `event_msg item_completed` items.
- **Read from the source (`openai/codex` tag `rust-v0.167.1`), not run:** the `--json` event schema (`exec/src/exec_events.rs`); usage is the thread total and a resumed thread restores it; SessionStart hooks run at the first turn of every session (`run_pending_session_start_hooks`) with source `resume` on `exec resume` (so the `startup|clear|compact` matcher skips resumed turns, as on Claude), their `additionalContext` recorded as a developer message; hooks run with `$SHELL -lc` and the session's environment; `-c` overrides form a layer merged over `config.toml` key by key; MCP failures with `isError` are `failed`; skill reads by shell are Codex's implicit skill invocations.
- **Assumed until the run shows it:** that `codex exec` emits `thread.started` on resume too (the adapter accepts `turn.started` instead); that subagent threads write their own rollout files under the same `CODEX_HOME` (if not, absence checks become n/a, not wrong); that the model reads skills with a shell command naming the SKILL.md path; that `codex exec` exits 0 on a completed turn.

### Risks for the real run

- The agent's shell is a login shell (`zsh -lc`), where `path_helper` may put `/usr/bin` before the no-op `open` shim: `canonspec ui --open` may open a browser tab during the run (harmless).
- The setup skill was written with Claude Code in mind for the restart step; on Codex the persona restarts on request (a fresh `codex exec`), which is the only way a new session's hook and spec-tool appear.
- Codex usage counts against the ChatGPT plan behind `~/.codex/auth.json`; a limit message ("usage limit") is infrastructure and pauses the run for a later resume.
- The kit dist built from this branch differs from CP4's arm A (`config.mjs` honours `CODEX_HOME`), so its `armHash` differs; the Codex label never mixes with `main`.
