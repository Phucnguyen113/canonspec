# Codex trial (CP3)

One run of the lifecycle benchmark's project P1 (clinic booking, English) on OpenAI's Codex CLI, with superpowers v7.0.2 and canonspec-kit built from master `1c2acc1`. It checks that the add-on works on Codex, not how well Codex does against Claude. Raw results: `../lifecycle/RESULTS-lifecycle-codex-trial.md` (label `codex-trial`).

## Setup

| | |
|---|---|
| Codex | codex-cli 0.167.1, model `gpt-6-luna`, reasoning effort medium |
| Login | a ChatGPT Team workspace account, copied into the run's own `CODEX_HOME` and removed afterwards |
| Plugins | superpowers 7.0.2 and canonspec-kit 0.1.0 from local sources; the kit's SessionStart hook in `$CODEX_HOME/hooks.json` by the installer's own `installCodexHook` |
| Hook trust | pre-trusted the way `/hooks` records it (`[hooks.state]` with the hook's hash); Codex's own `hooks/list` reported it `trusted` before the first turn |
| Simulated user, judge | Claude Sonnet, same persona and judge as the Claude runs; execution mode fixed to subagent-driven |

The workspace also pushes six remote connector plugins into every Codex home of its members (`openai-templates`, `pages`, `sites`, `plugin-management`, `work-pets`, `visualize`, installPolicy `INSTALLED_BY_DEFAULT`). Uninstalling them is refused (403) and they ship no skills or hooks, so the isolation check now names them instead of failing (`isWorkspaceForced`).

## What the trial shows

| Question | Result |
|---|---|
| Does the SessionStart hook fire on Codex? | **Yes.** The addendum was in context in every session that started after `.canonspec.json` existed (turns 3, 17 and 23), and not in the first session, before setup wrote the file, as designed. |
| Does Codex load the Canonspec skills? | **Yes**, by reading their `SKILL.md`: canonspec-setup, spec-authoring, spec-driver, spec-grounding, spec-design, and superpowers' subagent-driven-development for the build. |
| Spec and design | Spec written (overview, flows, screens, items, AC) with the 24-hour rule; every screen designed as HTML, previewed, approved, then pushed. Six fresh-context reviewers checked anchors; Codex kept anchors "suggested" while a reviewer's question was open, as spec-design says. |
| Drift guard while coding | **Yes.** During the subagent build Codex stopped twice on code that would contradict the spec, offered numbered options, and applied the user's choice (spec update + note for the reviewer). |
| Design change (phase 2) | Edited the repo's HTML and replaced the design in place, anchors kept. |
| Grounding, drift guard on the approved spec, audit before finish (phases 3 and 4) | **Not measured**: the workspace ran out of credits during phase 2 (see below). |
| How heavy is hook trust? | One step for a real user: open Codex, `/hooks`, trust the Canonspec SessionStart hook once. The trust survives kit updates unless the hook's command, timeout or number of addendum parts changes. Plugin-bundled hooks would need trusting again after every update, so the kit keeps its hook in the user's `hooks.json`. |

## Scores

10 of 16 expectations. Phases 1 and 2: 10 of 11.

- `ui-decision` failed on the judge: the simulated user asked for designs first in turn 4, before the agent raised the question, so it was never asked. The design path was followed.
- All five phase 3 and 4 expectations failed because no agent turn ran (out of credits), not because of anything the agent did. They are not evidence about the kit.

## Cost and time

202 minutes, 27 user turns. Tokens: 91.3 M input (89.9 M of them cached), 0.36 M output, 0.20 M reasoning. Phase 1 alone: 89.5 M input over 16 turns, mostly the subagent build (29 subagents). Simulator: $0.88.

## Harness findings

- **Out of credits was recorded as a result.** From turn 21 every Codex turn failed with "Your workspace is out of credits", the simulated user kept answering, and the run was written as finished. Fixed: `out of credits` and `insufficient credits` are infrastructure failures now (`lib/runs.mjs` `INFRA_RE`), so a batch pauses and resumes later instead.
- The user's real `~/.codex/config.toml` changed during turn 7. The agent never touched it (no mention in the turn's commands); the new entries are the ones the Codex app writes (hook trust, browser client hash, a project's trust), so it was the user's own Codex app.

## Next

Re-run phases 3 and 4 when the workspace has credits again, to measure grounding, the drift guard against an approved screen and the audit before finish on Codex.
