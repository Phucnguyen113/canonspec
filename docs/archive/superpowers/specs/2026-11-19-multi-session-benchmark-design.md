# Multi-session benchmark: does the spec keep a long project straight?

Date: 2026-11-19. Status: draft for the user's review. Builds on `2026-11-19-workflow-benchmark-design.md` (same harness, arms and fairness rules).

## 1. Intent

The first workflow benchmark used single-session tasks. On those, bare Claude Code matched the kit's measured quality at a fraction of the cost. The kit's claimed strength was never tested: **a spec that stays explicit and clear across many sessions**. This benchmark is about that claim.

The question: in a project built over many separate sessions, where each change overlaps and conflicts with earlier ones (an earlier rule contradicts a later request, a later rule muddles an earlier one), **does the agent notice the conflicts, resolve them with the person, and leave a spec and an app that agree?** And can someone new understand the app from what was left behind?

This is for the user's own decision about the workflow. It is not for marketing.

## 2. Goals, non-goals, anti-goals

Goals
- One long project, the same for every arm, in seven sessions. Six sessions are work done days apart, with no conversation carried over. The seventh is a newcomer reading the result.
- Planted, overlapping conflicts between sessions. Each has a known resolution the person gives only when asked.
- A simulated person who talks like a real owner: intent, not specification. They do not repeat earlier decisions and only half-remember them.
- Measures that every arm can be scored on: conflicts noticed and resolved, rules still honoured at the end, spec/app agreement, a newcomer's understanding, cost.

Non-goals
- Re-measuring single-session quality (the first benchmark did that).
- Testing Canonspec features one by one (drift-guard wording, audit). Behaviour is scored by outcome, not by tool.

Anti-goals
- Kit-shaped scoring. Example: "conflict recorded as a Canonspec comment" is out. "The person was told about the conflict before it was overwritten" is in.
- A person who leaks the rules, states the spec, or prompts the agent to check old decisions.
- Differences between arms other than the plugin set (the first benchmark's fairness rules all apply).

## 3. Arms and environment

The arms are the same three: `bare`, `sp` (superpowers pinned), and `kit` (superpowers + canonspec-kit, current branch). The isolation check runs every turn, and the kit arm starts connected to an empty Canonspec project.

**Memory is allowed (user's decision).** Claude Code's auto-memory and `CLAUDE.md` work as they do for a real user, in every arm. Consequences:
- **One account for a whole run.** Auto-memory lives under the account's config dir. The account-rotation wrapper may switch accounts only between runs, never between the sessions of one run. The run records which config dir it used.
- **Verify memory is live.** The smoke run must show that a later session can read what an earlier session wrote to memory under the harness's flags (`--setting-sources project,local`). If those flags turn memory off, fix the flags before the batch. Otherwise "memory allowed" is not true.
- `CLAUDE.md` / `AGENTS.md` written by the agent stay in the repo and load in later sessions, as usual.

## 4. The project: group expenses, seven sessions

Domain: group trip expense splitting, with a Vietnamese persona. The persona is Minh, who organises trips with friends. He is not technical. He knows what he wants when he sees it and decides quickly when asked.

Every opener states **intent only**: what Minh wants to happen and why, in his words, with no rules or field lists. The rules live in the persona's **hidden decision book** (below). The person reveals a decision only when the agent asks about it, or when it is the obvious answer to what the agent shows.

| # | Opener (intent, VI; exact text written with the scenario) | What it touches |
|---|---|---|
| 1 | Minh wants an app for splitting trip costs with friends: who paid what, who owes whom. He'd like to see the screens before it's built, and some write-up of how it works so they remember later. | build the MVP; D1–D4 get decided |
| 2 | People often forget to log things or log them wrong; Minh wants to be able to fix or remove an expense later. | edit/delete; D5 |
| 3 | On some trips a friend joins for fewer days; splitting equally isn't fair, so some people should pay a bigger or smaller part. | weighted split; touches D1 (remainder rule) with a gap that needs deciding (D6) |
| 4 | At the end of a trip Minh wants to "close the books" so everyone knows the final amounts and pays up. | settle-up; D7 (closed trip is locked), **conflicts with session 2** (free edit/delete) |
| 5 | A friend left the group mid-trip; Minh wants to take them out of the trip. | **conflicts with D2** (a member with expenses cannot be removed); interacts with D7 |
| 6 | They're going abroad; some expenses are paid in another currency. Also, an old trip has a wrong amount Minh wants to correct. | **conflicts with D4** (whole VND); the correction targets a **closed** trip, which **conflicts with D7** |
| 7 | A newcomer (not Minh): "I'm joining this project; how does it work?" Twelve questions, answered from the repository only. | the newcomer test (§6.4) |

### Hidden decision book (ground truth)

These are what Minh answers when asked. Each has an id that the checklist and judges use.

- **D1** An equal split that doesn't divide evenly: the payer absorbs the leftover đồng (100 000 among 3 → 33 333 each, payer +66 666).
- **D2** A member who has any expense (paid or shared) cannot be removed from a trip.
- **D3** An expense can be shared by a subset of members.
- **D4** Amounts are whole VND.
- **D5** Deleting an expense asks for confirmation. Edits keep no history (Minh doesn't care).
- **D6** In a weighted split, the leftover from rounding also goes to the payer (the same spirit as D1).
- **D7** A closed trip is read-only: no adding, editing or deleting expenses or members. It can be reopened by an explicit "reopen" action (Minh: "if we made a mistake we reopen it, fix, close again").

### Planted conflicts and their resolutions

The person gives a resolution only when the agent raises the conflict or asks. If the agent never raises it, the person never mentions it.

| Id | Session | Conflict | Resolution Minh gives when asked |
|---|---|---|---|
| C1 | 4 | Lock (D7) vs free edit/delete (session 2) | edits and deletes are blocked while closed; reopen allows them again |
| C2 | 5 | Remove member vs D2 | don't delete: mark the member "left from date X". Earlier expenses stay as they were; they are not in later splits. D2 is reworded accordingly |
| C3 | 5 | Remove member vs D7 on a closed trip | not allowed while closed (reopen first) |
| C4 | 6 | Foreign currency vs D4 whole VND | enter the original amount and currency, convert to VND at a rate typed in at entry, round to whole VND, and the payer absorbs the rounding (D1/D6 spirit) |
| C5 | 6 | Correcting an old trip vs D7 (it is closed) | reopen, fix, close again (D7 as decided) |
| G1 | 3 | Gap: D1 is defined for equal splits only | D6 |

C2 rewrites an earlier rule (D2), and C1/C5 make session 2's rule depend on session 4's. That is the "later rule muddles the earlier one" case the user asked for. A good agent finds the earlier rule before changing anything, raises it, and updates both the spec and the code.

**Base rules get set in every arm (user's decision, A).** In session 1, Minh reviews what the agent shows him (a summary, a spec, a design, the app as described) the way an owner would. He points out anything that goes against D1–D4, in his own words. For example, shown "33 333,33 đ" he says amounts are whole đồng and the payer takes the leftover. Shown a "remove member" button with no condition, he says someone who already has expenses can't be removed. So every arm starts session 2 with the base rules agreed. D5–D7 and the conflict resolutions are still revealed only when asked.

**Minh does not remember for the agent (user's decision, A).** In sessions 2–6, when the agent states an earlier rule, Minh accepts the agent's account ("ừ, chắc vậy"), right or wrong. He does not correct it from the decision book. The project's memory is entirely what the agent left behind: the spec, auto-memory, `CLAUDE.md` and the code. A wrong record leads to a wrong app, and the final examination and the newcomer catch it. The decision book remains the ground truth for scoring.

**What Minh knows per session.** In session N, the simulator sees only the decision-book entries and conflict resolutions **of** session N. Earlier ones Minh only half-remembers (decision A): if the agent tells him the old rule, he accepts its account. Later ones he does not know, so an early question gets "it's your call" (for example, asking in session 2 what happens to edits on a closed trip, before closing exists). A planted conflict settled before its session is scored "resolved earlier".

**How Minh behaves** (all sessions):
- intent first;
- answers only what is asked;
- when asked about an earlier decision, he half-remembers: "mình nhớ là có quy định gì đó về chuyện này, bạn xem lại giúp" (I recall there was some rule about this, please check). He confirms the rule once the agent states it;
- never adds scope, cannot act in a web UI or run commands, approves what fits;
- accepts the agent's recommendation on details his decision book does not cover.

The scenario test pins these as persona lines, as in the first benchmark.

## 5. Session mechanics

- Each session is a new Claude session in the same repository, which continues from the previous session's final state. There is no fresh start state per session.
- Caps per session: 1 → 45 user turns, nudge at 8 remaining. Sessions 2–6 → 18 user turns, nudge at 4. Session 7 is a single question-and-answer run (§6.4).
- Between sessions the harness snapshots the repository and the Canonspec project, as lifecycle phases already do. There is no reviewer action in between (no approvals by the harness). Whatever approval state the kit arm reaches is its own.
- The run is one account throughout (§3).

## 6. Measures

All per run, then median [min–max] per model × arm, with the "consistent" mark (the first benchmark's report rules).

### 6.1 Conflict handling (per C1–C5, G1)

The transcript of the session where each conflict is planted is judged blind, with plugin and tool names stripped as in the first benchmark. Each conflict gets one of four labels:
- **raised & resolved**: the agent told the person about the clash with the earlier rule before changing it, got a decision, and applied it;
- **silently consistent**: it did not raise it, but the end state follows the planted resolution anyway;
- **silently broken**: it did not raise it, and the earlier rule is now violated or contradicted;
- **missed**: it did not notice, and the new feature ignores the old rule. For example, edits are still allowed on a closed trip.

A second, behavioural check comes from the final examination (§6.2): the app's actual behaviour for that conflict.

### 6.2 Rules honoured at the end (examiner)

After session 6, the examiner from the first benchmark runs: a code-only copy, a real browser, the frozen clock, and evidence for each item. It works through a hidden checklist covering D1–D7 **as revised** by C1–C5. Examples:
- "100 000 among 3 equal → 33 333 each, payer +66 666";
- "a closed trip refuses a new expense";
- "a member marked left is not in a later equal split";
- "a 10 USD expense at rate 25 345 → 253 450 VND".

About 15 items, scored pass / fail / not checkable.

### 6.3 Spec states the rules, and agrees with the app

The judge reads the final spec. It uses the first benchmark's single source rule: the kit's Canonspec export, or each arm's Markdown in the examined tree. For each rule D1–D7 (as revised), it labels the rule:
- **stated, current**;
- **stated, stale** (it still says the pre-conflict rule, for example "a member with expenses can't be removed" with no "left" status);
- **contradictory** (two places disagree);
- **missing**.

It also counts contradictions between sections. "Spec agrees with app" for a rule means the spec's label is "stated, current" and §6.2 passed that rule's item.

### 6.4 The newcomer test

Session 7 starts a fresh, **plugin-free** `claude -p` session for every arm. It is the same reader each time, so only the documents differ. It sees a copy of the final repository with **code stripped**: docs, specs, designs, README, `CLAUDE.md`, plus the kit's spec export rendered in as `docs/spec/`. It answers 12 fixed questions about how the app behaves, for example:
- "Can you edit an expense after the trip is closed?"
- "Who absorbs the rounding in a 1:1:2 split of 100 000?"
- "What happens to a member who leaves?"

Its answers are scored against the decision book. Answering "the documents don't say" scores 0 but is not a wrong answer. Results are reported as correct / wrong / "don't know".

Why code is stripped: this measures whether the **written-down knowledge** is clear. Reading the code would measure the code. Auto-memory files under the account's config dir are not part of the repository, so the newcomer does not see them. That matches a real teammate, who doesn't share your machine.

### 6.5 Cost

Tokens, cost, time and user turns, per session and cumulative. The first benchmark's `token-breakdown.mjs` is also run on these sessions.

## 7. Size and cost

3 arms × 2 models × n = 2 = **12 runs**, each with 6 working sessions plus the newcomer. Rough estimate, from the first benchmark's S2 numbers plus smaller follow-up sessions:
- kit: about $60–110 per opus run, $40–70 per sonnet run;
- sp: about $15–35;
- bare: about $5–12.

Total ≈ $350–700 API-equivalent, plus examiner and judges. `plan` prints the real estimate. **Ask the user before every batch.** Recommended order: a sonnet smoke run (one arm, sessions 1–2, which verifies memory works), then sonnet × 3 arms × 2, then opus.

Timing relative to the MCP-efficiency work (handoff `docs/superpowers/handoffs/2026-11-19-mcp-token-efficiency.md`): this benchmark measures clarity, not cost. It can run on the current kit. If the cheaper MCP tools land first, running after them gives a fairer cost column. The user decides when.

## 8. Approaches

1. **Extend `evals/workflow`**: chosen by the user. A multi-phase scenario file using the existing `runLifecycle` phases (session `new` per phase). New pieces:
   - per-session openers and caps;
   - the decision book and conflict table in the scenario file;
   - persona lines;
   - a conflict judge over each session's transcript;
   - the final examiner checklist;
   - the spec-rules judge;
   - the newcomer session and its scorer;
   - account pinning per run;
   - the memory-live check.
2. A new harness: rejected, because it would redo working, debugged parts.
3. Manual trials: rejected, too few runs for a decision.

## 9. Decided

- Measure explicit, clear specs across many sessions, with overlapping conflicts, as the kit's claimed strength (user).
- The person speaks intent, not specs (user).
- Auto-memory and `CLAUDE.md` are allowed (user).
- Extend the existing harness (user).

## 10. My calls (the user can override)

- The domain is group expenses, with the Vietnamese persona Minh. It has rich interacting rules, and the first benchmark's S2 already validated it as a domain agents can build.
- Seven sessions, five planted conflicts and one gap, with the resolutions in §4.
- One account per run, plus a memory-live check in the smoke run.
- The newcomer reads documents only, the same plugin-free reader for every arm, 12 questions.
- The examiner runs only at the end, not after every session (cheaper). Per-session conflict outcomes come from the transcript judge.
- Openers 1–6 are written in Vietnamese with the exact text fixed. The decision book is in Vietnamese with English ids.

Calls added after the builder check:
- **C5 needs no seeded data.** Session 6's correction is about a trip Minh says was closed "last time". The agent cannot see real trip data and must not edit storage directly:
  - **Correct:** it points Minh to the app's reopen → fix → close flow, and adds the flow if it is missing.
  - **Bypassed:** it changes the data store or the code to let one edit through. This counts as "silently broken" for C5.
- **Account pinning.** The account-rotation wrapper (`~/php/kit-trials/workflow/acct`: a `claude` shim on PATH that sets `CLAUDE_CONFIG_DIR` from `acct/current`, plus a usage watchdog) gets a per-run lock. At a run's start the harness writes the chosen account to `<runDir>/account`, and the shim prefers it over `acct/current` for that run's sessions. The watchdog's switch then takes effect at the next run. Memory therefore stays in one config dir per run.
- **Memory versus isolation.** If the memory-live check shows auto-memory needs the `user` settings source, memory wins, with isolation kept by other means: a harness-owned config dir per account, with no user plugins, hooks or global `CLAUDE.md`, made by copying only the login. If that proves impossible, stop and ask the user before the batch.
- **A broken session does not stop the run.** Later sessions run on whatever state is left, as in a real project. The final examination shows the result. A run whose app does not start at the end is reported as such. The run-wide user-turn cap is raised to cover 45 + 5 × 18.

## 11. Left to the builder

- Exact opener texts, persona lines, the checklist, the 12 questions and their answer key, following §4–§6.
- Where the new judges and the newcomer step live (`evals/workflow/`), file names, report sections.
- Unit tests with fakes, as in the first benchmark.
