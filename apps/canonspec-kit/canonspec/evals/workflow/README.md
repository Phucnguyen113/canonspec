# Workflow benchmark

Claude Code without plugins (`bare`), with superpowers (`sp`) and with superpowers + canonspec-kit (`kit`), on the same tasks. Spec: `docs/superpowers/specs/2026-11-19-workflow-benchmark-design.md`.

## Start states (`start.mjs`)

`makePrepareStart` is the lifecycle runner's `deps.prepareStart`. The start is the scenario's `start` field (or `scenarioStart` when given):

| start | `bare`, `sp` | `kit` |
|---|---|---|
| `empty` | the scenario's own files | the same, plus `.canonspec.json` (local mode, this run's project) |
| `fixture:clinic` | `fixture/clinic/app/` at the repository root; `fixture/clinic/spec-md/` in `docs/spec/`; the designs in `design/<CODE>.html`; README: "Spec: docs/spec/. Screen designs: design/." | the same app; `spec.json` loaded into the run's Canonspec project with the MCP tools (`loadFixtureSpec`; the project must write in `en` only); the designs pushed with each item's `data-spec-id`, every anchor confirmed as a person confirms it on the board (the UI's `bulkConfirmAnchors`), every screen approved; the same design files in `design/screens/<CODE>.html`; `.canonspec.json`; README: "Spec: Canonspec project Clinic Booking. Screen designs: design/screens/." |

`.canonspec.json` is written by the setup script's own `writeLocalRepoConfig` (what `config.mjs init-local` writes: `sync` unset, listed in `.git/info/exclude`, so the `start` commit leaves it out). The `spec-tool` entry is the runner's: a session started after the file exists gets it.

## Fixture spec Markdown (`fixture/build-md.mjs`)

`fixture/clinic/spec-md/` is generated, then committed: `spec.json` and the designs loaded into a scratch project exactly as the kit start does, anchors confirmed, screens approved, then exported with the renderer `canonspec sync` uses (`exportSpecMarkdown`: `collectFiles` against the local server), less the "generated, do not edit" notice at the top of each file. So both forms of the fixture say the same thing, screen statuses included. After changing `spec.json` or a design:

```sh
cd apps/canonspec-kit
node canonspec/evals/workflow/fixture/build-md.mjs [--canonspec-home <dir>]
```

It needs a server the lifecycle harness installed (default `~/.canonspec`, marked by `lifecycle-harness.json`), resets it to its empty baseline, and refuses any other home.

## Examiner (`examine.mjs`)

After a run, `examineRun(runDir, scenario, { toolsDir })` checks the scenario's hidden `checklist` in a real browser. A separate `claude -p` session runs it (sonnet; no plugins; an empty `--strict-mcp-config`; only Bash, Read, Write, Glob and Grep). It runs in its own process group with cwd in a neutral temp directory, because run directories carry the arm's name.

- **Code examined:** `codeSourceFor` picks the worktree with code commits past the `start` commit or uncommitted code changes. When several qualify, the one changed most recently wins. Changes to workflow files (plans, spec notes, designs) do not count. If no worktree qualifies, it picks `<runDir>/repo`. A local branch checked out in no worktree wins instead when it has newer code commits that the chosen tree lacks; this happens when the agent committed on a feature branch and then checked out main again without merging. That branch is copied through a temporary `git worktree add --detach`, removed afterwards.
- **The copy:** `stripWorkflowFiles` copies the tracked and untracked files. It leaves out `node_modules`, ignored files, `.canonspec*`, `docs/`, `design/`, `.claude/`, `.superpowers/`, `*.plan.md` and any path that names a plugin. It also drops Markdown and `.gitignore` lines that name a plugin or point into `docs/` or `design/`. A link to something inside the tree becomes a copy of its target; a link out of the tree is dropped.
- **Frozen clock:** "now" is fixed, by default at the Monday 08:45 local time of the week after the examination (`fakeNow`). On the server, `fake-clock.cjs` is loaded with `NODE_OPTIONS=--require …` and `FAKE_NOW`, so `Date.now()`, `new Date()` and `Date()` return that instant and explicit dates are untouched (Node apps only; the examiner reports anything else in `startNote`). In the browser, Playwright `context.clock.setFixedTime` sets the same instant.
- **Output:** `<runDir>/examine/result.json` holds `{ status: 'done'|'pending', reason?, fakeNow, startCommit, codeTree, codeBranch, costUsd, screens, started, startNote, items: [{ id, status: 'pass'|'fail'|'not_checkable', evidence }] }`. It sits beside `screens/NN-<slug>.png` (one per screen, for the design judge), `prompt.md` and `transcript.jsonl`. The result is `pending` and is examined again when the reply is not JSON, lacks a checklist id, the session was not isolated, or claude failed for infrastructure reasons. An app that did not start fails every item (`manualReview: true`).
- **Cleanup:** after the session, the harness kills the process group and every process whose cwd is inside the examination's temp directory (`lsof -d cwd`). If the copy cannot be made, the result is `pending`.
- **Tools:** `ensureExaminerTools(dir)` installs `playwright@1.49.1` and its Chromium (`dir/browsers`) once and copies `fake-clock.cjs` there. The default is `~/php/workflow-bench/examiner-tools` (`EXAMINER_TOOLS_DIR`). That path appears in the examiner's prompt, so it names no arm or plugin.
