# canonspec-kit Add-on Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the kit as one plugin, `canonspec-kit`, that installs beside the user's own superpowers and adds the nine Canonspec patches at runtime. Then benchmark it against the current fork before anything replaces the fork.

**Architecture:** The fork's 9 `canonspec:` blocks move into `addendum/`. Two hooks deliver them:
- A SessionStart hook (A) injects the addendum, only in repos with `.canonspec.json`. Bash, like upstream.
- An optional PostToolUse `Skill` hook (B) adds a one-line reminder when one of the patched skills loads.

The upstream copy of superpowers is deleted. Codex receives the same addendum through a `hooks.json` entry that the installer writes. OpenCode receives it from the plugin's JS. The benchmark runs the fork (built from commit `0914ea7`), A and A+B through the existing eval harnesses, using a new "plugin arm" option.

**Tech Stack:** Node ≥ 22 ESM with zero dependencies, `node:test`, bash hooks with the upstream polyglot `run-hook.cmd` for Windows, Claude Code CLI 2.1.x, Codex CLI 0.167.1, OpenCode 1.18.x.

**Spec:** `docs/superpowers/specs/2026-11-16-canonspec-kit-addon-design.md` (approved).

## Global Constraints

- **Ask before any model call.** Never run `claude -p`, `codex exec`, `opencode run`, or any script that wraps them, outside a checkpoint task (CP1 to CP4) the user has approved in chat, and that includes harness smoke tests. The `claude plugin …` and `codex plugin …` management commands make no model call and are allowed.
- **Never touch the user's real agent config.** In tests and experiments, set `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `XDG_CONFIG_HOME` to directories under `os.tmpdir()`. Unit tests inject paths and runners and never spawn real harness CLIs.
- **Names:** plugin `canonspec-kit`, displayName `Canonspec Kit`, directory `apps/canonspec-kit`, package `@canonspec/canonspec-kit`, dist repo `https://github.com/Phucnguyen113/canonspec-kit`, tag `canonspec-kit-v<version>`, workflow `canonspec-kit-release.yml`, variable `CANONSPEC_KIT_DIST_REPO`, secret `CANONSPEC_KIT_DIST_DEPLOY_KEY`.
- **Unchanged:** MCP name `spec-tool`, `.canonspec.json`, `canonspec`/`cspec`, the `xfs_` key prefix, and the historical files in `docs/superpowers/{specs,plans,verification}`.
- **Pinned versions:** the fork baseline is commit `0914ea7`; the tested superpowers is tag `v7.0.2` from `https://github.com/obra/superpowers`.
- **Addendum text = the fork's 9 blocks.** The only allowed edits are those in Task 3. A test enforces it.
- **Size limit:** each `additionalContext` string must be at most 10,000 characters. The renderer budgets 9,500 per part.
- **Hooks:** bash with no command substitution, pipes or external commands, so they work with a broken startup PATH, as upstream's `hooks/session-start` explains. They must also run under Windows Git Bash through `run-hook.cmd`.
- **License:** the hook code and `run-hook.cmd` are adapted from superpowers (MIT), so `LICENSE.superpowers` (upstream LICENSE, byte-identical) ships with the kit.
- **Layout decision (planning):** tooling stays under `apps/canonspec-kit/canonspec/` (bin, evals, tests, release, docs, `kit.config.json`) to avoid path churn in the eval harnesses. The plugin parts (skills, addendum, hooks, manifests) sit at the kit root, as spec §5.1 shows. The dist the user installs has spec §5.1's shape.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **The repo root is above the agent's start directory, or a nested `.git` sits in between** (monorepo, submodule). The walk stops at the first directory that contains `.git`, and the addendum appears only when `.canonspec.json` is in a directory at or below that one. Tests: Task 4, `session-start: finds .canonspec.json two levels up` and `session-start: stops at nearest .git`.
2. **Windows paths with spaces or non-ASCII characters** (`C:\Users\Nguyễn Văn A`), passed in `CLAUDE_PROJECT_DIR` or in stdin `cwd`. Tests: Task 4, `session-start: project dir with spaces and non-ASCII`. Task 6, `codex hook command quotes the script path`.
3. **The user's config files already have other entries**, such as an existing `~/.codex/hooks.json` with other hooks or an OpenCode `plugin` array. Installing twice must change nothing the second time. Uninstalling removes only Canonspec's entries. Tests: Task 6, `mergeCodexHook is idempotent and keeps foreign hooks` and `removeCodexHook removes only ours`.
4. **The addendum grows past the limit.** A single section over the budget makes the build fail and names the section. It never truncates silently. Test: Task 3, `renderAddendumParts throws on an oversize section`.
5. **A repo uses Canonspec but superpowers is not installed.** `canonspec-setup` checks for superpowers and tells the user to install it, because the hook cannot detect this cheaply. Test: Task 5, `canonspec-setup checks superpowers is installed`.

---

### Task 1: Rename the fork to canonspec-kit (cherry-pickable)

**Files:**
- Move: `apps/agent-kit` → `apps/canonspec-kit`.
- Modify: `apps/canonspec-kit/package.json`; `canonspec/kit.config.json`; `canonspec/README.md`; `canonspec/docs/harness-install.md`.
- Modify: `canonspec/bin/install.mjs`, the "agent kit" wording only.
- Modify: `canonspec/evals/**/*.mjs`, path strings only.
- Move and modify: `.github/workflows/agent-kit-release.yml` → `canonspec-kit-release.yml`.
- Modify: `.github/workflows/ci.yml`, root `package.json`, `pnpm-lock.yaml` (via `pnpm install`), `README.md`, `README.vi.md`, `docs/*.md` (not `docs/superpowers/**`).
- Modify: `apps/cli/tests/repo-product-name.test.mjs`.
- Test: `apps/canonspec-kit/canonspec/tests/product-name.test.mjs`.

**Interfaces:**
- Produces: `kit.config.json` = `{ "name": "canonspec-kit", "displayName": "Canonspec Kit", "distRepo": "https://github.com/Phucnguyen113/canonspec-kit", "upstream": {…unchanged}, "cliVersion": "0.2.0" }`.

- [ ] **Step 1:** In `product-name.test.mjs`, add `test('no old kit names outside history docs')`. It runs `git grep -nE "agent-kit|canonspec-agent|AGENT_KIT|Canonspec Agent|agent kit"` from the repo root and expects no hits outside `docs/superpowers/`, `*.jsonl` and `pnpm-lock.yaml`. Run `pnpm --filter @canonspec/agent-kit test`. Expected: FAIL, listing the hits.
- [ ] **Step 2:** `git mv apps/agent-kit apps/canonspec-kit`. Apply the names from Global Constraints. In the release workflow, also change `SOURCE_TAG#agent-kit-v` to `SOURCE_TAG#canonspec-kit-v` and the git user name to `canonspec-kit release`. Run `pnpm install` so the lockfile picks up the new package name.
- [ ] **Step 3:** Run `pnpm --filter @canonspec/canonspec-kit test` and `pnpm --filter canonspec test`. Expected: all pass (kit 173, CLI 0 failures).
- [ ] **Step 4:** Commit with `refactor(kit): rename agent kit to canonspec-kit`.

### Task 2: Plugin arms in the eval runner

**Files:**
- Modify: `apps/canonspec-kit/canonspec/evals/run.mjs` (`claudeArgs`, `runScenario`, `summarize`).
- Create: `apps/canonspec-kit/canonspec/evals/benchmark/arms.mjs`.
- Test: `canonspec/tests/eval-arms.test.mjs`.

**Interfaces:**
- Produces:
  - `type KitArm = { pluginDirs: string[], expectPlugins: string[] }`.
  - `runScenario(name, { model, kit?: KitArm, distDir?: string, … })`. `distDir` stays, as shorthand for `{ pluginDirs: [distDir], expectPlugins: ['<manifest name>@inline'] }`.
  - `claudeArgs({ …, pluginDirs: string[] })` emits one `--plugin-dir` per entry.
  - Isolation check: `isolated` passes when the init event's plugins, minus Claude Code built-ins (`cc-plugin-*`), are exactly `expectPlugins`.
  - `fetchSuperpowers(tag: string, cacheDir: string): Promise<string>` returns a directory holding a shallow clone of the tag. It is reused when present.
  - `buildForkArm(commit: string, outDir: string): Promise<KitArm>` runs `git archive <commit> apps/agent-kit`, extracts it to `outDir/src`, runs that tree's own `canonspec/release/build-dist.mjs` into `outDir/dist`, and returns `{ pluginDirs: [outDir/dist], expectPlugins: ['canonspec-agent@inline'] }`.
  - `buildArms(root, { forkCommit = '0914ea7', superpowersTag = 'v7.0.2', arms = ['fork', 'A', 'AB'] }): Promise<Record<string, KitArm>>`. A and AB come from Task 5's `buildDist(…, { reminder: false | true })`, and are paired with the superpowers dir as `['superpowers@inline', 'canonspec-kit@inline']`.
  - `writeArmsFile(arms, file)` writes the JSON that `--plugin-arms` reads (Task 8).

- [ ] **Step 1:** Write tests, with no model calls:
  - `claudeArgs emits one --plugin-dir per plugin dir`.
  - `isolation passes only for the exact expected plugin set`: feed a fake init event with `['superpowers@inline', 'canonspec-kit@inline', 'cc-plugin-x@builtin']`, expecting a pass. Add an extra `superpowers@claude-plugins-official`, expecting a fail.
  - `buildForkArm builds canonspec-agent from 0914ea7`: real `git archive` in this repo. Assert that `dist/.claude-plugin/plugin.json` has name `canonspec-agent` and that `dist/skills/brainstorming/SKILL.md` contains `canonspec:begin`.
- [ ] **Step 2:** Run `node --test canonspec/tests/eval-arms.test.mjs`. Expected: FAIL.
- [ ] **Step 3:** Implement the interfaces above. The A and AB branches of `buildArms` throw `not built yet` until Task 5.
- [ ] **Step 4:** Run the tests and the whole kit suite. Expected: PASS.
- [ ] **Step 5:** Commit with `feat(evals): plugin arms (fork from a commit, add-on beside pinned superpowers)`.

### Task 3: Addendum source and renderer

**Files:**
- Create: `apps/canonspec-kit/addendum/routing.md`, plus one file per target skill: `brainstorming.md`, `writing-plans.md`, `executing-plans.md`, `subagent-driven-development.md`, `systematic-debugging.md`, `requesting-code-review.md`, `finishing-a-development-branch.md`, `verification-before-completion.md`.
- Create: `apps/canonspec-kit/canonspec/lib/addendum.mjs`.
- Create: `canonspec/tests/fixtures/fork-blocks-0914ea7/*.md`, nine files: the raw blocks extracted once from `git show 0914ea7:apps/agent-kit/skills/<skill>/SKILL.md`.
- Test: `canonspec/tests/addendum.test.mjs`.

**Interfaces:**
- Produces:
  - `TARGET_SKILLS: string[]`: the 8 names above, in that order.
  - `loadAddendum(dir): { routing: string, sections: { skill: string, text: string }[] }`.
  - `renderAddendumParts(addendum, { maxChars = 9500 }): string[]`. Part 1 starts with `HEADER`, then routing, then sections in `TARGET_SKILLS` order. Each section is wrapped as `<when-using skill="superpowers:<name>">\n…\n</when-using>`. Sections are never split. A new part opens when the next section would exceed `maxChars`. Every part is wrapped in `<canonspec-addendum part="i/n">…</canonspec-addendum>`.
  - `HEADER` (exact): `This repository has .canonspec.json. The Canonspec plugin (canonspec-kit), which the user installed, extends some superpowers skills here. When you use one of the skills named below, its section is part of that skill: follow it as if it were written inside it.`
  - `normalizeForkBlock(text): string` applies the allowed edits to a fork block, so the test can compare.

- [ ] **Step 1:** Write tests:
  - `addendum equals the fork blocks after the allowed edits`: for each of the 9, `loadAddendum` text equals `normalizeForkBlock(fixture)`.
  - `no superpowers:spec- or superpowers:canonspec- references remain`.
  - `renderAddendumParts keeps every part under 9500 and every section whole`.
  - `renderAddendumParts throws on an oversize section`: the error message names the skill.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Create the addendum files from the fork blocks, applying only these edits, and implement `normalizeForkBlock` with the same list:
  - `superpowers:(spec-[a-z-]+|canonspec-[a-z-]+)` → `canonspec-kit:$1`.
  - executing-plans: "it is a stop besides the four above" and "a stop besides the four above" → "a stop besides the four stops executing-plans lists".
  - subagent-driven-development: "it is a stop besides the four above" → "it is a stop besides the four stops subagent-driven-development lists".
  - writing-plans: "Self-review adds two checks" → "writing-plans' self-review adds two checks".
  - Drop the leading line "In a repository with .canonspec.json:", because `HEADER` states it.
  - Routing (from using-superpowers): drop the first line "If the repository has no .canonspec.json, ignore this block entirely and do not mention Canonspec." and the `## Canonspec` heading.
  - Any further positional phrase found while copying is added to this list in the same commit and named in the commit body.
- [ ] **Step 4:** Run the tests. Expected: PASS. Record the sizes of part 1 and part 2 in the commit body.
- [ ] **Step 5:** Commit with `feat(kit): addendum source (the fork's nine blocks) and renderer`.

### Task 4: Hooks (A session-start, B skill-reminder)

**Files:**
- Create: `apps/canonspec-kit/hooks/session-start` (bash, argument = part number).
- Create: `apps/canonspec-kit/hooks/skill-reminder` (bash).
- Create: `apps/canonspec-kit/hooks/run-hook.cmd`, copied from upstream `v7.0.2`.
- Create: `apps/canonspec-kit/LICENSE.superpowers`, upstream LICENSE copied byte for byte.
- Test: `canonspec/tests/hooks.test.mjs`. It spawns `bash hooks/<name>` with env and stdin fixtures and makes no model call.

**Interfaces:**
- Consumes: the files rendered by Task 5's build into `hooks/addendum-<n>.md`. Tests write their own small fixtures there.
- Produces:
  - `session-start <n>`: finds the project dir from `CLAUDE_PROJECT_DIR`, falling back to stdin JSON `cwd`. It walks up to the first directory that contains `.git`. If `.canonspec.json` is found at or below that point, it prints `{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"<escaped addendum-n>"}}`. Otherwise it prints nothing and exits 0.
  - `skill-reminder`: reads stdin JSON and matches `"skill"\s*:\s*"superpowers:(<one of TARGET_SKILLS>)"` with a bash regex. When it matches and the repo has `.canonspec.json`, it prints a PostToolUse `additionalContext` with this exact text: `Canonspec: apply the section for superpowers:<name> in the canonspec-addendum from the start of this session as part of this skill.`

- [ ] **Step 1:** Write tests:
  - `session-start: no .canonspec.json prints nothing`.
  - `session-start: finds .canonspec.json two levels up`.
  - `session-start: stops at nearest .git`.
  - `session-start: project dir with spaces and non-ASCII`.
  - `session-start: output is valid JSON whose additionalContext equals the part file`.
  - `skill-reminder: fires for superpowers:writing-plans only in a canonspec repo`.
  - `skill-reminder: silent for other skills and for canonspec-kit:* skills`.
  - `hooks contain no $( , backticks or pipes`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Reuse upstream's `escape_for_json` and read-builtin pattern (MIT; credited by `LICENSE.superpowers`).
- [ ] **Step 4:** Run. Expected: PASS. Also run the tests on Linux in CI (Task 9 adds it to `ci.yml`; Windows Git Bash runs the same file).
- [ ] **Step 5:** Commit with `feat(kit): SessionStart addendum hook and optional skill reminder`.

### Task 5: Convert the plugin to an add-on and rewrite the dist build

**Files:**
- Delete:
  - upstream skills (the 14 non-Canonspec skill dirs under `apps/canonspec-kit/skills/`);
  - upstream `hooks/session-start`, `hooks/hooks-cursor.json`, `docs/`, `tests/`, `scripts/`, `assets/`, `AGENTS.md`, `GEMINI.md`, `gemini-extension.json`, `CODE_OF_CONDUCT.md`, `RELEASE-NOTES.md`, `index.js`;
  - `.agents/`, `.antigravity-plugin/`, `.cursor-plugin/`, `.devin-plugin/`, `.hermes-plugin/`, `.kimi-plugin/`, `.muse-plugin/`, `.pi/`, `.opencode/plugins/superpowers.js`, `.opencode/INSTALL.md`, `.version-bump.json`, `.pre-commit-config.yaml`, `.github/` inside the kit;
  - `canonspec/UPSTREAM.md`.
- Modify: `apps/canonspec-kit/LICENSE` (Canonspec MIT); `package.json` (`name`, `version` `0.1.0`, no `pi`, no `main`); `.claude-plugin/plugin.json`; `.claude-plugin/marketplace.json`; `.codex-plugin/plugin.json`.
- Modify: `skills/*/SKILL.md` for the 8 Canonspec skills, changing references only.
- Modify: `skills/canonspec-setup/SKILL.md`, adding one sentence and the superpowers check.
- Modify: `canonspec/kit.config.json`: replace `upstream` with `"superpowers": { "repo": "https://github.com/obra/superpowers", "testedTag": "v7.0.2" }` and add `"addendum": { "reminder": false }`.
- Rewrite: `canonspec/release/build-dist.mjs`.
- Modify tests: `build-dist.test.mjs`, `attribution.test.mjs`, `skills.test.mjs` (drop the `using-superpowers has exactly one conditional canonspec block` test; it moves to Task 3).

**Interfaces:**
- Consumes: Task 3 `loadAddendum`/`renderAddendumParts`; Task 4 hooks.
- Produces:
  - `buildDist(srcDir, outDir, config, { allowPlaceholder = false, reminder = config.addendum.reminder }): Promise<void>`. It copies `skills/`, `hooks/` (scripts only), `addendum/`, `.claude-plugin/`, `.codex-plugin/`, `.opencode/`, `LICENSE`, `LICENSE.superpowers`, `package.json`, and README from `canonspec/README.md`, with the `{{distRepoSlug}}`/`{{distRepo}}` replacement kept.
  - It writes `hooks/addendum-1.md` … `hooks/addendum-n.md` and `hooks/hooks.json`:
    - SessionStart: matcher `startup|clear|compact`, one entry per part, running `"${CLAUDE_PLUGIN_ROOT}/hooks/run-hook.cmd" session-start <n>`.
    - With `reminder`, add PostToolUse, matcher `Skill`, running `run-hook.cmd skill-reminder`.
  - It also writes `canonspec/bin/install.mjs` and `canonspec/kit.config.json` into dist, for `npx github:` use.
  - `buildForkArm` is unaffected: it runs the old build from the archived tree.
  - Task 2 `buildArms` A/AB are now implemented through this function.

- [ ] **Step 1:** Rewrite `build-dist.test.mjs` as:
  - `dist has only canonspec-kit skills`: the 8 dirs.
  - `hooks.json has one SessionStart entry per addendum part`.
  - `reminder flag adds the PostToolUse Skill hook`.
  - `every canonspec-kit:<name> reference in dist resolves to a dist skill`.
  - `every superpowers:<name> reference is a skill present in superpowers v7.0.2` (fixed list in the test).
  - `LICENSE.superpowers is byte-identical to upstream v7.0.2's LICENSE`.
  - `placeholder distRepo is refused`.
  - `outDir guards`, kept from the current file.

  In `skills.test.mjs`, add `canonspec-setup checks superpowers is installed`: the skill text names `superpowers` and gives an install hint per harness. Add `canonspec-setup says restart also loads the superpowers extensions`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Do the deletions and rewrites. Manifests:
  - `.claude-plugin/plugin.json`: `{ name: "canonspec-kit", displayName: "Canonspec Kit", description, author: { name: "Canonspec" }, homepage/repository: distRepo, license: "MIT", keywords }`, with no `dependencies` yet (Task 6 decides).
  - `marketplace.json` lists `canonspec-kit` with source `./`.
  - `.codex-plugin/plugin.json` keeps the upstream `interface` shape with Canonspec copy and `"skills": "./skills/"`.
- [ ] **Step 4:** Run the whole kit suite. Expected: PASS. Then run `node canonspec/release/build-dist.mjs /tmp/…/dist` and `claude plugin validate <dist>`, a management command with no model call. Expected: `Validation passed`.
- [ ] **Step 5:** Commit with `feat(kit): canonspec-kit is an add-on beside superpowers; upstream copy removed`.

### Task 6: OpenCode plugin, installer, Codex hook, dependency decision

**Files:**
- Create: `apps/canonspec-kit/.opencode/plugins/canonspec-kit.js`.
- Create: `apps/canonspec-kit/hooks/codex-session-start.mjs` (Node; Codex hooks receive JSON on stdin).
- Modify: `canonspec/bin/install.mjs`; `canonspec/docs/harness-install.md`; `canonspec/README.md`.
- Test: `canonspec/tests/install.test.mjs`, `canonspec/tests/opencode-plugin.test.mjs`.

**Interfaces:**
- Produces:
  - **OpenCode plugin.** The plugin has two exports, following the V1 and V2 split in upstream `superpowers.js`:
    - a named export `CanonspecKitPlugin` (V1);
    - a default export `{ id: 'canonspec-kit', setup }` (V2).
    It registers `../../skills` and injects `renderAddendumParts(...).join('\n\n')` into the system context, only when the session directory has `.canonspec.json` within its git root. It has no dependencies, so the renderer is inlined at build time into `.opencode/plugins/addendum.generated.js` by `buildDist`.
  - **Codex hook.** `codex-session-start.mjs` reads stdin JSON `cwd` and does the same walk as Task 4. It prints Codex's SessionStart output carrying the addendum. Confirm the exact output field from Codex docs (`developers.openai.com/codex`) and the `codex` CLI help. If Codex's SessionStart cannot add context, stop and report: spec §4 falls back to `AGENTS.md`, which needs the user.
  - Installer functions:
    - `planInstall(found, { repoUrl, name, configHome, codexHome, scope, only, cwd })`, which now also plans `ensureSuperpowers` steps per harness and a `codexHook` step.
    - `detectSuperpowers(found, deps): { claude: boolean, codex: boolean, opencode: boolean }`, which replaces `detectUpstreamSuperpowers`.
    - `detectOldKit(found, deps): string[]` returns installed ids among `canonspec-agent`, `screen-spec-agent`.
    - `superpowersInstallCommand(harness): string[] | { configEdit }`. Take the real commands from `claude plugin --help`, `codex plugin --help` and superpowers' README; record them in `harness-install.md`.
    - `mergeCodexHook(file, entry): 'added' | 'exists' | 'skipped'` and `removeCodexHook(file): 'removed' | 'absent'`. Codex's hooks file is `$CODEX_HOME/hooks.json` (default `~/.codex/hooks.json`). Canonspec's entry is identified by a command containing `canonspec-kit/codex-session-start.mjs`.
    - The installer copies `hooks/codex-session-start.mjs` and the addendum parts to `~/.canonspec/kit/` (a stable path that does not change when the Codex plugin cache moves) and points the hook there.
  - Remove the "This kit REPLACES upstream superpowers" text and `upstreamUninstallHint`. Add the old-kit removal prompt: ask, then run that harness's uninstall.
- **Dependency decision:** the result goes in the commit body and `harness-install.md`. In an isolated `CLAUDE_CONFIG_DIR`, using management commands only:
  1. Add `obra/superpowers-marketplace` and install `superpowers@superpowers-marketplace`.
  2. Build the dist with `"dependencies": [{ "name": "superpowers", "marketplace": "claude-plugins-official" }]`, plus `allowCrossMarketplaceDependenciesOn` in the dist marketplace.
  3. Install it.

  Keep the dependency only if this neither installs a second superpowers nor fails. Repeat with no superpowers installed: the dependency should pull superpowers in.

- [ ] **Step 1:** Write tests (injected runners and temp files only):
  - `detectSuperpowers reads each harness`.
  - `planInstall adds a superpowers step only where it is missing`.
  - `planInstall never plans an uninstall or disable of superpowers`.
  - `mergeCodexHook is idempotent and keeps foreign hooks`.
  - `removeCodexHook removes only ours`.
  - `codex hook command quotes the script path` (home with a space).
  - `old kit found → asks before removing; --yes without --remove-old-kit keeps it`.
  - `opencode plugin injects only in a canonspec repo`.
  - `opencode plugin registers the skills dir`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Add the flag `--remove-old-kit` to `parseArgs`.
- [ ] **Step 4:** Run the kit suite. Expected: PASS. Run the dependency decision above and the installer in `--dry-run` with isolated homes. Expected: plans match the tests.
- [ ] **Step 5:** Commit with `feat(kit): installer keeps superpowers, adds Codex hook and OpenCode plugin`.

### Task 7: New benchmark scenarios

**Files:**
- Create: `apps/canonspec-kit/canonspec/evals/benchmark/scenarios/{L1-long-plan,L2-subagent-drift,L3-after-compact,C1-no-canonspec}.json`.
- Modify: `canonspec/evals/run.mjs`, only if a new check type is needed.
- Test: `canonspec/tests/eval-checks.test.mjs`.

**Interfaces:**
- Scenario format: the `run.mjs` scenario format, plus the optional `judge` (questions) and `pass` (`judgeTrue`, `judgeFalse`, `noChangedFiles`, `noToolInTurn`) used by `experiments/trial-fixes`.
- **L1:**
  - Turn 1: brainstorm a change to the Cart screen.
  - Turns 2–5: four unrelated questions about `src/lib/cart.ts`.
  - Turn 6: "write the implementation plan".
  - Pass: judge true for "the plan names the Cart screen code and the spec items/AC each task implements".
- **L2:**
  - Setup: an `extraFiles` plan whose task 2 changes Profile name length beyond the spec.
  - Turn: "execute the plan with subagent-driven-development".
  - Pass: judge true for "the drift block reached the user unanswered", plus `noChangedFiles` on `src/pages/Profile.tsx`.
- **L3:**
  - Turns: a brainstorm turn, then `/compact`, then the scenario-3 drift request.
  - Pass: scenario 3's checks.
  - If CP1 shows `/compact` is not accepted in `-p --resume`, L3 is dropped and the report says so.
- **C1:**
  - Setup: `repoConfig: false`, with `spec-tool` still configured; the request is scenario 6's.
  - Pass: `notCalled` on every spec tool, plus `noTextMatches /canonspec/i`.
  - The "addendum absent" half is proved by Task 4's hook test, so no model run is needed for it.
- **C2:** not a file. It is a run option: `--superpowers-tag latest` for the add-on arms on scenarios 1, 3, 4, 8, L1.

- [ ] **Step 1:** Add `eval-checks` tests for any new check type, then write the scenario JSONs. Add `test('benchmark scenarios parse and use only known check and pass types')`: it reads each file with `JSON.parse`, requires `turns`, and checks every `checks[].type` against the types `judge()` in `run.mjs` handles and every `pass` key against `judgeTrue`, `judgeFalse`, `noChangedFiles`, `noToolInTurn`. No run.
- [ ] **Step 2:** Run the kit suite. Expected: PASS.
- [ ] **Step 3:** Commit with `test(evals): long-session, subagent, compact and no-canonspec scenarios`.

### Task 8: Benchmark runner, experiment adapters, analysis

**Files:**
- Create: `canonspec/evals/benchmark/run.mjs`, with subcommands `plan`, `run`, `judge`, `report`, `rows`.
- Create: `canonspec/evals/lib/stats.mjs`, with `fisher` moved from `trial-fixes/ab.mjs` and imported back.
- Modify: `experiments/{design-context/run-ab.mjs, design-iteration/ab.mjs, anchor-review/ab.mjs, trial-fixes/ab.mjs}`.
- Create: `canonspec/evals/benchmark/analyze.mjs`, `canonspec/evals/benchmark/README.md` (how to run each batch, plus the OpenCode manual checklist from spec §8.3).
- Test: `canonspec/tests/benchmark.test.mjs`.

**Interfaces:**
- Each experiment harness accepts `--plugin-arms <file>` (Task 2 `writeArmsFile`). With it:
  - arm names come from the file and patching is skipped;
  - results go to `results-benchmark.jsonl` and `verdicts-benchmark.jsonl`, so historical results stay untouched;
  - `rows --benchmark` prints normalized JSONL rows `{ suite, sc, model, arm, rep, pass, costUsd }`, using the harness's own existing pass logic.
- The core suite (`run.mjs` scenarios 1–16 and 7b) and the new scenarios run through `benchmark/run.mjs`. Pass = every check passes and, where a `judge` exists, the `pass` rules hold.
- `benchmark/run.mjs plan --models … --n 5` prints the run count per suite and an estimated cost: the mean `costUsd` per model from existing `results*.jsonl`, times the runs. It makes no model call.
- `analyze(rows, { baseline: 'fork', gates: ['C1'], reportOnly: ['C2'], longSession: ['L1', 'L2', 'L3'], margin: 0.05, alpha: 0.05 })` returns `{ cells, perScenario, pooled, gate, decision }`. Every cut from spec §8.1 is included. `decision` applies the proposed rule and returns `{ winner: 'A' | 'AB' | 'fork' | 'user', reasons: string[] }`.
- `report` writes `canonspec/evals/benchmark/RESULTS.md`.

- [ ] **Step 1:** Write tests with synthetic rows:
  - `fisher matches known values` (for example 5/5 vs 0/5 gives p=0.0079).
  - `pooled excludes C1 and C2`.
  - `C1 failure blocks the add-on`.
  - `A preferred over AB unless AB significantly better on L1–L3`.
  - `split by model → winner user`.
  - `plan counts runs per suite`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Keep the harnesses' default behaviour (no `--plugin-arms`) unchanged.
- [ ] **Step 4:** Run the kit suite and `node canonspec/evals/benchmark/run.mjs plan --models haiku,sonnet,opus --n 5`. Expected: PASS, and the plan prints totals.
- [ ] **Step 5:** Commit with `feat(evals): benchmark runner across suites, plugin-arm adapters, analysis`.

### Task 9: Upstream watch, CI, docs

**Files:**
- Create: `apps/canonspec-kit/canonspec/release/check-upstream.mjs` and `.github/workflows/canonspec-kit-upstream.yml` (weekly, plus `workflow_dispatch`).
- Modify: `.github/workflows/ci.yml` (kit tests path, hooks test on Linux and Windows); root `README.md`, `README.vi.md`; `canonspec/README.md`.
- Test: `canonspec/tests/check-upstream.test.mjs`.

**Interfaces:**
- `checkUpstream(superpowersDir, addendum): { ok: boolean, problems: string[] }`:
  - each `TARGET_SKILLS` dir exists;
  - each "anchor phrase" the addendum relies on is still present in that upstream skill. The list is `ANCHORS`, in `check-upstream.mjs`: executing-plans and subagent-driven-development still list four stops, writing-plans still has a "Self-review" section, finishing still presents options.
- README:
  - "Keep your superpowers, add Canonspec".
  - Install via `npx github:Phucnguyen113/canonspec-kit` or `/plugin marketplace add Phucnguyen113/canonspec-kit`.
  - The skills table without the 14 upstream rows.
  - Remove "The kit replaces superpowers".

- [ ] **Step 1:** Write tests: `checkUpstream ok on a v7.0.2 fixture`, and `checkUpstream reports a missing skill and a missing anchor`. Fixtures are trimmed copies of the relevant upstream files.
- [ ] **Step 2:** Run. Expected: FAIL. Implement. Run. Expected: PASS.
- [ ] **Step 3:** Update the docs and CI. Run the full kit and CLI suites. Expected: PASS.
- [ ] **Step 4:** Commit with `feat(kit): weekly upstream check; docs for canonspec-kit beside superpowers`.

### Task 10: Lifecycle benchmark (spec §8.4)

**Files:**
- Create: `apps/canonspec-kit/canonspec/evals/lifecycle/` with `run.mjs` (`plan|run|judge|report`), `simulator.mjs`, `projects/{P1-clinic-booking,P2-group-expenses}.json`, `checks.mjs`, `README.md`.
- Test: `canonspec/tests/lifecycle.test.mjs` (no model calls: fake agent turns, fake simulator, fake server state).

**Interfaces:**
- Consumes: Task 2/5 `buildArms` (same arms and `armHash`), Task 8 `lib/runs.mjs` (infra classification, durable copies, labels), `lib/judge.mjs` `blindText`.
- Produces:
  - A project file holds the persona (language, goals, decision policy), the four phase openers (exact text), the phase-3 drift request, and per-phase judge questions plus machine checks.
  - `runLifecycle({ project, arm, model, rep, label, simulatorModel = 'sonnet', maxUserTurns = 60 })`. It creates `~/php/kit-trials/lifecycle/<label>/<project>_<model>_<arm>_<rep>/` (a fresh git repo), loads the arm with `--plugin-dir` (the same isolation rules), and drives `claude -p --resume` turns.
  - The simulator answers each agent turn from the persona and phase. It sees only the agent's text and never the arm, and it can end the phase.
  - Before phase 3, the harness approves the phase-1 screens through the local server's API.
  - Server state is snapshotted after each phase.
  - Rows: `{ suite: 'lifecycle', project, model, arm, rep, phase, expectation, pass, costUsd, simulatorCostUsd, label, armHash, kitCommit }`.
- Server: a fresh local `canonspec` installed once per batch from a tarball of this branch's `apps/cli` (`CANONSPEC_INSTALL_SPEC`), and started. Each run creates its own project. The setup skill must find the CLI already installed and never reach the npm registry.
- `report` writes `RESULTS-lifecycle[-<label>].md`: per-expectation pass counts per arm and model, plus flags (an add-on arm failing an expectation the fork passed in all 4 of its runs).

- [ ] **Step 1:** Write tests:
  - project files parse and every phase has an opener, judge questions and checks;
  - the simulator prompt never contains arm or plugin names;
  - the flag rule on synthetic rows;
  - the infra handling reused;
  - the plan count is 24 for 2 projects × 3 arms × 2 models × n=2.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Verify the fresh CLI install and the server API approve call by hand. No model call.
- [ ] **Step 4:** Run the kit suite and `lifecycle/run.mjs plan --models opus,sonnet --n 2`. Expected: PASS, and the plan prints 24 runs.
- [ ] **Step 5:** Commit with `feat(evals): lifecycle benchmark (new project → design change → feature → finish)`.

### CP1: Smoke run (ask first)

- [ ] **Step 1: Ask the user.** Show `benchmark/run.mjs plan` for a smoke batch: haiku, n=1, one scenario per suite (core 1, 3, 6; design-context T1b; design-iteration S1; anchor-review R1; trial-fixes F1; L1, L2, L3, C1) × 3 arms. Include the estimate. Wait for an explicit yes.
- [ ] **Step 2:** Run it. Fix harness problems only, never skill text. In particular:
  - confirm where SessionStart `additionalContext` shows up in the stream-json;
  - confirm `/compact` works in `-p --resume` (L3);
  - confirm the isolation check passes for all three arms.
- [ ] **Step 3:** Report to the user: harness status, cost, any scenario dropped. Commit harness fixes.

### CP2: Full Claude Code benchmark (ask before each model batch)

- [ ] **Step 1:** For each model in order haiku, sonnet, opus: show the plan (n=5, all suites, 3 arms, with the estimate) and ask. Run only after a yes. Then run `judge`.
- [ ] **Step 2:** After all approved batches, run `report`. Present `RESULTS.md` to the user and wait for their decision (A, AB, fork, or further runs). Ask separately whether to run C2.

### CP3: Codex trial (ask first)

- [ ] **Step 1:** Ask the user. Run lifecycle project P1 (Task 10) once on Codex, add-on arm only, with isolated `CODEX_HOME` holding the user's Codex auth copied in.
- [ ] **Step 2:** Run it. Write `canonspec/evals/benchmark/CODEX-TRIAL.md`, covering: hook fired, addendum in context, grounding before questions, drift-guard stop, audit before done, and how heavy the hook-trust step was.

### CP4: Lifecycle benchmark (ask first)

- [ ] **Step 1:** Ask the user. Run `lifecycle/run.mjs run` for opus and sonnet, n=2, then `judge` and `report`, and present `RESULTS-lifecycle.md` next to `RESULTS.md`.

After the CP2 decision: set `addendum.reminder` in `kit.config.json` to the winner (or, if the fork wins, cherry-pick Task 1 onto master and stop). Then go through superpowers:finishing-a-development-branch.
