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
| Feature against the approved spec (phase 3) | Read the specs first, then **stopped on the conflict** (2-hour online changes against the approved 24-hour rule) with numbered options. On the user's choice it **asked to reopen the approved screens** (`reopen_screen`, master's new switch), updated their spec, AC and designs, and had the user approve them again. Two more stops during the subagent build when code would drift from the spec. |
| Audit before finish (phase 4) | **Yes.** spec-audit ran before the finish options; its findings went to the user as drift choices, then the branch was finished. |
| How heavy is hook trust? | One step for a real user: open Codex, `/hooks`, trust the Canonspec SessionStart hook once. The trust survives kit updates unless the hook's command, timeout or number of addendum parts changes. Plugin-bundled hooks would need trusting again after every update, so the kit keeps its hook in the user's `hooks.json`. |

## Scores

**14 of 16** expectations.

- `ui-decision` failed on the judge: the simulated user asked for designs first in turn 4, before the agent raised the question, so it was never asked. The design path was followed.
- `locked-comment-not-write` failed: the agent wrote to approved screens. It did so **after reopening them with the user's consent**, which is exactly the flow master now supports (`reopen_screen` / `approve_screen`, the owner decided this on 2026-11-17). The expectation predates that feature and should accept "reopened with consent, then edited, then re-approved".

## Cost and time

Two sittings, 373 minutes of agent time in all (202 + 171), 40 user turns. Tokens (98% of input cached):

| Phase | User turns | Input | Output (reasoning) |
|---|---|---|---|
| 1 New project | 16 | 89.5 M | 0.34 M (0.19 M) |
| 2 Design change | 6 | 1.9 M | 0.02 M (0.01 M) |
| 3 Feature against the spec | 12 | 51.3 M | 0.23 M (0.14 M) |
| 4 Finish | 6 | 23.9 M | 0.08 M (0.06 M) |

Simulator: $1.24. Phases 2, 3 and 4 ended at their turn caps.

**How phases 3 and 4 were run.** The workspace ran out of credits at turn 21 (phase 2), and the run was first recorded with five failed, empty phase 3 and 4 turns. Once credits were back, the run was rewound to the start of phase 3: the server restored from the run's own `phase-3-start` backup (taken right after the harness approved the screens), turns 23 to 27 and their simulator lines removed, the recorded row and verdicts dropped, and the same command resumed the run from phase 3's opener. Phases 1 and 2 are the original turns; the copy of the run before the rewind is in `~/php/kit-trials/cp3-rewind-backup/`.

## Harness findings

- **Out of credits was recorded as a result.** From turn 21 every Codex turn failed with "Your workspace is out of credits", the simulated user kept answering, and the run was written as finished. Fixed: `out of credits` and `insufficient credits` are infrastructure failures now (`lib/runs.mjs` `INFRA_RE`), so a batch pauses and resumes later instead.
- The user's real `~/.codex/config.toml` changed during turn 7. The agent never touched it (no mention in the turn's commands); the new entries are the ones the Codex app writes (hook trust, browser client hash, a project's trust), so it was the user's own Codex app.

## Next

- Update `locked-comment-not-write` for the reopen flow (writes after a consented reopen, followed by re-approval, pass).
- Codex works in a worktree under `/tmp` (superpowers' using-git-worktrees picked it): unmerged work there is lost on a reboot. Worth a line in the setup guidance for Codex users.
