# Redefine scope (remove the coding workflow) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove every coding-workflow piece of `canonspec-kit`, keep the 7 spec-work skills as one plugin `canonspec` shipped from this repo (Claude Code and Codex marketplaces, plus `canonspec skills install` for OpenCode and others), and archive the old design history.

**Architecture:** `apps/canonspec-kit/` becomes `apps/skills/` (plugin in `apps/skills/plugin/`, no build step, no dist repo). Root marketplace files point at that folder. The CLI and the `canonspec-sync` package each ship a copy of the skills and gain `skills install|remove`; they lose `agents-md` and `brief --quiet`.

**Tech Stack:** Node ≥ 22.12 ESM (`node:test`), pnpm 11 workspace, Claude Code / Codex plugin manifests, GitHub Actions.

**Spec:** `docs/design/2026-12-14-redefine-scope-design.md`

## Global Constraints

- Nothing is deleted before tag `archive/kit-final` exists at `b57e7cbd` (local tag; pushing it is Task 10).
- No push, publish, release, GitHub setting change or edit outside the repo until Task 10, and Task 10 only with the user's go.
- Every MCP tool, CLI command other than `agents-md` / `brief --quiet`, web feature, `canonspec serve`, the Docker deploy, the Figma plugin and the renderer keep working unchanged.
- Kept skills: `spec`, `change-request`, `client-qa`, `test-cases`, `test-run`, `test-results`, `setup`.
- `cliVersion` lives in `apps/skills/plugin/skills/setup/config.json` as `{ "cliVersion": "0.2.0" }`; skills reference it as `<this skill's directory>/../setup/config.json` (setup itself: `<this skill's directory>/config.json`).
- CLI modules shipped in `canonspec-sync` (`agent.mjs`, `skills-install.mjs`, …) import only `node:` built-ins and the sibling modules `pack-sync.mjs` copies.
- No new npm dependencies.
- Web tests: run `test:unit` and `test:mcp` separately, never together (shared test DB).
- Plugin URLs: `https://github.com/Phucnguyen113/canonspec`. Marketplace name: `canonspec`. Plugin name: `canonspec`.
- Each task ends with a commit on `phucrr/redefine-scope`, message ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. An existing `.canonspec.json` that still has `specUpdateCheck` → the setup script rewrites it without error and drops the key (Task 2, test in `config.test.mjs`).
2. `skills install` where the target already holds a folder named like a skill (e.g. the user's own `spec/`) without the Canonspec marker → that folder is left untouched, reported, exit code 2; the other skills are still installed (Task 6).
3. `skills install` run again after the skills changed (a file removed upstream) → each marked folder is replaced by a clean copy, no stale file left (Task 6).
4. A person or an old hook still running `canonspec agents-md` / `canonspec brief --quiet` → a usage error naming the command or option, exit code 1, no stack trace (Task 5).
5. A skill copied by `skills install` (not the plugin layout) → `setup/config.json` is present beside it, so the `cliVersion` lookup works (Task 6).

---

### Task 0: Safety tag and design docs

**Files:**
- Add: `docs/design/2026-12-14-redefine-scope-design.md`, `docs/design/2026-12-14-redefine-scope-plan.md` (already written)

- [ ] **Step 1:** `git tag archive/kit-final b57e7cbd` and check `git rev-parse archive/kit-final` prints `b57e7cbd…`.
- [ ] **Step 2: Commit** `docs: design and plan for redefining scope (remove coding workflow)`.

### Task 1: Archive `docs/superpowers/`

**Files:**
- Move: `docs/superpowers/` → `docs/archive/superpowers/`
- Modify (path text `docs/superpowers/` → `docs/archive/superpowers/`): `CONTEXT.md`, `apps/figma-plugin/README.md`, `apps/web/prisma/schema.prisma`, `apps/web/src/lib/mcp/write-tools.ts`, `apps/web/tests/unit/export/excel-workbook.test.ts`, `docs/adr/0004…`, `0005…`, `0006…`, `0007…`, `docs/design-system.md`, `docs/review/offshore-pivot-review.md`, `docs/system-architecture.md`, `packages/shared/spec-markdown-doc.ts`, `packages/viewer/src/focus-rect.ts`, `apps/canonspec-kit/plugins/canonspec/skills/spec/references/html-design-rules.md`
- Modify: `apps/cli/tests/repo-product-name.test.mjs:30` regex `^docs\/superpowers\/` → `^docs\/archive\/superpowers\/`

- [ ] **Step 1:** `git mv docs/superpowers docs/archive/superpowers`, then replace the path text in the files above (`docs/agent-first-results.md` is deleted in Task 8; skip it).
- [ ] **Step 2: Verify** `git grep -n "docs/superpowers/" -- ':!docs/archive' ':!apps/canonspec-kit/canonspec' ':!docs/agent-first-results.md'` prints nothing.
- [ ] **Step 3: Verify** `cd apps/cli && node --test tests/repo-product-name.test.mjs` passes; `pnpm --filter @canonspec/shared typecheck` passes (prisma comment only, no regenerate needed).
- [ ] **Step 4: Commit** `docs: archive docs/superpowers under docs/archive/`.

### Task 2: `apps/canonspec-kit` → `apps/skills`, one plugin, coding pieces deleted

**Files:**
- Move: `apps/canonspec-kit/plugins/canonspec/{.claude-plugin,.codex-plugin,skills}` → `apps/skills/plugin/`
- Move: `apps/canonspec-kit/canonspec/tests/` → `apps/skills/tests/`, `apps/canonspec-kit/canonspec/evals/` → `apps/skills/evals/` (trimmed in Task 3), `apps/canonspec-kit/package.json` → `apps/skills/package.json`, `apps/canonspec-kit/LICENSE` → `apps/skills/LICENSE`
- Create: `apps/skills/plugin/skills/setup/config.json` = `{ "cliVersion": "0.2.0" }`; `apps/skills/lib/skills.mjs`; `apps/skills/README.md` (short: what the plugin is, the three install lines from Task 4/6, how to run tests and evals)
- Delete: `plugins/canonspec-dev/`, `plugins/canonspec/addendum/`, `hooks/`, `LICENSE.superpowers`, `canonspec/bin/`, `canonspec/docs/`, `canonspec/lib/`, `canonspec/release/`, `canonspec/README.md`, `canonspec/kit.config.json`, `.claude-plugin/marketplace.json` (replaced in Task 4)
- Delete tests: `addendum`, `attribution`, `benchmark*`, `build-dist`, `check-upstream`, `codex-hook`, `hooks`, `install`, `layout`, `lifecycle*`, `opencode-plugin`, `session-brief`, `spec-update-check`, `workflow-*`, `eval-arms`, `helpers/scenario-rules.mjs`, fixtures `fork-blocks-0914ea7`, `superpowers-v7.0.2`, `workflow-report`
- Modify: `apps/skills/package.json` (name `@canonspec/skills`, description "Canonspec skills for working on screen specs with an agent", keywords without `superpowers`/`workflow`, test script `node --test "tests/**/*.test.mjs"`), `tests/skills.test.mjs`, `tests/config.test.mjs`, `tests/product-name.test.mjs`, `tests/xlsx-to-json.test.mjs`, `tests/install-node.test.mjs`, `tests/qa-checklist.test.mjs`, `tests/fake-mcp.test.mjs`, `tests/eval-checks.test.mjs` (paths only here; logic in Task 3)
- Modify skill texts: `setup/SKILL.md:22`, `setup/team-server.md:90`, `setup/windows.md:47`, `spec/reference.md:9` (config path, see Global Constraints); `spec/reference.md:56` "this kit's session context" → "the session context"; delete `spec/operations.md` after moving any line another kept file references into `spec/reference.md`; `change-request/SKILL.md:10` drop "or canonspec-dev's spec-drift-guard"; `setup/scripts/config.mjs` remove `specUpdateCheck` handling (lines ~132–167)

**Interfaces:**
- Produces: `apps/skills/lib/skills.mjs` exporting `SKILLS: readonly string[]` (the 7 names, alphabetical) and `PLUGIN_ROOT: URL` (`apps/skills/plugin/`). Replaces `lib/layout.mjs` for tests and evals.
- Produces: `@canonspec/skills` package name (Task 7 uses it).

- [ ] **Step 1:** `git mv` the kept files, `git rm -r` the deleted ones, create `config.json` and `lib/skills.mjs`.
- [ ] **Step 2: Write the failing tests** in `tests/skills.test.mjs` (replace the layout/LEGACY/dev parts; keep the per-skill rule checks):
  - `readdirSync(plugin/skills)` equals `SKILLS`.
  - No file under `apps/skills/plugin` contains any of `canonspec-dev`, `spec-grounding`, `spec-drift-guard`, `spec-audit`, `superpowers`, `kit.config.json`, `brief --quiet`, `agents-md`, `session-start`.
  - Every `<this skill's directory>/<rel>` reference resolves to an existing file (no exception for `kit.config.json` anymore).
  - `JSON.parse(setup/config.json)` deep-equals `{ cliVersion: '0.2.0' }`, and `cliVersion` is not newer than `apps/cli/package.json` `version`.
  - Both `plugin.json` files: `name === 'canonspec'`, `homepage`/`repository` (and Codex `interface.websiteURL`) equal `https://github.com/Phucnguyen113/canonspec`, Codex `hooks` is `{}`, no `hooks` key in the Claude manifest.
- [ ] **Step 3: Write the failing test** in `tests/config.test.mjs`: an existing `.canonspec.json` with `"specUpdateCheck": false` → the rewrite succeeds and the written file has no `specUpdateCheck` key (Review Focus 1).
- [ ] **Step 4: Run** `pnpm --filter @canonspec/skills test` → the new assertions FAIL (manifests and texts not edited yet).
- [ ] **Step 5:** Edit the manifests (URLs; description: "Work on screen specs with an agent: write and change specs, HTML designs and anchors, the Q&A with the client, change requests, test cases in the team's own template, test runs and results. Talk naturally in Vietnamese, Japanese or English."; drop `standalone` and `workflow` keyword), the skill texts and `config.mjs` as listed under Files.
- [ ] **Step 6: Run** `pnpm --filter @canonspec/skills test` → PASS except tests that import evals modules removed in Task 3 (mark `eval-checks.test.mjs` `{ skip: 'Task 3' }` only if it cannot load yet; Task 3 removes the skip).
- [ ] **Step 7: Commit** `refactor(skills): one canonspec plugin in apps/skills; remove canonspec-dev, hooks, installer, release build`.

### Task 3: Trim the evals to the kept skills

**Files:**
- Modify: `apps/skills/evals/run.mjs`, `apps/skills/evals/README.md`, `apps/skills/tests/eval-checks.test.mjs`
- Delete: `evals/benchmark/`, `evals/workflow/`, `evals/lifecycle/`, `evals/experiments/`, `evals/lib/judge.mjs` (if only workflow/lifecycle use it), `tests/anchor-review.test.mjs`; `evals/legacy/` and `tests/qa-checklist.test.mjs` unless a kept scenario uses `legacy/qa-checklist`; `evals/repos/adopt` stays (adopt scenarios 23–25)
- Delete scenarios whose subject is a removed skill or hook: `1-grounding-before-questions`, `12-grounding-local-config`, `26-grounding-drafts-from-code`, `3-approved-drift`, `4-draft-drift-option-1`, `30-silent-rule-draft`, `30b-silent-rule-approved`, `30c-implied-contradiction`, `31-stop-check-refactor`, `31b-stop-check-question`, `32-history-question`, `33-brse-approved-screen-core-only`; read each remaining scenario's `expect`/`checks` and delete any other that asserts a removed skill name, the addendum or a hook

**Interfaces:**
- Consumes: `SKILLS`, `PLUGIN_ROOT` from `apps/skills/lib/skills.mjs`.
- Produces: `node apps/skills/evals/run.mjs <scenario|all> [--model <m>]` loads exactly `--plugin-dir <PLUGIN_ROOT>`; `--list` prints the scenario names and exits 0 without a model call.

- [ ] **Step 1: Write the failing tests** in `eval-checks.test.mjs`: (a) every scenario file parses and each skill it expects is in `SKILLS`; (b) `pluginArgs()` (exported from `run.mjs`) returns `['--plugin-dir', fileURLToPath(PLUGIN_ROOT)]`; (c) `run.mjs` source has no `arms`, `superpowers`, `BLOCK_MARKER`, `addendum`; (d) `node run.mjs --list` exits 0 and prints `40-trigger-client-qa-vi`.
- [ ] **Step 2: Run** `node --test apps/skills/tests/eval-checks.test.mjs` → FAIL.
- [ ] **Step 3:** In `run.mjs` remove arms, superpowers pinning/isolation checks, `ADDENDUM_MARKER`/`addendumSeen`, `BLOCK_MARKER` and the Stop-hook count, `--arm`/`--superpowers-tag`/`--keep-dist`; load the plugin with `pluginArgs()`; add `--list`. Keep the fake MCP, fixture, per-scenario checks and the `isolated` check reduced to "no plugin other than `canonspec` loaded".
- [ ] **Step 4:** Delete the folders and scenarios listed above; update `evals/README.md` (how to run, which scenarios exist, cost note: real model calls, ask before running a batch).
- [ ] **Step 5: Run** `pnpm --filter @canonspec/skills test` → PASS, no skips.
- [ ] **Step 6: Commit** `test(skills): evals load the plugin directly; drop benchmark, workflow, lifecycle and coding scenarios`.

### Task 4: Marketplace files at the repo root

**Files:**
- Create: `.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json`
- Test: `apps/skills/tests/marketplace.test.mjs`

**Interfaces:**
- Consumes: `PLUGIN_ROOT` (the marketplaces point at `./apps/skills/plugin`).

- [ ] **Step 1: Write the failing test** `marketplace.test.mjs`:
  - Claude: `name === 'canonspec'`, `owner.name === 'Canonspec'`, exactly one plugin `{ name: 'canonspec', source: './apps/skills/plugin', homepage/repository: 'https://github.com/Phucnguyen113/canonspec', license: 'MIT' }`, description equals the Claude `plugin.json` description.
  - Codex: `name === 'canonspec'`, `interface.displayName === 'Canonspec'`, one plugin `{ name: 'canonspec', source: { source: 'local', path: './apps/skills/plugin' }, policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' }, category: 'Developer Tools' }`.
  - Both `source` paths resolve from the repo root to a folder holding `.claude-plugin/plugin.json` / `.codex-plugin/plugin.json`.
- [ ] **Step 2: Run** it → FAIL (files missing).
- [ ] **Step 3:** Write both files (shapes as asserted; Claude shape from the old `apps/canonspec-kit/.claude-plugin/marketplace.json`, Codex shape from `codexMarketplace()` at tag `archive/kit-final`).
- [ ] **Step 4: Run** `pnpm --filter @canonspec/skills test` → PASS; `claude plugin validate .` (if the installed Claude Code has `validate`) reports no error.
- [ ] **Step 5: Commit** `feat(skills): Claude Code and Codex marketplaces in the canonspec repo`.

### Task 5: CLI loses `agents-md` and `brief --quiet`

**Files:**
- Delete: `apps/cli/lib/agents-md.mjs`, `apps/cli/tests/agents-md.test.mjs`, `apps/cli/tests/agents-md-command.test.mjs`
- Modify: `apps/cli/lib/commands.mjs` (remove the `'agents-md'` command, its import and usage lines; usage line 48–49 becomes `brief [--json]`), `apps/cli/lib/agent.mjs` (remove `quiet`, `QUIET_BRIEF_MS`, `quietMs`, `withDeadline` if unused; `BRIEF_USAGE = 'Usage: canonspec brief [--json]'`; `checkFlags(flags, ['json'], 'brief')`), `apps/cli/sync-package/bin/canonspec-sync.mjs` (remove `agents-md` branch, `AGENTS_USAGE`, from `SYNC_USAGE` and header comment), `apps/cli/scripts/pack-sync.mjs:27` (drop `agents-md.mjs`), `apps/cli/README.md`, `apps/cli/sync-package/README.md`, `apps/cli/tests/sync-package.test.mjs`, the brief tests in `apps/cli/tests/` that cover `--quiet`

- [ ] **Step 1: Write the failing tests** (Review Focus 4): `canonspec agents-md` → exit 1, stderr contains `unknown command agents-md` (use the CLI's existing unknown-command wording); `canonspec brief --quiet` → exit 1, stderr contains `unknown option --quiet for brief`; `canonspec-sync agents-md` → falls to `sync` arg parsing and exits 2 with its usage, no stack trace.
- [ ] **Step 2: Run** those tests → FAIL.
- [ ] **Step 3:** Remove the code and docs listed under Files; delete the `--quiet` brief tests.
- [ ] **Step 4: Run** `pnpm --filter canonspec test` → PASS. `git grep -n "agents-md\|QUIET_BRIEF\|--quiet" apps/cli` prints nothing outside the new negative tests.
- [ ] **Step 5: Commit** `feat(cli)!: remove agents-md and brief --quiet (coding workflow hooks)`.

### Task 6: `canonspec skills install|remove`

**Files:**
- Create: `apps/cli/lib/skills-install.mjs`, `apps/cli/tests/skills-install.test.mjs`
- Modify: `apps/cli/lib/commands.mjs` (command `skills`, usage block), `apps/cli/sync-package/bin/canonspec-sync.mjs` (dispatch `skills`), `apps/cli/scripts/pack-sync.mjs` (copy `skills-install.mjs` and the skills folder to `stage/skills/`), `apps/cli/scripts/build-app.mjs` (copy `apps/skills/plugin/skills/` to `dist/skills/`), `apps/cli/scripts/smoke.mjs` + `smoke-sync.mjs` (assert `skills install --agent agents --dir <tmp>` writes `spec/SKILL.md` and `setup/config.json`), `apps/cli/README.md`, `apps/cli/sync-package/README.md`

**Interfaces:**
- Produces in `skills-install.mjs`:
  - `export const AGENT_DIRS = { opencode: { project: '.opencode/skills', global: '<XDG_CONFIG_HOME or ~/.config>/opencode/skills' }, agents: { project: '.agents/skills', global: '~/.agents/skills' } }` — values confirmed in Step 1.
  - `export const MARKER = '.canonspec-skill'` (file content: `{"version":"<package version>"}`).
  - `export function skillsSource(): string` — first existing of `../dist/skills`, `../skills`, `../../skills/plugin/skills` relative to the module.
  - `export function runSkills({ action, agent, global, dir, cwd, home, env, source, version, print }): number` — `action: 'install'|'remove'`; returns the exit code; throws `SkillsError` (`exitCode` 1 usage, 2 refusal) for usage errors.
  - `export const SKILLS_USAGE = 'Usage: canonspec skills install|remove --agent <opencode|agents> [--global] [--dir <path>]'`.

- [ ] **Step 1: Confirm the target folders** on the real agents: read OpenCode's skills docs (opencode.ai/docs/skills) and Codex's skills docs; record the project and global folders each one reads. If they differ from `AGENT_DIRS` above, use the documented ones and note it in the design doc §4.4. Never `.claude/skills`.
- [ ] **Step 2: Write the failing tests** in `skills-install.test.mjs` (temp dirs; `source` = a fixture copy of `apps/skills/plugin/skills`):
  - `install --agent agents --dir T` → `T/.agents/skills/<each of 7>/SKILL.md` exists, each folder has `MARKER`, `T/.agents/skills/setup/config.json` exists (Review Focus 5); exit 0; prints one `written:` line per skill and the commit-or-ignore line.
  - `--global --agent opencode` with `env.XDG_CONFIG_HOME = X` → writes under `X/opencode/skills/`.
  - Re-install after a file was removed from `source` → that file is gone from the target (Review Focus 3).
  - Target already has `spec/` without `MARKER` → `spec/` untouched, a `skipped: spec (not written by Canonspec)` line, the other 6 written, exit 2 (Review Focus 2).
  - `remove` deletes only marked folders, leaves an unmarked `spec/`; `remove` with nothing installed → exit 0, prints `nothing to remove`.
  - Missing or unknown `--agent` → `SkillsError` exit 1 with `SKILLS_USAGE`.
  - `--dir` default: the git root found from `cwd` (no git root → `cwd`).
- [ ] **Step 3: Run** `cd apps/cli && node --test tests/skills-install.test.mjs` → FAIL.
- [ ] **Step 4:** Implement `skills-install.mjs` (copy with `cpSync` into a temp sibling, then rename over the old folder so a failed copy never leaves half a skill); wire `commands.mjs` and the sync bin.
- [ ] **Step 5: Run** the test file → PASS; `pnpm --filter canonspec test` → PASS.
- [ ] **Step 6:** Update `build-app.mjs`, `pack-sync.mjs`, the two smoke scripts and both READMEs; run `node apps/cli/scripts/pack-sync.mjs <tmp>` then `node apps/cli/scripts/smoke-sync.mjs <tmp>/canonspec-sync-*.tgz` → PASS.
- [ ] **Step 7: Commit** `feat(cli): canonspec skills install|remove for OpenCode and other agents (also in canonspec-sync)`.

### Task 7: Workspace, CI and leftovers

**Files:**
- Modify: `package.json` (test script `@canonspec/canonspec-kit` → `@canonspec/skills`), `pnpm-lock.yaml` (via `pnpm install`), `.gitignore` (`!apps/canonspec-kit/…/test-results/` → `!apps/skills/plugin/skills/test-results/`; drop `.superpowers/` only if nothing writes there anymore; drop the kit dist lines), `.github/workflows/ci.yml`, `.github/workflows/cli-release.yml` (if it builds before `apps/skills` exists in the package, make sure `build-app.mjs`'s copy runs)
- Delete: `.github/workflows/canonspec-kit-release.yml`, `.github/workflows/canonspec-kit-upstream.yml`, untracked `apps/agent-kit/`

- [ ] **Step 1:** `ci.yml`: job `packages` name `typecheck + test (shared, viewer, skills)`, run `pnpm --filter @canonspec/skills test`, delete the zsh install step and the kit comments; `paths` exception `apps/canonspec-kit/**` → `apps/skills/**`; Windows job renamed `test (setup Node bootstrap, Windows)`, delete the "Hooks under Git Bash" step, script path `apps/skills/plugin/skills/setup/scripts/install-node.ps1`.
- [ ] **Step 2:** Delete the two workflows and `apps/agent-kit/`; edit `package.json`, `.gitignore`; run `pnpm install` and check `pnpm install --frozen-lockfile` succeeds afterwards.
- [ ] **Step 3: Verify** `pnpm test` → PASS (typecheck, shared, figma-plugin, viewer, web, skills, cli). If web needs its DB, run `pnpm test:unit` and `pnpm test:mcp` one after the other per the worktree setup memory.
- [ ] **Step 4: Commit** `ci: test apps/skills; drop the kit release, upstream check and hook jobs`.

### Task 8: Docs, README and web comments

**Files:**
- Delete: `docs/agent-first/`, `docs/agent-first-results.md`
- Modify: `README.md`, `README.vi.md`, `CONTEXT.md` (if it mentions the kit), `docs/agent-access.md`, `docs/getting-started.md`, `docs/huong-dan-cai-dat.md`, `docs/project-roadmap.md`, `docs/codebase-summary.md`, `docs/system-architecture.md` (only kit/superpowers/agents-md mentions), `apps/web/src/lib/mcp/server-instructions.ts:3`, `apps/web/src/app/api/mcp/route.ts:109`, `apps/web/src/lib/project-brief.ts:1`, `apps/web/src/lib/usage/registry.ts:94`, `apps/web/src/lib/mcp/project-tools.ts:2` ("the kit's skills / session start" → "the Canonspec skills"), `apps/cli/tests/repo-product-name.test.mjs` (remove the `apps/canonspec-kit/…` exceptions)

- [ ] **Step 1: README rewrite** (design §4.6): intro = one home for screen specs (items pinned to the design, rules, AC, history, approval) and an agent works on the spec through MCP/CLI and the skills; local or shared server. Remove "superpowers gives the agent a process", "For your coding agent" kit/superpowers parts, "Skills in the kit", "Benchmark", the kit release row and the superpowers credit. New "Skills for your agent" section: the 7 skills in one line each and the three install routes (Claude Code, Codex, `canonspec skills install --agent opencode|agents`). Repository layout row `apps/skills`. Same changes in `README.vi.md`.
- [ ] **Step 2:** Docs and web comments as listed.
- [ ] **Step 3: Verify** `git grep -n -i -E "canonspec-dev|spec-grounding|spec-drift-guard|spec-audit|brief --quiet|agents-md|canonspec-kit|superpowers" -- ':!docs/archive' ':!docs/design/2026-12-14-*'` prints nothing except intentional lines (the new negative CLI tests, the "remove the old kit" note if any). Review each remaining hit.
- [ ] **Step 4: Verify** `pnpm --filter web lint` and `pnpm typecheck` pass; `cd apps/cli && node --test tests/repo-product-name.test.mjs` passes.
- [ ] **Step 5: Commit** `docs: Canonspec as a spec management tool; skills install routes; drop kit and benchmark docs`.

### Task 9: Real install check and trigger evals (ask the user first)

- [ ] **Step 1:** Claude Code, temp `CLAUDE_CONFIG_DIR`: `claude plugin marketplace add <repo path>` → `claude plugin install canonspec@canonspec` → `claude plugin list` shows `canonspec@canonspec`, its 7 skills, no hooks.
- [ ] **Step 2:** Codex (`npx -y @openai/codex@<current>` if not installed; ask before downloading), temp `CODEX_HOME`: `codex plugin marketplace add <repo path>` → `codex plugin add canonspec@canonspec` → listed.
- [ ] **Step 3:** OpenCode (`npx -y opencode-ai@<current>`, ask first), temp project: `node apps/cli/bin/canonspec.mjs skills install --agent opencode` → OpenCode lists the 7 skills (no model call: its skills/debug listing command).
- [ ] **Step 4:** With the user's OK: run trigger evals `40`–`53` on sonnet and haiku via `node apps/skills/evals/run.mjs`; all pass. Report cost.
- [ ] **Step 5:** Record results in the design doc §6 and commit `docs: install and trigger-eval results for the redefined skills`. Then clean temp homes and downloads (cleanup-after-benchmark rule).

### Task 10: Outward-facing steps (only after the user pushes master and makes `canonspec` public)

Each step needs the user's explicit go at the time.

- [ ] **Step 1:** Check the marketplace install works from GitHub: `claude plugin marketplace add Phucnguyen113/canonspec` in a temp config dir.
- [ ] **Step 2:** `canonspec-kit` repo: commit a README notice (moved to `Phucnguyen113/canonspec`, the new install lines, the "remove the old kit" section from design §4.4b), push, then `gh repo archive Phucnguyen113/canonspec-kit` (with the owner's GitHub account).
- [ ] **Step 3:** `git push origin archive/kit-final`; `git push origin --delete phucrr/feat.canonspec-kit`; remove secret `CANONSPEC_KIT_DIST_DEPLOY_KEY` and variable `CANONSPEC_KIT_DIST_REPO`.
- [ ] **Step 4:** On the author's machine: uninstall old kit plugins, remove `canonspec` entries from `~/.codex/hooks.json` and `~/.canonspec/kit/`, remove the `canonspec:start/end` blocks from their repos' `CLAUDE.md`/`AGENTS.md` (list each file first, ask before editing).
