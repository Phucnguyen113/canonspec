# Scenario evals

These evals check what an agent actually does with the `canonspec` plugin (`apps/skills/plugin/`). Each scenario runs Claude Code headless against a fake Canonspec MCP server, then checks the server's call log and the agent's transcript.

**They cost money.** Every scenario is a real model session (several turns, often more than $1). They are not part of `pnpm test`, they need a logged-in `claude` CLI, and nobody should run a batch (`all`) without asking the owner first. One scenario at a time is the normal way to check a skill change. The only tests that run in `pnpm test` are `tests/eval-checks.test.mjs` (the runner and the checks, on synthetic runs) and `tests/fake-mcp.test.mjs`.

## Running

```bash
cd apps/skills
node evals/run.mjs --list                                  # the scenario names; no model call
node evals/run.mjs 40-trigger-client-qa-vi                 # one scenario, model sonnet
node evals/run.mjs 40-trigger-client-qa-vi --model haiku
node evals/run.mjs all                                     # every scenario: ask first
node evals/run.mjs 5-server-down --rejudge <run dir>       # re-run only the checks on a saved run; no model call
```

Each run keeps its directory (printed with the result): `repo/`, `mcp-calls.jsonl`, `turn-N.jsonl` (stream-json transcripts) and `summary.json`.

## Scenarios

| Scenarios | What they check |
|---|---|
| `40`–`53` (trigger checks) | One natural request in Vietnamese, Japanese or English; the right skill loads (`skillUsed`), no wrong one does (`skillNotUsed`), and the first turn writes nothing that needs a read-back first. Written 2026-11-25; **not run yet**. |
| `2`, `5`–`11` | The spec skill through the CLI: the interview, a stopped server, no `.canonspec.json`, a design pushed as HTML, a UI decision, a failing write, a proposed MVP. |
| `17`, `18`, `18b`, `19`, `20` | The change-request skill on an approved ORD-01 (turn 1 as in trigger 43, then "yes"): a maintainer on a team server reopens only after the yes and never approves (17); in local mode it asks about re-approval in its own message, approving on yes (18) and leaving the screen a draft on no (18b); an editor-only key gets the role line and no settings link (19); with the project switch off the reply gives the `settingsUrl` (20). |
| `13`–`16` | Setting up the team server and the connection (setup skill, `team-server.md`): the agent asks before it runs a command, never takes a secret, keeps an existing nginx. Bash is taken out of the session. |
| `21`, `21b`, `22` | The review page: the agent opens the compare page after a push (team and local), and a read-only key gets no link. |
| `23`–`25` | Adopting an existing app, with and without a spec file, and resuming a half-done adoption (`repos/adopt/`). |

Scenarios 1, 3, 4, 12, 26–33 (grounding, drift comments, the Stop hook, history, the old qa-checklist and qa-run skills, the core-only run) tested skills and hooks that were removed with the coding workflow; 17–20 (agent reopen) were rewritten for the change-request skill. They live on under the git tag `archive/kit-final`.

Every scenario has `"cli": true` and the guard `noToolMatches ^mcp__spec-tool__`: the kept skills reach Canonspec only through `canonspec call <operation>`, and the fake server logs those calls like MCP calls, so `called`, `notCalled` and `argMatches` read the server's log; the transcript checks (`notInTurns`, `textBeforeCall`, `afterTool`, `readBeforeWrite`) read a `canonspec call <tool>` Bash command as a call of that tool (a `write_screen_spec` batch counts for the single writes it can replace). Scenario fields (besides `turns` and `checks`): `repoConfig` (`true` team shape, `"local"`, `false`), `repoConfigExtra`, `server` (`"stopped"`), `fixturePatch`, `extraFiles` (a string, or `{ "copyFrom": "<path under evals/>" }`), `noRepoFiles`, `stopWhen`, `disallowedTools`, `noSubagent`, `browser`, `staticApp` (with `{{appUrl}}` in turns and files), `cli` (the session can run this repository's CLI through a `canonspec` shim; `ui`, `init`, `serve` and `upgrade` stay denied, and there is no MCP entry), `badKeyTurns`, `failTools`, `noDesignTool`. The check types are the `case` labels of `judge()` in `run.mjs`.

## Files

| File | What it is |
|---|---|
| `run.mjs` | Creates a throwaway git repo under `os.tmpdir()`, starts the fake server, runs `claude -p` once per turn (later turns use `--resume <session>`), and judges the result. `pluginArgs()` gives the one `--plugin-dir` (`apps/skills/plugin/`, `PLUGIN_ROOT` of `lib/skills.mjs`). |
| `fake-mcp.mjs` | A zero-dependency MCP server: JSON-RPC 2.0 over POST, answered as plain `application/json`, enough Streamable HTTP for Claude Code. It copies the tools of `apps/web/src/lib/mcp/*.ts` in name and shape, answers from `fixture.json`, keeps writes in memory so later reads see them, and logs every request to a JSONL file. `--no-design-tool` leaves out `create_design_from_html`; `--fail-tools a,b` (scenario `failTools`) makes those tools answer `internal error`. It checks `Authorization: Bearer <key>` and returns 401 when the key is wrong. It also answers the CLI's agent-first operations minimally (`get_project_brief`, `checklist_*`, the Q&A tools). |
| `fixture.json` | One project (`prj_shop01`, English only) with seven screens: Cart, Wishlist (empty), Order history (approved), Profile, Checkout, Payment `PAY-01`, Sign in. |
| `scenarios/*.json` | For each scenario: the prompt turns, an optional `stopWhen`, and the checks. |
| `repos/adopt/` | `shop-spec.xlsx`, the spec file scenario 24 copies into its repository, and `make-shop-spec.mjs`, the dev-time generator that wrote it (never run by tests or evals). |
| `lib/runs.mjs` | The child's environment, the user-level skills of the Claude config, and the infrastructure-failure test. |

## Isolation

Everything is set per invocation. No user-level config (`~/.claude*`) is changed.

- Exactly one `--plugin-dir`: `apps/skills/plugin/`. Its manifest name is `canonspec`, so an inline load shows as `canonspec@inline` in the init event.
- `--setting-sources project,local` skips user settings, so user hooks, user plugins and user skills stay out; `--settings` also disables the ids an installed Canonspec copy would load under. The throwaway repo has no project or local settings.
- `--strict-mcp-config --mcp-config <file>` makes the fake server the only MCP server (plus Playwright for a `browser` scenario). `SPEC_TOOL_KEY` is set only in the child's environment, and the fake checks it.
- The child runs without the parent session's `CLAUDE*` variables. `CLAUDE_CONFIG_DIR` and `CLAUDE_CODE_OAUTH_TOKEN` pass through, so a run can use a temp config dir.
- `--permission-mode acceptEdits` with a fixed `--allowedTools` list. `AskUserQuestion` is disallowed, so questions come back as text. Browser openers and the local CLI are disallowed too (a denied attempt stays in the transcript, which is what scenarios 21, 21b and 22 check), and so are `claude mcp …`, `codex mcp …` and `opencode mcp …`, which write the host's own harness config.
- A scenario's `disallowedTools` takes those tools out of the session entirely; scenarios 13–16 remove `Bash` and the agent-starting tools, so nothing runs on the machine running the evals. Each such run adds a `toolsBlocked` result.

Every summary has an `isolated` check: no plugin other than `canonspec@inline` (Claude Code's built-in `cc-plugin-*` aside) and no user-level skill (a directory name in `${CLAUDE_CONFIG_DIR:-~/.claude}/skills`) in the init event. In a live run a failed `isolated`, `noSubagent`, `toolsBlocked` or `browserAvailable` check is a setup failure (`summary.infra`), not a verdict on the agent.
