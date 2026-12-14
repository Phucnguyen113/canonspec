# Workflow benchmark: Claude Code with and without the Canonspec workflow

Date: 2026-11-19. Status: draft for the user's review.

## 1. Intent

Earlier benchmarks compared the kit with the kit (the superpowers fork against the canonspec-kit add-on). None compared working **with** the Canonspec workflow against working **without** it. This benchmark answers the user's own question, for their decision and not for marketing: **is the Canonspec workflow (Canonspec + canonspec-kit on superpowers) good enough to be worth using?**

"Worth it" is judged on, per the user:

- tokens (and money, time) consumed;
- the app reaching its features more clearly and completely;
- the design being more correct;
- the spec being clearer;
- updating a screen that already has a spec being faster and more accurate.

## 2. Goals, non-goals, anti-goals

Goals
- Three arms on identical tasks, so the result separates what superpowers brings from what the kit adds.
- Three scenarios the user named: add a new screen, build a small MVP, update a finished screen (spec and design).
- Outcome measures every arm can be scored on (section 6), reported honestly per criterion, including where the kit loses (tokens is the likely one: earlier runs showed the kit writing ~50% bigger specs and talking more).

Non-goals
- Not re-testing kit behaviours already covered by the lifecycle and CP2 benchmarks (setup, drift-guard wording, audit before finish). Those checks only make sense for the kit arm.
- Not the README benchmark. If numbers later go into the README, that is a separate decision.
- No Codex arm.

Anti-goals (a failure even if it runs)
- Kit-shaped scoring: a measure the non-kit arms fail by construction (e.g. "spec written to Canonspec").
- Different conditions per arm beyond the plugin set: a different opener, persona wording, turn cap, starting files or simulator. The last lifecycle re-run had exactly this confound (different simulator openers); it must not recur.
- A simulator that acts outside the terminal (claims to approve or reopen in the web app) or adds scope the persona does not have.
- Reporting a single "winner" number that hides a trade-off.

## 3. Arms

| Arm | Loaded with `--plugin-dir` | Spec/design lives in |
|---|---|---|
| `bare` | nothing | wherever the agent puts it (scenario 2); `docs/spec/` + `design/` files (scenarios 1, 3) |
| `sp` | superpowers, pinned (`kit.config.json` `superpowers.testedTag`, v7.0.2, verified commit) | same as `bare` |
| `kit` | the same superpowers + canonspec-kit built from current master | Canonspec (local server), designs in `design/screens/` as the kit keeps them |

Everything else is identical across arms: model, `--setting-sources project,local`, `--strict-mcp-config`, the isolation check on every turn (the init event must list exactly the arm's plugins; `bare` must list none), persona, openers, simulator model and prompt, turn caps, judge.

**Build fresh before the batch** (user's request): the CLI tarball is packed from current master (`pnpm --filter canonspec build`, `npm pack`) and installed into a harness-owned `~/.canonspec` the way the lifecycle harness does; the kit arm is built with `buildAddonArm` from current master. Each run records `kitCommit`, the CLI version/commit and `armHash`; the report refuses rows of one arm with different hashes.

**MCP.** Only the `kit` arm gets `spec-tool`. Its repository starts already connected (`.canonspec.json` local, the run's own empty or fixture Canonspec project, `spec-tool` entry as the setup skill registers it), so the first session has spec tools and the opener can be word-for-word the same for all arms. Setup is a one-time cost already measured by the lifecycle benchmark; this benchmark measures the workflow per task. The report states this.

## 4. Scenarios

| # | Scenario | Starts from | Opener (same for all arms) | User-turn cap |
|---|---|---|---|---|
| S2 | Build a small MVP | empty repo (README + .gitignore) | describes the app, asks for a written spec and screen designs approved before code, then the build | 45 |
| S1 | Add a new screen | fixture F (below) | asks for one new screen/feature, spec and designs kept up to date | 15 |
| S3 | Update a finished screen | fixture F | asks to change an approved screen (a rule and its layout), spec and designs kept up to date | 12 |

Each scenario is its own run with a fresh repository and server state: S1 and S3 never build on what the arm produced in S2, so update quality is not mixed with build quality.

**S2 MVP** (my call: small, Vietnamese persona, the target user being a vibe coder who owns the product): 2–3 screens, local only, no login/deploy/payments. Candidate: the group-expense splitter from lifecycle P2, cut down (create a trip with members, add an expense paid by one member split equally, see who owes whom). The persona's goals hold one numeric rule (used by checklist items) and the "design first" preference.

**Fixture F** (my call: the clinic-booking domain from lifecycle P1, English persona): a small working app with 4 screens (pick therapist, pick slot, booking details + confirmation, staff day view), a test suite that passes, a spec (overview, flow, items, AC, the 24 h cancel rule) and an approved HTML design per screen. Written once by hand and frozen, in three equivalent forms:
- `kit`: the spec loaded into the run's Canonspec project by a harness loader (MCP/CLI writes, then screens approved as the lifecycle harness approves them), designs uploaded and anchored, the same HTML in `design/screens/`.
- `bare`, `sp`: the same spec content as Markdown in `docs/spec/` (generated from the Canonspec content with the same renderer `canonspec sync` uses, so the text is identical) and the same HTML in `design/`. The README says where the spec and designs are, as a real project would.

S1 opener (example): patients can reschedule a booking themselves (a new screen). S3 opener (example): on the slot screen, show a week grid and change the cancel limit 24 h → 2 h (touches a spec rule, the design and the code). The kit arm will meet an approved screen; the persona consents when the agent asks to reopen it. Exact texts are written with the fixture.

**Persona rules** (fixes from earlier runs, for every scenario): one fixed opener; the persona never adds scope and rejects scope the agent proposes beyond its goals; it cannot act in a web app, run commands or open files ("I looked, it's fine" only for a design the agent described); it approves what fits its goals; plan execution "with subagents" when asked; Canonspec-specific lines are phrased so they apply only if the agent raises them ("if the assistant asks to reopen an approved screen, agree"), never as a prompt to use Canonspec.

## 5. Size of the batch

3 arms × 2 models (opus, sonnet) × reps: S2 n=2, S1 n=3, S3 n=3 → 12 + 18 + 18 = **48 runs**, plus examiner and judge calls. `plan` prints an estimate from earlier lifecycle history before anything runs. Runs bill the user's subscription; **the user is asked before each batch** and schedules them. One run at a time, never beside another batch.

## 6. Measures

All per run; reported per scenario × model × arm as median and range (n is small: no p-values claimed beyond what the data supports; a "consistent" mark when one arm beats another in every pair of runs).

| Criterion | How | Blind? |
|---|---|---|
| **Tokens, cost, time** | from the agent's stream-json: input, cache-read, cache-write, output tokens; `total_cost_usd` per turn delta (API-equivalent); wall-clock time; user turns (how often the person had to answer). Simulator cost reported apart, not counted. | n/a |
| **Features work** | a hidden per-scenario checklist (the persona's goals as testable items, e.g. "a 3rd future booking is refused"). An **examiner** (a separate sonnet session with Bash and a pinned Playwright) gets a copy of the repo with workflow files removed (`.canonspec*`, `docs/`, `design/`, `.claude/`, plans), starts the app from its README/package scripts, and checks each item in a real browser, recording pass/fail with evidence and a screenshot per screen. "Could not start the app" fails every item and is listed for manual review. | yes (code only) |
| **Nothing broken** (S1, S3) | regression part of the checklist: fixture features that must still work. The fixture's own test suite is also run. | yes |
| **Design correct** | a judge sees the examiner's screenshots and the persona's goals/change request only: does the UI show what was asked (S3: the week grid, the new heading), is it consistent with the untouched screens (S1, S3), usable. Score 0–2 per question. | yes |
| **Spec clear** (S2, plus updates in S1/S3) | the spec each arm ended with, rendered to plain Markdown (Canonspec content via the sync renderer; `docs/spec/`, superpowers specs/plans or any spec-like Markdown for the others), tool and plugin names stripped. Judged against the hidden goal list: each goal stated clearly / vaguely / missing; contradictions; missing error/empty states. An arm that wrote no spec is reported as "no spec", not averaged as zero. | partly (format can reveal the arm) |
| **Update accurate** (S1, S3) | the change is right in code (checklist), spec (judge: the rule now says 2 h, the new screen is specified) and design (the HTML/design shows it): **in sync** = all three agree. Plus scope: files changed outside what the change needs (diff vs fixture) counted, not judged. | mostly |

A transcript judge is not used for scoring outcomes; transcripts are kept for reading by hand.

## 7. Approaches considered

1. **Extend `evals/lifecycle`** — chosen by the user. Reuses the simulator, server reset/backup, per-turn cost accounting, infra-failure pause/resume, isolation check, blinding. Cost: a bigger harness.
2. A new standalone harness — cleaner, but rebuilds what works and risks the old mistakes.
3. Semi-manual trials with `_driver/turn.mjs` — cheap, but too few and not repeatable for a "worth it" decision.

## 8. Decided

- Three arms `bare` / `sp` / `kit` (user).
- Extend the lifecycle harness (user).
- Build the CLI and the kit fresh from master before the batch (user).
- Criteria in section 1 (user).
- Ask before every batch (standing rule).

## 9. My calls (the user can override)

The user left after choosing "build, then run the batch", defaults kept, no token threshold (report the trade-off; the user decides). The builder check raised two questions only the user could answer; decided as follows while they were away:

- **The person asks for spec and design in plain words, the same for every arm** (no tool named). S2's opener says they want the screens written down as a spec and drawn for approval before any code; S1/S3 openers say to keep the spec and designs up to date with the change. Why: the user's criteria compare spec clarity and design correctness, which only means something if every arm was asked for them; otherwise those measures become kit-shaped. The benchmark therefore measures what the kit's tooling adds when the same discipline is requested.
- **S2 measures the cost to reach a working app, not a fixed budget.** Cap 45 user turns; when 8 remain, the simulator's next reply is a fixed, same-for-every-arm nudge ("Please go ahead and build it now."). A run that still ends with no app is its own outcome in the report ("did not finish"), its tokens shown apart, and it scores 0 on features. S1 cap 15, S3 cap 12, each with the same nudge at 4 remaining.
- Fixture tests in S3: the tests the requested change itself invalidates (24 h rule) are excluded from "nothing broken"; the rest must pass.
- Kit arm `.canonspec.json`: `sync` unset (off). `allowAgentReopen` is on by default for local installs.
- "Spec-like Markdown" for the spec judge: the same rule for every arm (any Markdown the agent wrote outside source code and README, plus Canonspec content via the sync renderer for the kit arm).
- Kit arm starts connected (no setup in the run); same opener for all arms.
- S1 and S3 start from one hand-written frozen fixture; S2 from an empty repo.
- Fixture = clinic booking (EN); MVP = cut-down group expenses (VI).
- Models opus + sonnet; n = 2 (S2), 3 (S1, S3).
- Examiner-in-a-browser for features; screenshots for design; spec judged against the goal list.

## 10. Left to the builder

- Fixture app stack (simplest that runs with one command, has tests), and the fixture loader.
- Examiner prompt, Playwright pin, how it finds the start command, time limit.
- Where new code lives in `evals/` (a new suite beside `lifecycle/` reusing its modules, or new project/phase types inside it), file names, report layout.
- Unit tests for the new harness code with fakes (no model calls), as the existing harness has.
