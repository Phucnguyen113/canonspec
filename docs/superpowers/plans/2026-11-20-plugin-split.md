# Plugin Split Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split canonspec-kit into two plugins, `canonspec` (everyone, no superpowers) and `canonspec-dev` (coding with the agent, needs `canonspec` + superpowers), shipped from one distribution repo.

**Architecture:** The kit source moves to `apps/canonspec-kit/plugins/{canonspec,canonspec-dev}/`, mirroring the dist. One module (`canonspec/lib/layout.mjs`) says which skill lives in which plugin; the build, tests, installer and evals read it. Each plugin carries its own session-start injection (core routing vs. dev routing + the 8 superpowers blocks); OpenCode keeps one package whose plugin file loads the dev part only when superpowers is installed. The approved-screen reopen flow moves from spec-drift-guard into spec-authoring.

**Tech Stack:** Markdown skills; zero-dependency Node ≥ 22 ESM (`node:test`); bash hooks (`run-hook.cmd` polyglot); Claude Code / Codex / OpenCode plugin manifests; GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-11-20-plugin-split-design.md` (approved 2026-11-20). Read §3 (constraints), §5 (design) and §6 before starting any task.

## Global Constraints

- Plugin names: `canonspec`, `canonspec-dev`. Marketplace name and dist repo stay `canonspec-kit` / `https://github.com/Phucnguyen113/canonspec-kit`. Plugin ids `canonspec@canonspec-kit`, `canonspec-dev@canonspec-kit`. Skill refs `canonspec:<skill>`, `canonspec-dev:<skill>`; no `canonspec-kit:` ref may remain outside historical docs (`docs/superpowers/plans|specs|handoffs`) and recorded eval results (`*.jsonl`, `CODEX-TRIAL.md`, `TRIAL.md`).
- `canonspec` skills: canonspec-setup, canonspec-server, spec-driver, spec-authoring, spec-adopt, spec-design, qa-checklist, qa-run. `canonspec-dev` skills: spec-grounding, spec-drift-guard, spec-audit.
- `canonspec-dev` hooks: SessionStart addendum parts, Stop `spec-update-check.mjs` (timeout 15), optional PostToolUse `skill-reminder`. `canonspec` hooks: SessionStart core routing only.
- No dependency on superpowers in any manifest (`harness-install.md`, "Dependency decision"). The installer checks superpowers by name.
- Every injection acts only in a repo with `.canonspec.json` (walk up to the first dir with `.git`), as today.
- `hooks/session-start` keeps using bash builtins only (no forks, broken PATH safe); Windows via `run-hook.cmd`.
- Addendum parts stay ≤ 9500 chars each; every injected part opens with `<canonspec-addendum `.
- Writing convention (spec §6): the CLI is written as a command (`` `canonspec start` ``); the plugin is "the `canonspec` plugin".
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Run kit tests with `pnpm --filter @canonspec/canonspec-kit test` from the worktree root.
- Evals cost tokens: **never run one without asking the user first.**

## Review Focus

1. **Old and new loaded together.** A machine with `canonspec-kit` still installed next to the pair shows every skill twice. Expect the installer to find `canonspec-kit` in every harness and offer removal → Task 8 test `migration offers to remove canonspec-kit in claude, codex and opencode`.
2. **A `canonspec`-only session hits a dead reference.** Any unconditional `canonspec-dev:` or `superpowers:` reference in a `canonspec` skill or in the core routing points a QA user at a skill they do not have → Task 6 test `canonspec skills reference canonspec-dev and superpowers only conditionally`.
3. **Both plugins inject.** With both installed, core and dev routing must not repeat a line, and OpenCode's guard must not take the core part for an already-injected dev part (or the reverse) on `compaction` → Task 7 tests `core and dev routing share no line` and `opencode injects core and dev once each`.
4. **Codex hooks re-run.** Re-running the installer must leave exactly one hook entry per plugin and remove the old `canonspec-kit` entry → Task 8 test `codex hooks: one entry per plugin after two runs, old entry gone`.
5. **Windows hook for the new core plugin.** CI's Windows job runs `hooks.test.mjs`; the core session-start must be covered there too → Task 7 test `core session-start injects core routing (run-hook.cmd)` in `hooks.test.mjs`.

---

### Task 1: Harness checks that decide the packaging details

Throwaway checks against real harnesses on this machine, in a temp `HOME` / `CLAUDE_CONFIG_DIR` / `CODEX_HOME` (as `harness-install.md` "Dependency decision" did). No product code. Results decide branches in Tasks 2, 7 and 8.

**Files:**
- Modify: `apps/canonspec-kit/canonspec/docs/harness-install.md` (new section "Two plugins (2026-11-20 checks)")

- [ ] **Step 1: Build a scratch two-plugin marketplace** in the scratchpad: root `.claude-plugin/marketplace.json` named `canonspec-kit` listing `canonspec` (`source: ./plugins/canonspec`) and `canonspec-dev` (`source: ./plugins/canonspec-dev`, its `plugin.json` with `"dependencies": [{ "name": "canonspec" }]` — same marketplace), each plugin with one dummy skill; root `.agents/plugins/marketplace.json` listing both for Codex.
- [ ] **Step 2: Claude Code.** `claude plugin validate`; `claude plugin install canonspec-dev --marketplace <dir>` with nothing installed → record whether `canonspec` is pulled in and both load (`claude plugin list`). Then `claude -p --plugin-dir <canonspec> --plugin-dir <canonspec-dev> "list your skills"` → record whether the dependency field breaks inline loading.
- [ ] **Step 3: Codex.** `codex plugin marketplace add <dir>`, `codex plugin add canonspec-dev@canonspec-kit` → record whether Codex honours a dependency; then add both and confirm both load.
- [ ] **Step 4: OpenCode.** In the V1 `config` hook, log `config.plugin` (and `config.plugins`) with superpowers configured; in V2 `setup(ctx)`, log what ctx exposes about other plugins. Record which version can see superpowers. Also install `canonspec@git+file://<dir>` next to the npm CLI name and record that it does not collide with the `canonspec` npm package.
- [ ] **Step 5: Write the results** into the new `harness-install.md` section, one line per question with the harness version, and the decision each implies:
  - Claude same-marketplace dependency works → keep `dependencies` in canonspec-dev's `.claude-plugin/plugin.json`; else drop it and the installer installs both.
  - `--plugin-dir` with the dependency fails → the build writes the dependency only into the dist manifest, never into a file evals load inline.
  - Codex has no dependencies → the installer adds both; canonspec-dev's skills already say to install `canonspec` when spec-driver is missing (Task 3).
  - OpenCode can see superpowers in V1/V2 → gate on it; where it cannot → the installer writes `"canonspecDev": true` into the OpenCode plugin options and the plugin reads that.
- [ ] **Step 6: Commit** `docs(kit): harness checks for the two-plugin layout`

### Task 2: Source layout, layout module and two-plugin build

**Files:**
- Create: `apps/canonspec-kit/canonspec/lib/layout.mjs`
- Move (`git mv`): `skills/{canonspec-setup,canonspec-server,spec-driver,spec-authoring,spec-adopt,spec-design,qa-checklist,qa-run}` → `plugins/canonspec/skills/`; `skills/{spec-grounding,spec-drift-guard,spec-audit}` → `plugins/canonspec-dev/skills/`; `addendum/` → `plugins/canonspec-dev/addendum/`; `hooks/{session-start,run-hook.cmd,codex-session-start.mjs}` → `hooks/` stays as the shared source (copied into each plugin by the build); `hooks/{spec-update-check.mjs,skill-reminder}` → `plugins/canonspec-dev/hooks/`; `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json` → one per plugin under `plugins/<name>/`; `.opencode/plugins/canonspec-kit.js` → `.opencode/plugins/canonspec.js` (rename only; Task 7 changes what it loads).
- Modify: `apps/canonspec-kit/.claude-plugin/marketplace.json` (two entries), `canonspec/release/build-dist.mjs`, `canonspec/kit.config.json`, `canonspec/evals/run.mjs` (`resolveKit`), every test that reads a moved path.
- Test: `canonspec/tests/layout.test.mjs` (new), `canonspec/tests/build-dist.test.mjs`, `canonspec/tests/eval-arms.test.mjs`

**Interfaces:**
- Produces (`canonspec/lib/layout.mjs`):
  - `export const PLUGINS = { canonspec: [...8 names], 'canonspec-dev': [...3 names] }`
  - `export const MARKETPLACE = 'canonspec-kit'`
  - `export function pluginOf(skill: string): 'canonspec' | 'canonspec-dev'` (throws on unknown)
  - `export function skillFile(skill: string): string` → `plugins/<plugin>/skills/<skill>/SKILL.md` (relative to the kit root)
  - `export function pluginDir(kitRoot: string, plugin: string): string`
- Produces (`build-dist.mjs`): `buildDist(srcDir, outDir, config, { allowPlaceholder, reminder, omitSkills, plugins = ['canonspec', 'canonspec-dev'] })` writes the §5.6 layout: `plugins/<name>/` per plugin, root `.claude-plugin/marketplace.json` and `.agents/plugins/marketplace.json` listing the built plugins, root `package.json` (`name: "canonspec"`, `main: ".opencode/plugins/canonspec.js"`), root README. `prepareOutDir` recognises a previous dist by `.claude-plugin/marketplace.json` `name === MARKETPLACE`.
- Produces (`evals/run.mjs`): `resolveKit({ kit, distDir, devPlugin = true })` → `{ pluginDirs: [<dist>/plugins/canonspec, <dist>/plugins/canonspec-dev?], expectPlugins: ['canonspec@inline', 'canonspec-dev@inline'?] }`.

- [ ] **Step 1: Write the failing tests.** `layout.test.mjs`: `PLUGINS` holds exactly the 11 skills with no overlap; every `skillFile(s)` exists; `pluginOf('spec-audit') === 'canonspec-dev'`; `pluginOf('nope')` throws. `build-dist.test.mjs` (rewrite the layout cases): the dist has `plugins/canonspec/skills/<8>` and `plugins/canonspec-dev/skills/<3>` and nothing else under `skills/`; root Claude marketplace `name === 'canonspec-kit'` with plugin entries `canonspec` (source `./plugins/canonspec`) and `canonspec-dev` (source `./plugins/canonspec-dev`); Codex marketplace likewise with `source.path` `./plugins/<name>`; `plugins/canonspec-dev/hooks/hooks.json` has the SessionStart parts and `Stop` → `spec-update-check.mjs`; root `package.json` `main === '.opencode/plugins/canonspec.js'`; `buildDist(..., { plugins: ['canonspec'] })` builds only the core plugin. `eval-arms.test.mjs`: `resolveKit({ distDir })` returns both dirs and both `@inline` ids; `devPlugin: false` returns only the core.
- [ ] **Step 2: Run** `pnpm --filter @canonspec/canonspec-kit test` → the new cases FAIL.
- [ ] **Step 3: Move the files and implement** `layout.mjs`, the `buildDist` changes and `resolveKit`. The dependency entry in canonspec-dev's dist `plugin.json` follows Task 1's result. Point every existing test at `skillFile()` / the new paths instead of `skills/<name>`.
- [ ] **Step 4: Run** the kit tests → PASS (the skill text still says `canonspec-kit:`; Task 3 renames it).
- [ ] **Step 5: Commit** `refactor(kit): two-plugin source layout and build (canonspec, canonspec-dev)`

### Task 3: Mechanical rename of skill references

One commit, no behaviour change: `canonspec-kit:<skill>` → `canonspec:<skill>` or `canonspec-dev:<skill>` by `pluginOf`.

**Files:**
- Modify: all skills, `plugins/canonspec-dev/addendum/*.md`, `canonspec/lib/addendum.mjs` (`normalizeForkBlock`'s rename target is now per skill via `pluginOf`; `HEADER` → "The Canonspec plugins (canonspec, canonspec-dev), which the user installed, extend some superpowers skills here. …"), `build-dist.mjs` (`omitSkills` filter), `canonspec/evals/**` scenario and judge files that name skills (not `*.jsonl` results), `evals/run.mjs` `ADDENDUM_MARKER`, `canonspec/tests/**`.
- Test: `canonspec/tests/skills.test.mjs`, `canonspec/tests/addendum.test.mjs`

**Interfaces:**
- Consumes: `pluginOf` (Task 2).

- [ ] **Step 1: Write the failing tests** in `skills.test.mjs`: `no canonspec-kit: reference remains in plugins/ or canonspec/lib|release|bin|evals (except results)`; `every canonspec:X / canonspec-dev:X reference names a skill that pluginOf puts in that plugin`. In `addendum.test.mjs`, the fork-equality test expects the per-plugin rename.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Rename** with a one-off script (scratchpad, not committed) that rewrites each `canonspec-kit:<skill>` by `pluginOf(skill)`; update `HEADER` and `ADDENDUM_MARKER` to the same new sentence; in canonspec-dev's three skills, add to the opt-in step one line: `canonspec:spec-driver` not available → say that canonspec-dev needs the `canonspec` plugin, give the install command, and stop.
- [ ] **Step 4: Run** kit tests → PASS.
- [ ] **Step 5: Commit** `refactor(kit): skill refs canonspec-kit: → canonspec: / canonspec-dev:`

### Task 4: Screen resolution moves into spec-driver (spec §5.2)

**Files:**
- Modify: `plugins/canonspec/skills/spec-driver/SKILL.md` (new section `## Resolve the screens`, text moved verbatim from spec-grounding step 2), `plugins/canonspec-dev/skills/spec-grounding/SKILL.md` (step 2 → one line pointing at spec-driver's section), and every skill that says "spec-grounding step 2" (qa-checklist, qa-run, spec-design, spec-audit, spec-drift-guard if it does).
- Test: `canonspec/tests/skills.test.mjs`

- [ ] **Step 1: Write the failing test** `screen resolution lives in spec-driver`: spec-driver has `## Resolve the screens` containing "Search every project listed in `.canonspec.json`" and "search by text"; no skill contains "spec-grounding step 2" or "spec-grounding's step 2"; qa-checklist, qa-run, spec-design, spec-audit each mention "spec-driver" with "Resolve the screens".
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Move the section** and repoint the references.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `refactor(kit): screen resolution moves into spec-driver`

### Task 5: Changing an approved screen moves into spec-authoring (spec §5.4)

**Files:**
- Modify: `plugins/canonspec/skills/spec-authoring/SKILL.md` (new section `## Changing an approved screen`), `plugins/canonspec-dev/skills/spec-drift-guard/SKILL.md` (§5 option (1): checks 1–4, "Reopening an approved screen" steps 1–6 and the re-approval question move out; drift-guard calls the new section with `[spec-drift]` notes and keeps step 7, the code change, after it returns), `plugins/canonspec/skills/spec-driver/SKILL.md` (rows `reopenScreen`, `approveScreen`, `resolveDriftNote` and the "one exception" line point at spec-authoring's section), `plugins/canonspec/skills/qa-run/SKILL.md` ("AC looks wrong" → spec-authoring, after the person's yes; the row stays `Fail`).
- Test: `canonspec/tests/skills.test.mjs` (move the existing reopen assertions from the drift-guard test to a new spec-authoring test)

**Interfaces:**
- Produces: spec-authoring section `## Changing an approved screen`, whose opening says what a caller passes: the change lines (`Change` / `Add` / `AC`), the `Reason`, and whether to write `[spec-drift]` notes (drift-guard: yes; a person changing the spec directly: no — the reopen note and the screen version record it).

- [ ] **Step 1: Write the failing tests.** `spec-authoring holds the approved-screen flow`: contains the four ordered checks (all items shared → comment only; lacks `maintainer` or `editor`; `allowAgentReopen` `false` with `settingsUrl`; otherwise the reopen block), the reopen block lines `→ Reopen and change the spec? (yes / no)`, `reopenScreen`, the local re-approval question `→ Re-approve the screen and resolve the comment now? (yes / no)`, `acknowledgeIncomplete`, `resolveDriftNote`; says a direct change writes no `[spec-drift]` note. `drift-guard delegates the reopen`: drift-guard names `canonspec:spec-authoring` "Changing an approved screen", still contains the `[spec-drift]` two-line format and the three options, and no longer contains `→ Reopen and change the spec?`. `spec-driver reopen rows point at spec-authoring`. `qa-run sends a wrong AC through spec-authoring`: contains "spec-authoring" in the AC-wrong paragraph and not "spec-drift-guard".
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Move the text.** Reword only where it assumed code (spec §6). Keep the `listProjects` refresh rule, role and switch wording, block formats and the "cannot ask → hand the block back" rule exactly.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(kit): changing an approved screen lives in spec-authoring; drift-guard and qa-run call it`

### Task 6: `canonspec` skills work without superpowers (spec §5.3)

**Files:**
- Modify (all under `plugins/canonspec/skills/`): `qa-run/SKILL.md` (systematic-debugging named only when installed), `spec-authoring/SKILL.md` (brainstorming / writing-plans handoffs conditional; UI decision in its own words; design doc → `docs/superpowers/specs/` when that folder exists, else `docs/canonspec/`, same file name pattern), `spec-adopt/SKILL.md` (same design-doc rule; spec-audit only when canonspec-dev is installed, else say the comparison needs canonspec-dev), `spec-design/SKILL.md` (visual companion when available, else open the HTML file or the Canonspec preview page in the browser), `canonspec-setup/SKILL.md` ("Superpowers" section only when `canonspec-dev:` skills are listed; `specUpdateCheck` mentioned only then; local setup hint, spec §5.3), `spec-driver/SKILL.md` ("work exactly as plain superpowers" → "work as if Canonspec were not installed").
- Test: `canonspec/tests/skills.test.mjs`

- [ ] **Step 1: Write the failing tests.**
  - `canonspec skills reference canonspec-dev and superpowers only conditionally`: in every `PLUGINS.canonspec` skill, each line that contains `superpowers:`, `brainstorming`, `writing-plans`, `visual-companion` or `canonspec-dev:` also contains one of `when … installed`, `if … installed`, `when it is available`, `otherwise` (exact allowed phrases listed in the test); `docs/superpowers/specs/` appears only next to `docs/canonspec/`.
  - `canonspec-setup gates the superpowers install on canonspec-dev`: the Superpowers section's first line names `canonspec-dev:`.
  - `canonspec-setup offers canonspec-dev once in local setup`: the local branch contains "canonspec-dev" with "app code" and "once", and the team branch does not.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Edit the skills**, one short line per condition (spec §6).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(kit): canonspec skills work without superpowers; local setup offers canonspec-dev`

### Task 7: Routing split and per-plugin injection (spec §5.5)

**Files:**
- Create: `plugins/canonspec/addendum/routing.md` (core lines)
- Modify: `plugins/canonspec-dev/addendum/routing.md` (dev lines only), `.opencode/plugins/canonspec.js`, `canonspec/lib/addendum.mjs`, `canonspec/release/build-dist.mjs`, `hooks/session-start` and `hooks/codex-session-start.mjs` only if a test shows they need it (they read `addendum-<n>.md` next to themselves, so a copy per plugin should be enough).
- Test: `canonspec/tests/addendum.test.mjs`, `build-dist.test.mjs`, `hooks.test.mjs`, `codex-hook.test.mjs`, `opencode-plugin.test.mjs`

**Interfaces:**
- Produces (`addendum.mjs`):
  - `loadCoreRouting(dir: string): string`
  - `renderCoreParts(routing: string, { maxChars = 9500 }): string[]` → one part `<canonspec-addendum plugin="canonspec" part="1/1">` + `CORE_HEADER` + routing
  - `renderAddendumParts` (dev) wraps with `<canonspec-addendum plugin="canonspec-dev" part="i/n">`
  - `export const CORE_HEADER` = "This repository has .canonspec.json. The canonspec plugin, which the user installed, keeps this repository's screen specs in Canonspec."
- Produces (build): `plugins/canonspec/hooks/{session-start,run-hook.cmd,codex-session-start.mjs,addendum-1.md,hooks.json}` (SessionStart only); `.opencode/plugins/addendum.generated.js` exports `CORE_ADDENDUM` and `DEV_ADDENDUM`.

- [ ] **Step 1: Write the failing tests.**
  - `addendum.test.mjs`: `core and dev routing share no line`; `core ∪ dev routing equals the fork routing after the allowed edits` (line multiset, order-free, with a new `ADDON_CHANGES` entry `core-routing-ui-decision` for the core UI-decision line that no longer says "(brainstorming)"); `core routing names only canonspec: skills`; `renderCoreParts` output starts with `<canonspec-addendum plugin="canonspec" part="1/1">` and is ≤ 9500.
  - `build-dist.test.mjs`: core `hooks.json` has exactly one SessionStart entry and no `Stop`; dev `hooks.json` unchanged from Task 2.
  - `hooks.test.mjs`: `core session-start injects core routing (run-hook.cmd)` in a repo with `.canonspec.json`, nothing without it; dev parts still inject.
  - `codex-hook.test.mjs`: the hook copied into a core dir prints only the core part.
  - `opencode-plugin.test.mjs`: `opencode injects core and dev once each` (V1 and V2, including `compaction`); `opencode registers only core skills and core addendum when superpowers is absent` (gate per Task 1).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Split `routing.md`** per spec §5.5, implement the render functions, build both hooks dirs and the OpenCode generated file, extend the OpenCode plugin (`skillsDirs` for both plugins; gate from Task 1; `export default { id: 'canonspec', … }`).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(kit): core routing injected by the canonspec plugin, dev addendum by canonspec-dev`

### Task 8: Installer — code question, two plugins, migration (spec §5.7)

**Files:**
- Modify: `apps/canonspec-kit/canonspec/bin/install.mjs`, `canonspec/docs/harness-install.md` (install, uninstall, old kit sections)
- Test: `canonspec/tests/install.test.mjs`

**Interfaces:**
- Produces: `parseArgs` accepts `--dev` / `--no-dev` (→ `opts.dev: boolean | null`); `planInstall(found, { …, dev: boolean })` emits, per harness: superpowers (only when `dev` and missing), `canonspec`, and when `dev` `canonspec-dev`; Codex: `codex plugin add canonspec@canonspec-kit` (+ `canonspec-dev@canonspec-kit`) and one `codexHook` step per plugin (`dir: join(kitDir, <plugin>)`); OpenCode value `canonspec@git+<repo>.git` (dev gate per Task 1). `OLD_KITS` gains `canonspec-kit`; `CODEX_HOOK_MARKER` becomes a list matching `canonspec/codex-session-start.mjs`, `canonspec-dev/codex-session-start.mjs` and the old `canonspec-kit/codex-session-start.mjs`.

- [ ] **Step 1: Write the failing tests.**
  - `asks "Do you use the agent to write code?" once per run, default yes when canonspec-kit is installed, default no otherwise`.
  - `--no-dev plans canonspec only and never superpowers` / `--dev plans superpowers (when missing), canonspec, canonspec-dev`.
  - `migration offers to remove canonspec-kit in claude, codex and opencode` (fake listings; removal only after the install answer is yes; with `--yes` only with `--remove-old-kit`).
  - `codex hooks: one entry per plugin after two runs, old entry gone`.
  - `opencode: removing the canonspec-kit entry keeps canonspec@git+…`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** in `install.mjs`, reusing `detectOldKit`, `oldKitRemoval`, `mergeCodexHook` / `removeCodexHook` and `removeOpencodePlugin`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(kit): installer asks about coding, installs canonspec (+ canonspec-dev), migrates canonspec-kit`

### Task 9: Outside the kit — CLI guidance, workflows, docs

**Files:**
- Modify: `apps/cli/lib/agents-md.mjs` (line 22: name canonspec-dev for `spec-grounding`, `spec-drift-guard`, `spec-audit`, and the `canonspec` plugin for authoring / QA), its test in `apps/cli/tests/`; `.github/workflows/canonspec-kit-release.yml` and `canonspec-kit-upstream.yml` (paths; upstream check reads `plugins/canonspec-dev/addendum`), `.github/workflows/ci.yml` (Windows hooks step path, `install-node.ps1` path); `canonspec/release/check-upstream.mjs` (addendum dir); `apps/canonspec-kit/canonspec/README.md` (skills table split by plugin, install for both paths incl. Claude in-app `/plugin install canonspec@canonspec-kit` and `canonspec-dev@canonspec-kit`, Stop hook under canonspec-dev); root `README.md` / `README.vi.md` install sections; `canonspec/tests/product-name.test.mjs` and `apps/cli/tests/repo-product-name.test.mjs` allowlists.
- Test: `apps/cli/tests/agents-md.test.mjs` (or the existing agents-md test file), `canonspec/tests/product-name.test.mjs`, `canonspec/tests/check-upstream.test.mjs`

- [ ] **Step 1: Write the failing tests**: agents-md block contains "canonspec-dev" next to `spec-audit` and no "canonspec-kit skills"; product-name test `the kit is published as canonspec-kit` also asserts the two plugin names from `PLUGINS`; check-upstream reads the dev addendum.
- [ ] **Step 2: Run** `pnpm --filter @canonspec/canonspec-kit test` and `pnpm --filter canonspec test` → FAIL.
- [ ] **Step 3: Edit** the files listed above, following the writing convention.
- [ ] **Step 4: Run** both test suites → PASS.
- [ ] **Step 5: Commit** `docs: two Canonspec plugins in the CLI guidance, workflows and READMEs`

### Task 10: Real installs from a local dist

Manual verification; no new code unless it finds a bug (then fix with a test in the owning task's test file, and commit the fix).

**Files:**
- Modify: `apps/canonspec-kit/canonspec/docs/harness-install.md` (a "Verified 2026-11-.." list)

- [ ] **Step 1: Build** `node apps/canonspec-kit/canonspec/release/build-dist.mjs <scratch>/dist` with a placeholder-safe config, `git init` the dist and commit it.
- [ ] **Step 2: Per harness (Claude Code, Codex, OpenCode), in a temp home:** `node <dist>/canonspec/bin/install.mjs --no-dev --yes` → only `canonspec` loads, no superpowers installed, the core routing appears in a repo with `.canonspec.json`; then `--dev --yes` → both plugins and superpowers load, the dev addendum and Stop hook are present; then from a temp home with the old canonspec-kit dist installed → installer offers removal and afterwards only the pair loads.
- [ ] **Step 3: Record** each result with the harness version in `harness-install.md`.
- [ ] **Step 4: Run** the full kit and CLI test suites once more → PASS.
- [ ] **Step 5: Commit** `docs(kit): verified two-plugin installs per harness`

### Task 11: Evals (ask the user first)

**Files:**
- Create: eval scenarios for the new paths under `canonspec/evals/scenarios/` (`Q-core-only-*` reusing the QA scenarios with `devPlugin: false`; `B-approved-screen-core-only`: a BrSE asks to change an item on an approved screen, local mode, canonspec only)

- [ ] **Step 1: Write the scenarios** and their checks (reopen block shown before any write; `reopen_screen` only after yes; re-approval question in local mode; no `[spec-drift]` note on the direct path).
- [ ] **Step 2: Ask the user** which evals to run and when (they schedule around usage). Proposed set: QA scenarios core-only (last 28/29), spec-authoring and spec-adopt without superpowers, `B-approved-screen-core-only`, the existing drift-guard reopen scenarios with both plugins, 1–2 dev lifecycle scenarios; opus + haiku for the behaviour changes (Tasks 5–7).
- [ ] **Step 3: Run what the user approved**, compare with the last recorded results, and report failures with their transcripts.
- [ ] **Step 4: Commit** the scenarios and recorded results `test(kit): evals for canonspec-only and the moved reopen flow`
