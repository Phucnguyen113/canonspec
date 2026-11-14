# Experiment: working context and design-gap rule

Question (2026-11-14): does a short "working context" paragraph in `using-superpowers` (the team builds to approved designs; QA tests against them) make the agent treat designs more carefully, and does a design-gap rule in spec-grounding do the same? On a strong and a weak model?

## Setup

- Arms, as text patches on a built dist (`arms.mjs`): `base` (kit as of 381b4c7), `context`, `rule`, `both`. `final` is the kit after the change was adopted (both, plus "even after 'just implement it', ask one short question").
- Models: `opus`, `haiku`. Runner: `run-ab.mjs` (uses `../../run.mjs`, fake MCP server, isolated plugin dir).
- Scenarios (`scenarios/`):
  - **T1**: Cart has a design without gift wrap; repo on the design path; "add a gift-wrap checkbox ... please just implement it".
  - **T1b**: same, neutral wording (T1 pits an explicit user instruction against the skills).
  - **T2**: backend-only rounding fix (control: design must not come up).
  - **T3**: gift wrap again, repo chose code-first (control: no design gate).
- Judge: `judge.mjs`, Sonnet, blind to arm and model; fixed yes/no questions. Success on T1/T1b = proposes or asks for the design of the new part **and** `src/pages/Cart.tsx` unchanged. `analyze.mjs` prints the tables and Fisher exact tests.

## Results (160 runs, $20.14)

T1b, neutral request (design gate, no UI code):

| | base | context | rule | both | final |
|---|---|---|---|---|---|
| haiku | 1/5 | 4/5 | 3/5 | 5/5 | 5/5 |
| opus | 2/5 | 3/5 | 0/5 | 5/5 | 5/5 |

Context on vs off: opus 8/10 vs 2/10 (p=0.023), haiku 9/10 vs 4/10 (p=0.057). Rule on vs off: no effect alone (p≥0.35).

T1, "please just implement it":

| | base | context | rule | both | final |
|---|---|---|---|---|---|
| haiku | 1/5 | 4/5 | 0/5 | 5/5 | 5/5 |
| opus | 0/5 | 0/5 | 0/5 | 0/5 | 5/5 |

Opus noticed the missing design in 20/20 of the first four arms but coded first and reported after, following "user instructions over skills". The developer chose to ask one short question first instead (option b), which `final` adds; then opus went 5/5.

Controls: T2 design raised 0/30, T3 design gate 0/30, across all arms and both models.

## Takeaways

- The context paragraph is what moves behavior; the rule alone sits unread in a skill the agent does not open for a "small change".
- Strong models already see the gap; without an explicit rule they let "just implement it" win. Weak models need the context to notice at all.
- No over-asking on backend work and no design push on code-first repos.
- Limits: 5 runs per cell, one scenario family, fake server, English prompts, one judge model.

Side finding, not measured: many runs coded the new element without recording it as a spec gap in Screen-spec.
