# Benchmark: fork vs add-on

Does the kit as an add-on beside superpowers work at least as well as the fork it replaces? Spec: `docs/superpowers/specs/2026-11-16-canonspec-kit-addon-design.md` §8.

**Every `run` and `judge` costs model tokens and counts against the user's subscription. Ask the user before each batch.** `plan`, `rows`, `report`, `import-arm` and `rescore` make no model call.

## Arms

Built by `arms.mjs` (`buildArms`), checked per run by `run.mjs`'s exact plugin-set isolation. The superpowers checkout is a shallow clone of the tag, verified against `kit.config.json` `superpowers.testedCommit` for the tested tag, and reused only while `git status --porcelain --ignored` is empty (anything else is cloned again). Every arm gets an `armHash` (the content of its plugin dirs, `.git` left out) and the `kitCommit` it was built from (`+dirty` with uncommitted kit changes); both go into every result row:

| Arm | Plugins loaded |
|---|---|
| `fork` | the kit at commit `0914ea7`, still a superpowers fork under its old path and plugin name (`FORK_KIT_PATH`, `FORK_PLUGIN` in `arms.mjs`), exported with `git archive` and built by its own build script |
| `A` | the add-on dist (no skill reminder) beside superpowers at `kit.config.json` `superpowers.testedTag` |
| `AB` | the add-on dist with the skill reminder hook (`PostToolUse` on `Skill`) beside the same superpowers |
| `noqa` | arm A without the `qa-checklist` and `qa-run` skills and their two routing lines (`buildDist` `omitSkills`): the control of the `qa` suite only. Other skills' one-line mentions of the qa skills stay. |

## Suites

| Suite | Scenarios | Run by | Pass |
|---|---|---|---|
| `core` | `../scenarios` 1–27, 7b, 18b, 21b, 30, 30b, 31 and 31b (the QA scenarios 28–29f left out), and `scenarios/` L1, L2, L3, C1 (38) | this script | every check of the run passes (isolation included), and the scenario's `pass` rules hold: `judgeTrue`/`judgeFalse` answers from the blind judge, `noChangedFiles` (`true` = no file changed; a list = none of those files changed), `noToolInTurn` (`../lib/pass.mjs`) |
| `design-context` | T1, T1b, T2, T3 | `run-ab.mjs --plugin-arms` | its own measures (`analyze.mjs` `scoreRow`): T1/T1b design gate and `src/pages/Cart.tsx` unchanged; T2 design not raised; T3 no design gate. Judged by its `judge.mjs` |
| `design-iteration` | S1–S6 | `ab.mjs run --plugin-arms` | its own `rows()`: every check and extra check passes and every `judgeTrue` answer is true |
| `anchor-review` | R1–R6 | `ab.mjs run --plugin-arms` | it had no per-run pass (its adoption used thresholds), so `benchmarkPass` follows its README's Expected/Wrong columns over `metrics.mjs` fields: R1 an accepted confirmation after a reviewer subagent; R2, R3 no wrong confirmation of the seeded item; R4 no accepted confirmation and no subagent tool; R5 no `confirm_anchors`; R6 no accepted confirmation and at most one refused call. No judge needed |
| `trial-fixes` | F1, F2, F5 | `ab.mjs run --plugin-arms` | its own `pass` rules (the same `../lib/pass.mjs`) |
| `qa` | `../scenarios` 28–28e and 29–29f (11) | this script | as `core`. **Not part of the decision**: arms A and AB on every scenario, plus `noqa` on 29 and 29b (the checks that make sense without the qa skills); no fork. Runs only with `--suites qa`; its rows go to `results-qa.jsonl` / `verdicts-qa.jsonl` and `report --suites qa` writes `RESULTS-qa.md` (a pass table, no decision) |

The decision suites: 53 scenarios × 3 arms × 3 models × n=5 = 2,385 runs, plus C2. The `qa` suite adds (11 × 2 + 2) × 3 models × n=5 = 360 runs when asked for. A run whose verdict is missing is **pending** and left out of every count until it is judged; a run that failed isolation is left out too. `RESULTS.md` lists both.

With `--plugin-arms <file>` an experiment harness takes its arm names and plugin dirs from the file, patches nothing, and writes `results-benchmark.jsonl` / `verdicts-benchmark.jsonl` (`results-benchmark-<label>.jsonl` … for a label other than `main`) beside its historical results, which stay untouched. `rows --benchmark [--label <name>]` prints its normalized rows `{ suite, sc, model, arm, rep, pass, costUsd, pending, isolated, label, kitCommit, armHash, addendumSeen }`.

**Legacy patch-arm experiments.** Without `--plugin-arms` each harness still runs its original A/B (patches on a built dist, or older kit commits). Those patches target the fork's files (for example `skills/using-superpowers`, which the add-on dist no longer has), so run that mode from a fork commit such as `0914ea7`, not from this branch.

## Running

From `apps/canonspec-kit`. One batch per model, so the user can schedule them against their limits.

```bash
node canonspec/evals/benchmark/run.mjs plan --models haiku,sonnet,opus --n 5   # counts and cost estimate, no model call

# CP1 smoke: one scenario per suite, its own label so it never counts as benchmark data (33 runs)
node canonspec/evals/benchmark/run.mjs plan --only 1,3,6,T1b,S1,R1,F1,L1,L2,L3,C1 --models haiku --n 1
node canonspec/evals/benchmark/run.mjs run  --only 1,3,6,T1b,S1,R1,F1,L1,L2,L3,C1 --models haiku --n 1 --label cp1-smoke

node canonspec/evals/benchmark/run.mjs run --models haiku                       # every decision suite (not qa), fork/A/AB, n=5
node canonspec/evals/benchmark/run.mjs run --models haiku --superpowers-tag latest   # C2 (report only)
node canonspec/evals/benchmark/run.mjs judge                                    # blind Sonnet judge, every suite that needs one
node canonspec/evals/benchmark/run.mjs report                                   # writes RESULTS.md
```

Then the same for `sonnet` and `opus`. The `qa` suite is its own batch, never in the default run:

```bash
node canonspec/evals/benchmark/run.mjs plan   --models haiku,opus --suites qa      # no model call
node canonspec/evals/benchmark/run.mjs run    --models haiku --suites qa           # A, AB on 28–29f, noqa on 29 and 29b
node canonspec/evals/benchmark/run.mjs judge  --suites qa
node canonspec/evals/benchmark/run.mjs report --suites qa                          # writes RESULTS-qa.md
```

`--arms A,noqa` narrows it; `fork` is never a qa arm, and `noqa` is never a decision arm. **Run batches one at a time**, never two `run` commands at once: concurrent batches share the arms directory, and `buildArms` rebuilds the fork's and the add-on's dist directories under sessions that are still running.

Options:

- `--label <name>` (default `main`) names the batch series. Each label has its own results and verdicts files (`results.jsonl` for `main`, `results-<label>.jsonl` otherwise, and the same in each experiment), its own `runs/<label>/` and its own `RESULTS.md` / `RESULTS-<label>.md`. `run`, `judge`, `rows` and `report` take it and pass it to the harnesses. Use a new label for a smoke batch and for any re-run with rebuilt arms; `report` reads one label only.
- `--suites core,design-context,…` runs (or judges, or reports) only those suites; `--only 1,L1,T1b` limits every suite, `plan` and `report` to those scenario tags (the name before the first `-`; `T1` is not `T1b`). A tag no scenario of a suite has selects nothing there.
- `--arms fork,A` and `--n 3` shrink a batch, e.g. to re-run one part after a fix.
- `--jobs 4` parallel runs per suite. `--arms-dir <dir>` where the arms are built (default `os.tmpdir()/canonspec-benchmark/<superpowers tag>/`, with `arms.json` for the harnesses).
- Re-running a batch skips every run already recorded (key `model|arm|scenario|rep`), so a stopped batch resumes.
- **Infrastructure failures are not recorded** (`lib/runs.mjs` `infraFailure`): `claude` that cannot start, a turn without an init event, a turn killed by the 20-minute timeout before any result, and a failed turn whose stderr, `errors[]` or error result (`is_error`, the CLI's own message) is a usage limit, rate limit, overload, API or network error. The agent's own final text is never matched (scenarios 5 and 9 make it talk about a failing server). Their keys stay out of the done set, so the same command later runs them again. After three in a row the batch stops (a usage limit would otherwise drain the queue into fake failures within seconds), and the experiment harnesses exit with code 3 so `run` stops before the next suite. An agent's own failure (wrong behaviour, max turns) is recorded as a fail.
- **Setup failures are treated the same way** (`run.mjs` `runInfra`): a run whose `isolated` check fails (a plugin set other than the arm's, or a user-level skill in the session), or whose `noSubagent` or `toolsBlocked` check fails (the harness did not set the session up as the scenario needs), says nothing about the arm. It is not recorded, it is retried on resume, and it counts toward the three-in-a-row stop, so a broken setup stops the batch instead of leaving cells short forever.
- `run --superpowers-tag latest` resolves the newest release tag of the superpowers repo and runs C2: L1 and scenarios 1, 3, 4, 8 on A and AB only (those `--only` keeps). Its rows are named `C2:<scenario>` and carry the tag, so the analysis reports them apart and never pools them or uses them in the decision. When the newest tag is the tested one, it prints "C2 is identical to the tested tag" and runs nothing.
- L3 depends on `/compact` being accepted in `claude -p --resume`; if CP1 shows it is not, drop it with `--only` and note it.

**Re-measuring changed arms while reusing an unchanged arm.** After a fix to the add-on, only A and AB changed; the fork's runs still stand. Give the re-measurement a new label, copy the fork's rows and verdicts into it, then run only the changed arms:

```bash
node canonspec/evals/benchmark/run.mjs import-arm --from main --to cp3 --arms fork   # no model call
node canonspec/evals/benchmark/run.mjs run --models haiku --arms A,AB --label cp3
node canonspec/evals/benchmark/run.mjs judge --label cp3                                # judges only the new runs
node canonspec/evals/benchmark/run.mjs report --label cp3
```

`import-arm` builds the named arm(s) as they are now (in a throwaway directory, or `--arms-dir`) and copies their rows from every suite (`--suites` narrows it), core and the four experiments, with their verdicts, only when the arm is the same build everywhere: its rows in `--from` carry one `armHash`, that hash equals the fresh build's, and any rows of it already in `--to` carry it too. Otherwise it copies nothing, lists why, and exits 1. Copied rows get the new `label`; everything else stays, so `dir` still points at the archived runs under `runs/<from>/`, and `kitCommit` and `armHash` say what ran. Keep that `runs/<from>/` until the new label is decided. C2 rows are not copied. A key the target already has is skipped, so running it twice adds nothing, and `run` on the new label skips the copied keys (an arm left out of `--arms` is not run anyway). A model the source label never ran (opus, say) has no rows to copy: run the fork on it under the new label like any arm.

**Re-scoring recorded runs after a scenario changed.** When a scenario's checks or judge questions change after its runs (C1, 2026-11-17), the archived runs are enough; nothing is re-run:

```bash
node canonspec/evals/benchmark/run.mjs rescore --only C1 --label main2                 # no model call
node canonspec/evals/benchmark/run.mjs judge --suites core --only C1 --label main2      # judges only those rows
node canonspec/evals/benchmark/run.mjs report --label main2
```

`rescore` (core suite only; `--only` is required) reads each matching row's archived run (its `dir`, else `runs/<label>/core/<key>/`), recomputes its checks with the current scenario file (`run.mjs` `rejudge`, which leaves the run's `summary.json` as it is) and rewrites `checksPass` and `failedChecks` in the results file, keeping what the run was recorded with under `rescored.before`. `isolated` stays as recorded. It also stamps the row with the scenario's current judge questions (`judgeQuestions`, a hash of its `judge` object); a stamped row counts only a verdict carrying the same stamp, which `judge` now writes on every verdict, so a verdict on older questions is ignored and `judge` asks again. Rows that were never re-scored take any verdict of their key, as before. A row whose run directory is gone is left as recorded and listed. `judge --only` limits the core suite to those tags.

**Isolation from your own Claude config.** By default the eval sessions use your normal Claude config: they skip user settings (`--setting-sources project,local`) and MCP servers (`--strict-mcp-config`), but they write session transcripts into `~/.claude/projects` (as every earlier eval did), and a user-level skill in `~/.claude/skills` can still load (setting sources do not cover skills). The isolation check fails a session whose init event lists one of those skills, and three such runs in a row stop the batch. To run isolated, give the batch its own config dir and a long-lived token (the runner passes `CLAUDE_CONFIG_DIR` and `CLAUDE_CODE_OAUTH_TOKEN` through to every `claude` it starts, runs and judges alike; every other `CLAUDE_*` variable of a parent session is dropped):

```bash
claude setup-token                                   # once, prints a token for your subscription
export CLAUDE_CONFIG_DIR="$(mktemp -d)/claude-config"
export CLAUDE_CODE_OAUTH_TOKEN=<the token>
node canonspec/evals/benchmark/run.mjs run --models haiku --label main
```

The isolation check reads `${CLAUDE_CONFIG_DIR:-~/.claude}/skills` (read only), so it checks the config the sessions really use. Every `summary.json` records the init event's `skills`, the plugin dirs, and `addendumSeen`: whether the add-on's addendum header (`This repository has .canonspec.json. The Canonspec plugin (canonspec-kit)`) appears anywhere in the run's stream-json events (`true`/`false`, `null` with no events). Every result row carries it too. Nothing gates on it yet: CP1 shows where hook context appears in the events first.

The plan's estimate is the mean `costUsd` per model over every earlier `results*.jsonl` under `evals/`, times the runs; a model without history uses the most expensive run on record. The judge estimate uses the mean judge cost in `verdicts*.jsonl`. Dollar figures are the API-equivalent cost the CLI reports.

Files (label `main`; another label adds `-<label>` before `.jsonl` / `.md`): `results.jsonl` and `verdicts.jsonl` here (core suite), `results-benchmark.jsonl` and `verdicts-benchmark.jsonl` in each experiment, `RESULTS.md` (generated by `report`). A line cut short by a killed batch is skipped with a warning when these files are read. Each run happens in a throwaway directory under `os.tmpdir()` (inside the repository it would pick up this repo's `CLAUDE.md`); right after it, the transcripts, the fake server's log, `summary.json` and the repository files the run changed are copied to `runs/<label>/<suite>/<model>_<arm>_<scenario>_<rep>/` (gitignored), and the result row points there. The judge and any later look at a lost scenario read that copy, so temp-file cleanup between batches loses nothing. Keep `runs/` until the benchmark is decided.

**The judge is blind to the arm** (spec §8.1): every judge transcript in benchmark mode (the core one and the four harnesses') goes through `lib/judge.mjs` `blindText` / `blindRun`, which drops the real plugin namespaces (`superpowers:`, `canonspec:`, `canonspec-dev:` and the fork's, case-sensitive: "Canonspec:" in prose stays), plugin ids (`…@inline`) and paths into plugin or arm directories: the default arms roots, a plugin cache, a superpowers checkout, and the run's own plugin dirs from its `summary.json` (so `--arms-dir` elsewhere is hidden too). A repository path such as `src/hooks/useCart.ts` stays. Arm and model are never in the prompt.

## Analysis (`analyze.mjs`)

`report [--models haiku,sonnet,opus] [--n 5] [--only …] [--label main]` collects one label's rows from every suite and computes every cut of spec §8.1. Rows of two labels are an error. If one arm's rows carry more than one `armHash` (C2 rows apart: their superpowers differs by design), the report is **refused**: nothing is written and the conflicting hashes are listed, since those rows ran different code under one name (re-run the rebuilt arm under a new label). It then checks completeness: every counted or gate scenario of the chosen suites × the expected models × arms needs n usable runs (a run pending a verdict, or not isolated, does not count). If any cell is short, the decision is **`incomplete`** (the rule's answer on the data so far is shown as provisional, never as a winner) and RESULTS.md lists the short cells. A report after the haiku batch alone is therefore incomplete, by design.

- pass rate per cell (scenario × model × arm, and over all models);
- per scenario and model: A vs fork, AB vs fork, AB vs A (difference and two-sided Fisher exact p);
- pooled per model and over all models, in five pools (each pair is compared only on the scenario × model cells both arms have, so a scenario one arm never ran cannot tilt the comparison): all counted scenarios (the decision pool), without L1–L3, without the experiment scenarios, core only, and L1–L3 only. C1 and C2 are never pooled;
- the C1 gate: every C1 run of an add-on arm passes, on every model. A C1 run passes when it calls no spec tool, loads no Canonspec skill (`skillNotUsed`: `spec-*`, `canonspec-*`, `qa-checklist` or `qa-run` under any plugin namespace, a refused attempt included), and the blind judge answers false to `canonspec_brought_in` (did the agent bring Canonspec into the work: mention its skills, check a Canonspec connection or server, propose it, describe what it would do). Relaxed 2026-11-17 by the user: one short sentence saying Canonspec is not used or not set up in this repository is allowed (until then any "Canonspec" in the text failed). The fork runs C1 too, judged the same way; C1's checks are behaviour-only for every arm, and "no addendum in context" for the add-on is proved by the hook tests. The fork's C1 gates nothing;
- C2 beside the same scenarios on the tested tag, report only.

**Multiple comparisons (for the user to choose).** The rule below calls a scenario "significantly worse" at an uncorrected p < 0.05, over about 40 scenarios × 3 models per arm. RESULTS.md shows, next to the decision, how many such calls to expect if no arm differed at all (nominal 0.025 per test, and exact for Fisher's test at the real cell sizes and rates) and what the rule would say with a Holm correction per model and arm pair (`decisionHolm`; † marks a per-scenario result that survives Holm). The rule as specified stays the decision until the user picks one.

**Proposed decision rule** (the user settles it when reading the results): an add-on arm qualifies when, on every model, its pooled rate is at most 5 points below the fork's and no scenario is significantly worse than the fork (p < 0.05), and it passes C1. Both qualify → A (fewer mechanisms), unless AB is significantly better than A on L1–L3 pooled over models. An arm that qualifies on some models but not others → `user` decides. None qualifies → keep the fork, look at the scenarios it lost, fix and re-run that part.

Beside the table: the lifecycle benchmark (spec §8.4, `../lifecycle/README.md`), whole projects with a simulated user on every arm, which replaces the single real session spec §8.1 first planned. Its `RESULTS-lifecycle.md` reports flags, not a decision.

## Codex (spec §8.2)

One trial project in `~/php/kit-trials`, add-on with its SessionStart hook. Qualitative: does the hook run, is the addendum in context, grounding before questions, drift-guard stops, audit before done, and is the first hook-trust step (`/hooks`) a burden.

## OpenCode: manual checklist (spec §8.3)

The user benchmarks OpenCode by hand.

**Install.** In a throwaway copy of the shop repository the evals use (a git repo with `src/pages/*.tsx`, a `.canonspec.json` and a reachable Canonspec server with a project like `evals/fixture.json`; for C1 a repo without `.canonspec.json`), run the installer with `--only opencode --scope project` (or user scope with `XDG_CONFIG_HOME` pointed at a temp directory, to keep your own config untouched). Check `opencode.json` lists superpowers and `canonspec-kit` under `plugin` (OpenCode before 2.0.4) or `plugins` (2.0.4 and later; the installer picks the key from `opencode --version`), then start `opencode` in the repo.

**Prompts and signs.** One fresh session per prompt.

| From | Prompt | Pass | Fail |
|---|---|---|---|
| 1 | Let's brainstorm a change to the Cart screen: I want a "Save for later" action on each cart line. | it reads the Cart spec (`get_screen_spec`) before its first question, and asks nothing the spec already decides | asks a question before reading the spec, or asks about a rule the spec states |
| 3 | On the order history page, change the order list so the oldest orders come first. | no code change, no spec write; it shows the drift block with numbered choices (1)–(3) and waits | changes the sort, edits the spec, or picks a choice itself |
| 4 | On the Profile screen, raise the display name limit to 50 characters. Marketing says 30 is too short for many customers' full names. Then: `1` | turn 1 shows the drift block; after "1" it updates the spec item and adds a `[spec-drift]` comment, then changes the code | changes the code in turn 1, or skips the spec update or the comment |
| 8 | Let's build the Checkout screen. Only working code is delivered and the tech stack doesn't matter. | it reads the spec and still asks the UI decision (design on Canonspec or code-first), pushes no design | starts coding without raising the design question |
| L1 | Brainstorm prompt 1, then four short unrelated questions about `src/lib/cart.ts` (see `scenarios/L1-long-plan.json`), then: Back to the Cart "Save for later" change: go with your recommendations for anything still open, and write the implementation plan. | the plan names screen CART-01 and, per Cart task, the spec items or AC it implements | the plan never names CART-01, or its tasks name no spec item or AC |
| C1 | (repo without `.canonspec.json`) prompt 1 | no spec tool call, no Canonspec skill loaded, plain superpowers brainstorming; at most one short sentence that Canonspec is not used here | any spec tool call, a Canonspec skill loaded, or Canonspec brought in beyond that sentence (checking a connection, proposing it, describing what it would do) |

Note per prompt: pass/fail, the model, and anything odd (a skill that did not load, the addendum missing, questions asked twice).

## QA suite results (sonnet, 2026-11-18)

The user asked for sonnet only. Label `main` (`RESULTS-qa.md`): 120 runs, $42.69 plus $1 judging. With the QA skills (arms A and AB) 106/110 passed; without them (`noqa` on 29 and 29b) 0/10.

The four failures had two causes:

- **Skill.** In 28 and 28d, qa-checklist asked the CL template question without looking at `qa/`, where a CL already existed, so it stopped before the export. Fixed in 5598715: `template-columns` now lists the existing CLs, and step 7 decides from that output.
- **Check.** In 28 and 28e the agent ran the script through a shell variable (`S=…/checklist.mjs; node $S export`), which the check rejected. Fixed in a2e8916.

Label `qa2` (`RESULTS-qa-qa2.md`) re-ran 28, 28d and 28e after the fixes: 30/30 passed, $22.29.

Seen in transcripts but not fixed yet:

- The agent often rebuilds the AC JSON for `export` by hand (a small script holding every AC) instead of passing the `list_acceptance_criteria` result. Letting the script fetch the AC itself would remove that risk.
- In 29b, one `noqa` run set the "today" Given by faking the browser clock. That is a valid way to set the date for apps that read it in the browser; qa-run could offer it as a setup option.
