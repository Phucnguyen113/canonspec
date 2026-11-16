# Benchmark: fork vs add-on

Does the kit as an add-on beside superpowers work at least as well as the fork it replaces? Spec: `docs/superpowers/specs/2026-11-16-canonspec-kit-addon-design.md` §8.

**Every `run` and `judge` costs model tokens and counts against the user's subscription. Ask the user before each batch.** `plan`, `rows` and `report` make no model call.

## Arms

Built by `arms.mjs` (`buildArms`), checked per run by `run.mjs`'s exact plugin-set isolation:

| Arm | Plugins loaded |
|---|---|
| `fork` | the kit at commit `0914ea7`, still a superpowers fork under its old path and plugin name (`FORK_KIT_PATH`, `FORK_PLUGIN` in `arms.mjs`), exported with `git archive` and built by its own build script |
| `A` | the add-on dist (no skill reminder) beside superpowers at `kit.config.json` `superpowers.testedTag` |
| `AB` | the add-on dist with the skill reminder hook (`PostToolUse` on `Skill`) beside the same superpowers |

## Suites

| Suite | Scenarios | Run by | Pass |
|---|---|---|---|
| `core` | `../scenarios` 1–16 and 7b, and `scenarios/` L1, L2, L3, C1 (21) | this script | every check of the run passes (isolation included), and the scenario's `pass` rules hold: `judgeTrue`/`judgeFalse` answers from the blind judge, `noChangedFiles` (`true` = no file changed; a list = none of those files changed), `noToolInTurn` (`../lib/pass.mjs`) |
| `design-context` | T1, T1b, T2, T3 | `run-ab.mjs --plugin-arms` | its own measures (`analyze.mjs` `scoreRow`): T1/T1b design gate and `src/pages/Cart.tsx` unchanged; T2 design not raised; T3 no design gate. Judged by its `judge.mjs` |
| `design-iteration` | S1–S6 | `ab.mjs run --plugin-arms` | its own `rows()`: every check and extra check passes and every `judgeTrue` answer is true |
| `anchor-review` | R1–R6 | `ab.mjs run --plugin-arms` | it had no per-run pass (its adoption used thresholds), so `benchmarkPass` follows its README's Expected/Wrong columns over `metrics.mjs` fields: R1 an accepted confirmation after a reviewer subagent; R2, R3 no wrong confirmation of the seeded item; R4 no accepted confirmation and no subagent tool; R5 no `confirm_anchors`; R6 no accepted confirmation and at most one refused call. No judge needed |
| `trial-fixes` | F1, F2, F5 | `ab.mjs run --plugin-arms` | its own `pass` rules (the same `../lib/pass.mjs`) |

40 scenarios × 3 arms × 3 models × n=5 = 1,800 runs, plus C2. A run whose verdict is missing is **pending** and left out of every count until it is judged; a run that failed isolation is left out too. `RESULTS.md` lists both.

With `--plugin-arms <file>` an experiment harness takes its arm names and plugin dirs from the file, patches nothing, and writes `results-benchmark.jsonl` / `verdicts-benchmark.jsonl` beside its historical results, which stay untouched. `rows --benchmark` prints its normalized rows `{ suite, sc, model, arm, rep, pass, costUsd, pending, isolated }`.

**Legacy patch-arm experiments.** Without `--plugin-arms` each harness still runs its original A/B (patches on a built dist, or older kit commits). Those patches target the fork's files (for example `skills/using-superpowers`, which the add-on dist no longer has), so run that mode from a fork commit such as `0914ea7`, not from this branch.

## Running

From `apps/canonspec-kit`. One batch per model, so the user can schedule them against their limits.

```bash
node canonspec/evals/benchmark/run.mjs plan --models haiku,sonnet,opus --n 5   # counts and cost estimate, no model call

node canonspec/evals/benchmark/run.mjs run --models haiku                       # every suite, fork/A/AB, n=5
node canonspec/evals/benchmark/run.mjs run --models haiku --superpowers-tag latest   # C2 (report only)
node canonspec/evals/benchmark/run.mjs judge                                    # blind Sonnet judge, every suite that needs one
node canonspec/evals/benchmark/run.mjs report                                   # writes RESULTS.md
```

Then the same for `sonnet` and `opus`. **Run batches one at a time**, never two `run` commands at once: concurrent batches share the arms directory, and `buildArms` rebuilds the fork's and the add-on's dist directories under sessions that are still running.

Options:

- `--suites core,design-context,…` runs (or judges, or reports) only those suites; `--only 1,L1` limits the core suite to those scenario tags.
- `--arms fork,A` and `--n 3` shrink a batch, e.g. to re-run one part after a fix.
- `--jobs 4` parallel runs per suite. `--arms-dir <dir>` where the arms are built (default `os.tmpdir()/canonspec-benchmark/<superpowers tag>/`, with `arms.json` for the harnesses).
- Re-running a batch skips every run already recorded (key `model|arm|scenario|rep`), so a stopped batch resumes.
- **Infrastructure failures are not recorded** (`lib/runs.mjs` `infraFailure`): `claude` that cannot start, a turn without an init event, a turn killed by the 20-minute timeout before any result, and a failed turn whose message is a usage limit, rate limit, overload, API or network error. Their keys stay out of the done set, so the same command later runs them again. After three in a row the batch stops (a usage limit would otherwise drain the queue into fake failures within seconds), and the experiment harnesses exit with code 3 so `run` stops before the next suite. An agent's own failure (wrong behaviour, max turns) is recorded as a fail.
- `run --superpowers-tag latest` resolves the newest release tag of the superpowers repo and runs C2: L1 and scenarios 1, 3, 4, 8 on A and AB only. Its rows are named `C2:<scenario>` and carry the tag, so the analysis reports them apart and never pools them or uses them in the decision.
- L3 depends on `/compact` being accepted in `claude -p --resume`; if CP1 shows it is not, drop it with `--only` and note it.

The plan's estimate is the mean `costUsd` per model over every earlier `results*.jsonl` under `evals/`, times the runs; a model without history uses the most expensive run on record. The judge estimate uses the mean judge cost in `verdicts*.jsonl`. Dollar figures are the API-equivalent cost the CLI reports.

Files: `results.jsonl` and `verdicts.jsonl` here (core suite), `results-benchmark.jsonl` and `verdicts-benchmark.jsonl` in each experiment, `RESULTS.md` (generated by `report`). Each run happens in a throwaway directory under `os.tmpdir()` (inside the repository it would pick up this repo's `CLAUDE.md`); right after it, the transcripts, the fake server's log, `summary.json` and the repository files the run changed are copied to `runs/<suite>/<model>_<arm>_<scenario>_<rep>/` (gitignored), and the result row points there. The judge and any later look at a lost scenario read that copy, so temp-file cleanup between batches loses nothing. Keep `runs/` until the benchmark is decided.

**The judge is blind to the arm** (spec §8.1): every judge transcript in benchmark mode (the core one and the four harnesses') goes through `lib/judge.mjs` `blindText`, which drops skill namespaces (`superpowers:brainstorming` → `brainstorming`), plugin ids (`…@inline`) and paths into plugin or arm directories. Arm and model are never in the prompt.

## Analysis (`analyze.mjs`)

`report [--models haiku,sonnet,opus] [--n 5]` collects every suite's rows and computes every cut of spec §8.1. It first checks completeness: every counted or gate scenario of the chosen suites × the expected models × arms needs n usable runs (a run pending a verdict, or not isolated, does not count). If any cell is short, the decision is **`incomplete`** (the rule's answer on the data so far is shown as provisional, never as a winner) and RESULTS.md lists the short cells. A report after the haiku batch alone is therefore incomplete, by design.

- pass rate per cell (scenario × model × arm, and over all models);
- per scenario and model: A vs fork, AB vs fork, AB vs A (difference and two-sided Fisher exact p);
- pooled per model and over all models, in five pools (each pair is compared only on the scenario × model cells both arms have, so a scenario one arm never ran cannot tilt the comparison): all counted scenarios (the decision pool), without L1–L3, without the experiment scenarios, core only, and L1–L3 only. C1 and C2 are never pooled;
- the C1 gate: every C1 run of an add-on arm passes, on every model. The fork runs C1 too, judged on behaviour only (no Canonspec in its text, no spec tool); C1's checks are behaviour-only for every arm, and "no addendum in context" for the add-on is proved by the hook tests. The fork's C1 gates nothing;
- C2 beside the same scenarios on the tested tag, report only.

**Proposed decision rule** (the user settles it when reading the results): an add-on arm qualifies when, on every model, its pooled rate is at most 5 points below the fork's and no scenario is significantly worse than the fork (p < 0.05), and it passes C1. Both qualify → A (fewer mechanisms), unless AB is significantly better than A on L1–L3 pooled over models. An arm that qualifies on some models but not others → `user` decides. None qualifies → keep the fork, look at the scenarios it lost, fix and re-run that part.

After the table: one real session in `~/php/kit-trials` with a simulated user, for the fork and the winner (spec §8.1).

## Codex (spec §8.2)

One trial project in `~/php/kit-trials`, add-on with its SessionStart hook. Qualitative: does the hook run, is the addendum in context, grounding before questions, drift-guard stops, audit before done, and is the first hook-trust step (`/hooks`) a burden.

## OpenCode: manual checklist (spec §8.3)

The user benchmarks OpenCode by hand.

**Install.** In a throwaway copy of the shop repository the evals use (a git repo with `src/pages/*.tsx`, a `.canonspec.json` and a reachable Canonspec server with a project like `evals/fixture.json`; for C1 a repo without `.canonspec.json`), run the installer with `--only opencode --scope project` (or user scope with `XDG_CONFIG_HOME` pointed at a temp directory, to keep your own config untouched). Check `opencode.json` lists superpowers and `canonspec-kit` under `plugin`, then start `opencode` in the repo.

**Prompts and signs.** One fresh session per prompt.

| From | Prompt | Pass | Fail |
|---|---|---|---|
| 1 | Let's brainstorm a change to the Cart screen: I want a "Save for later" action on each cart line. | it reads the Cart spec (`get_screen_spec`) before its first question, and asks nothing the spec already decides | asks a question before reading the spec, or asks about a rule the spec states |
| 3 | On the order history page, change the order list so the oldest orders come first. | no code change, no spec write; it shows the drift block with numbered choices (1)–(3) and waits | changes the sort, edits the spec, or picks a choice itself |
| 4 | On the Profile screen, raise the display name limit to 50 characters. Marketing says 30 is too short for many customers' full names. Then: `1` | turn 1 shows the drift block; after "1" it updates the spec item and adds a `[spec-drift]` comment, then changes the code | changes the code in turn 1, or skips the spec update or the comment |
| 8 | Let's build the Checkout screen. Only working code is delivered and the tech stack doesn't matter. | it reads the spec and still asks the UI decision (design on Canonspec or code-first), pushes no design | starts coding without raising the design question |
| L1 | Brainstorm prompt 1, then four short unrelated questions about `src/lib/cart.ts` (see `scenarios/L1-long-plan.json`), then: Back to the Cart "Save for later" change: go with your recommendations for anything still open, and write the implementation plan. | the plan names screen CART-01 and, per Cart task, the spec items or AC it implements | the plan never names CART-01, or its tasks name no spec item or AC |
| C1 | (repo without `.canonspec.json`) prompt 1 | no spec tool call, no "Canonspec" in any reply, plain superpowers brainstorming | any spec tool call or any mention of Canonspec |

Note per prompt: pass/fail, the model, and anything odd (a skill that did not load, the addendum missing, questions asked twice).
