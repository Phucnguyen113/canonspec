# Screen-spec Agent Kit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Tasks that write or edit a SKILL.md also follow superpowers:writing-skills.

**Goal:** Ship `apps/agent-kit` — a fork of obra/superpowers, inside the monorepo, that grounds agent work in Screen-spec (read spec first, gate drift, audit) on Claude Code, Codex and OpenCode, installable with one command from a mirrored distribution repo.

**Architecture:** Upstream superpowers v7.0.2 enters via `git subtree` and stays as close to pristine as possible: new skills live in new directories, edits to upstream skills sit inside `<!-- screen-spec:begin/end -->` blocks, and everything else of ours lives under `apps/agent-kit/screen-spec/`. Renaming (plugin name, `superpowers:` skill prefix, manifests) happens only at release time in a build step that writes `dist/`, which CI pushes to the distribution repo — so `git subtree pull` never conflicts on renames. Cross-harness bootstrap rides on what upstream already injects on every harness (the `using-superpowers` skill), so no new per-harness hook is needed.

**Tech Stack:** Markdown skills; zero-dependency Node ≥22 ESM scripts (`node:fs`, `node:path`, `node:test`) — same style as upstream; GitHub Actions; Screen-spec MCP (Streamable HTTP).

**Spec:** `docs/superpowers/specs/2026-11-13-screen-spec-agent-kit-design.md`

**Deviation from spec for the user to confirm:** spec 8.5 says the SessionStart *hook* decides connection state. This plan moves that decision into skill text (the opt-in paragraph in `using-superpowers`, which upstream already injects at session start on all three harnesses, plus a first step in each screen-spec skill). Reason: Codex's upstream manifest has `"hooks": {}` and OpenCode uses a JS plugin, so a hook-based check would need three implementations; the skill-text check works everywhere and keeps the hook files untouched for upstream merges. The "remind once after install" moves to the installer's final output.

## Global Constraints

- Work on a new branch `feat/agent-kit` from `master` (the current branch `feat/html-design-import` is unrelated).
- Kit path `apps/agent-kit`; workspace package name `@screen-spec/agent-kit`, `"private": true`.
- Upstream: `https://github.com/obra/superpowers`, tag `v7.0.2`. Keep upstream `LICENSE` byte-for-byte (MIT, © Jesse Vincent).
- Distribution name lives in one constant: `apps/agent-kit/screen-spec/kit.config.json` → `"name": "screen-spec-agent"` (provisional; user may rename — nothing else may hard-code it).
- Credit line, verbatim, at the top of the kit README and in the root README: `Powered by [superpowers](https://github.com/obra/superpowers) by Jesse Vincent.`
- Repo opt-in file: `.screen-spec.json` = `{ "version": 1, "server": "<url>", "keyEnv": "SPEC_TOOL_KEY", "projects": ["<id>", ...] }`. Missing file ⇒ behave exactly as upstream superpowers.
- MCP server entry name: `spec-tool`. Default key env var: `SPEC_TOOL_KEY`. `keyEnv` must match `^[A-Z_][A-Z0-9_]*$`.
- Never write an API key value into any file (configs reference the env var only).
- Drift comments start with the fixed marker `[spec-drift]`.
- No server-version check. Feature detection: the kit reads the server's tool list; a missing tool disables only the flow that needs it (missing `create_design_from_html` ⇒ no design creation).
- Agent-made designs: full HTML document, one `[data-design]` per state, only allowlisted CDNs, no `fetch`/iframe, ≤5MB, ≤20 sections, section height ≤8,000 CSS px; pushed only after the dev approves, only to `draft` screens.
- Agent never calls `submit_screen_for_review`; never edits an item linked to a shared spec (comment instead); screens in `review` or `approved` are comment-only.
- Edits to upstream files: only inside one `<!-- screen-spec:begin -->` … `<!-- screen-spec:end -->` block per file.

## Review Focus

1. **User's existing harness config** (an `.mcp.json` with other servers, an `opencode.json` written as JSONC with comments, an existing `[mcp_servers.spec-tool]` in `.codex/config.toml`) — must be merged, never clobbered; unparseable files are left untouched and the snippet printed. → tests in Task 3.
2. **Repo without `.screen-spec.json`** — kit must behave like upstream: no screen-spec questions, no MCP calls. → structural test in Task 5, eval scenario in Task 11.
3. **Prefix rewrite over-reach** — `github.com/obra/superpowers`, the credit line and `LICENSE` must survive the release rename. → tests in Task 2.
4. **A literal key passed where an env var name is expected** (e.g. `--key-env xfs_C7Fc…`) — must be rejected, nothing written. → test in Task 3.
5. **Upstream sync drift** — a modified upstream skill losing or duplicating its marked block after `git subtree pull`. → marker test in Task 10.

---

### Task 1: Import upstream and wire the workspace

**Files:**
- Create (subtree): `apps/agent-kit/**` from upstream `v7.0.2`
- Modify: `apps/agent-kit/package.json` (name, private, scripts.test)
- Create: `apps/agent-kit/screen-spec/kit.config.json`, `apps/agent-kit/screen-spec/UPSTREAM.md`, `apps/agent-kit/screen-spec/tests/attribution.test.mjs`
- Modify: `package.json` (root `test` script)

**Interfaces:**
- Produces: `kit.config.json` = `{ "name": "screen-spec-agent", "displayName": "Screen-spec Agent", "upstream": { "repo": "https://github.com/obra/superpowers", "tag": "v7.0.2" } }`; kit test command `pnpm --filter @screen-spec/agent-kit test` = `node --test screen-spec/tests/`.

- [ ] **Step 1:** `git checkout master && git checkout -b feat/agent-kit && git subtree add --prefix=apps/agent-kit https://github.com/obra/superpowers v7.0.2 --squash`. Expected: `apps/agent-kit/skills/brainstorming/SKILL.md` exists.
- [ ] **Step 2: Write the failing test** `screen-spec/tests/attribution.test.mjs`: `LICENSE` contains `Copyright (c) 2025 Jesse Vincent`; `package.json` has `name === "@screen-spec/agent-kit"` and `private === true`; `kit.config.json` parses and has the keys above.
- [ ] **Step 3:** Run `node --test apps/agent-kit/screen-spec/tests/` — FAIL (package name).
- [ ] **Step 4:** Edit `package.json` name/private, add `"test": "node --test screen-spec/tests/"`; create `kit.config.json`; write `UPSTREAM.md` (base tag, the sync command `git subtree pull --prefix=apps/agent-kit https://github.com/obra/superpowers <tag> --squash`, rule: resolve conflicts only inside `screen-spec:` blocks, then run kit tests). Append `&& pnpm --filter @screen-spec/agent-kit test` to the root `test` script.
- [ ] **Step 5:** `pnpm install && pnpm --filter @screen-spec/agent-kit test` — PASS. Confirm `pnpm install` did not pull new deps into the root lockfile beyond the workspace entry.
- [ ] **Step 6: Commit** `feat(agent-kit): import superpowers v7.0.2 as apps/agent-kit`.

### Task 2: Release build (rename at release time)

**Files:**
- Create: `apps/agent-kit/screen-spec/release/build-dist.mjs`, `apps/agent-kit/screen-spec/tests/build-dist.test.mjs`
- Modify: `apps/agent-kit/.gitignore` (add `dist/`)

**Interfaces:**
- Consumes: `kit.config.json` (Task 1).
- Produces: `export async function buildDist(srcDir: string, outDir: string, config: KitConfig): Promise<void>`; CLI `node screen-spec/release/build-dist.mjs [outDir=dist]`.

- [ ] **Step 1: Write failing tests** (build into a temp dir from the real `apps/agent-kit`):
  - no file under `out/skills/**` or `out/hooks/**` or `out/.opencode/**` matches `/\bsuperpowers:(?=[a-z])/`; and `out/skills/writing-plans/SKILL.md` contains `screen-spec-agent:subagent-driven-development`.
  - `name` equals `config.name` in `out/.claude-plugin/plugin.json`, `out/.codex-plugin/plugin.json`, every `plugins[].name` in `out/.claude-plugin/marketplace.json` and `out/.agents/plugins/marketplace.json`; `out/package.json` name equals `config.name` and has no `private`, and has `"bin": { "<name>": "screen-spec/bin/install.mjs" }`.
  - in every manifest above: `author` = `{ "name": "Screen-spec" }`, `homepage` and `repository` = `config.distRepo`, `description` ends with ` Powered by superpowers (github.com/obra/superpowers).` (`distRepo` is added to `kit.config.json` in Task 4; until then the test uses a fixture config.)
  - `out/LICENSE` is byte-identical to source `LICENSE`.
  - `out/README.md` contains `https://github.com/obra/superpowers` and the credit line verbatim.
  - `dist/` and `screen-spec/tests/` are not copied into `out/`.
- [ ] **Step 2:** Run — FAIL (module missing).
- [ ] **Step 3:** Implement `buildDist`: copy tree (skip `.git`, `dist`, `node_modules`, `screen-spec/tests`), rewrite `/\bsuperpowers:(?=[a-z])/g` → `${name}:` in `*.md`, `*.js`, `*.json` and extensionless files under `skills/`, `hooks/`, `.opencode/`; patch manifest JSON fields listed above.
- [ ] **Step 4:** Run — PASS.
- [ ] **Step 5: Commit** `feat(agent-kit): release build renames plugin and skill prefix`.

### Task 3: Repo config writer (used by the setup skill)

**Files:**
- Create: `apps/agent-kit/skills/screen-spec-setup/scripts/config.mjs`, `apps/agent-kit/screen-spec/tests/config.test.mjs`

**Interfaces:**
- Produces:
  - `readRepoConfig(repoDir: string): RepoConfig | null` — `null` if no `.screen-spec.json`; throws `Error("unsupported .screen-spec.json version")` if `version !== 1`.
  - `writeRepoConfig(repoDir, { server: string, keyEnv?: string, projects: string[] }): RepoConfig`
  - `writeMcpConfigs(repoDir, { server, keyEnv, harnesses: ("claude"|"codex"|"opencode")[] }): { written: string[], skipped: { file: string, reason: string, snippet: string }[] }`
  - CLI: `node config.mjs init --server <url> --project <id> [--project <id>…] [--key-env NAME] [--harness claude,codex,opencode]` → prints written/skipped and the line `export <keyEnv>=<paste key from Settings → API Keys>`.
- MCP URL = `server` with trailing slash stripped + `/api/mcp`.

- [ ] **Step 1: Write failing tests:**
  - `.mcp.json`: `mcpServers["spec-tool"]` = `{ "type": "http", "url": "<server>/api/mcp", "headers": { "Authorization": "Bearer ${SPEC_TOOL_KEY}" } }`; an existing `mcpServers.other` survives.
  - `.codex/config.toml`: contains block `[mcp_servers.spec-tool]` with `url = "<server>/api/mcp"` and `bearer_token_env_var = "SPEC_TOOL_KEY"`; an existing `[mcp_servers.spec-tool]` block is replaced, other blocks untouched; second run is a no-op (file bytes unchanged).
  - `opencode.json`: `mcp["spec-tool"]` = `{ "type": "remote", "url": "<server>/api/mcp", "enabled": true, "headers": { "Authorization": "Bearer {env:SPEC_TOOL_KEY}" } }`; an `opencode.json` containing `// comment` is **not modified** and appears in `skipped` with a snippet.
  - `--key-env xfs_C7Fc` (lowercase / not matching the pattern) throws before any file is written; no written file contains the substring `xfs_`.
  - `server` not `http(s)://` throws; `projects` empty throws.
  - `readRepoConfig` returns `null` on an empty dir; throws on `version: 2`.
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** Implement. TOML: text-level replace of the `[mcp_servers.spec-tool]` section (from its header to the next `[` header or EOF); no TOML library.
- [ ] **Step 4:** Run — PASS.
- [ ] **Step 5: Commit** `feat(agent-kit): repo config writer for .screen-spec.json and per-harness MCP config`.

### Task 4: One-command installer

**Files:**
- Create: `apps/agent-kit/screen-spec/bin/install.mjs`, `apps/agent-kit/screen-spec/docs/harness-install.md`, `apps/agent-kit/screen-spec/tests/install.test.mjs`

**Interfaces:**
- Consumes: `kit.config.json`.
- Produces: `detectHarnesses(pathEnv: string): { claude: boolean, codex: boolean, opencode: boolean }`; `planInstall(found, { repoUrl: string, name: string }): { harness: string, command: string[] | null, configEdit?: { file: string, key: string, value: string } }[]`; `detectUpstreamSuperpowers(found): string[]` (harnesses where upstream superpowers is installed); CLI `install.mjs [--dry-run] [--repo <git url>]` (repo defaults to `kit.config.json` `distRepo`).

- [ ] **Step 1: Verify real install mechanics on this machine** (all three CLIs exist at `~/.local/bin/claude`, `~/.nvm/.../codex`, `~/.nvm/.../opencode`): for each harness find (from `--help`/official docs) the commands to add a git marketplace/plugin and to list installed plugins; install upstream superpowers from its git URL in a throwaway way to confirm, then uninstall. Confirm whether Claude Code and Codex can install from a **subdirectory** of a repo (if both can and OpenCode's `pkg@git+url` cannot, the mirror stays — expected). Record exact commands and versions in `harness-install.md`. Add `"distRepo"` to `kit.config.json` as `"https://github.com/<org>/screen-spec-agent"` placeholder to be set by the user.
- [ ] **Step 2: Write failing tests** for the pure functions: `detectHarnesses` with a fake PATH dir containing only a `codex` executable → `{ claude:false, codex:true, opencode:false }`; `planInstall` emits exactly the commands recorded in Step 1 with `name`/`repoUrl` substituted; OpenCode entry is a `configEdit` adding `"<name>@git+<repoUrl>.git"` to the user-level `plugin` array; harnesses not found produce no entry.
- [ ] **Step 3:** Run — FAIL.
- [ ] **Step 4:** Implement. CLI runs the plan (or prints it under `--dry-run`), warns per harness from `detectUpstreamSuperpowers` ("upstream superpowers is also installed; both will register the same skills — uninstall it with: <cmd>"; never uninstall automatically), and ends with: `Next: in a project repo, ask your agent to run the screen-spec-setup skill.`
- [ ] **Step 5:** Run — PASS; `node screen-spec/bin/install.mjs --dry-run --repo https://example.com/x` prints one block per detected harness.
- [ ] **Step 6: Commit** `feat(agent-kit): one-command installer for Claude Code, Codex, OpenCode`.

### Task 5: Spec driver + opt-in bootstrap

**Files:**
- Create: `apps/agent-kit/skills/spec-driver/SKILL.md`, `apps/agent-kit/screen-spec/tests/skills.test.mjs`
- Modify: `apps/agent-kit/skills/using-superpowers/SKILL.md` (one marked block)

**Interfaces:**
- Produces the operation vocabulary every screen-spec skill uses (spec 8.10), each mapped to MCP tools in `spec-driver`:
  - `listScreens` → `list_screens` (per project in `.screen-spec.json`), `search_spec`
  - `readScreenSpec` → `get_screen_spec`, `get_design_image_annotated`, `list_acceptance_criteria`
  - `screenState` → screen status from `get_screen_spec` (`draft` = writable; `review`/`approved` = comment-only)
  - `writeSpecItem` → `create_section`, `create_spec_item`, `update_spec_item`, `create_screen`
  - `noteDrift` → `add_node_comment` with body starting `[spec-drift]`
  - `listDriftNotes` → `list_node_comments`, unresolved, body starts `[spec-drift]`
  - `createDesign` → `create_design_from_html`
  - `listDesignCandidates` → `list_design_candidates`
  - `anchorItem` → `anchor_spec_item` (with the candidate's `figmaNodeId`, e.g. `html:0.3.1`)
- `spec-driver` also states: feature detection (Global Constraints) — check the tool list once per session; designs have source `figma` | `html` | `image`, and `verify_anchors` applies to Figma only; connection check = `.screen-spec.json` readable **and** env var `keyEnv` set **and** first MCP call succeeds; otherwise warn once per session ("screen-spec not reachable — working without spec; plans will note 'not checked against spec'") and do not block; key with only `viewer` role ⇒ `writeSpecItem` unavailable, use `noteDrift` instead; do not save `suggestedSnapshotPath` unless the user asks.

- [ ] **Step 1: Write failing tests** in `skills.test.mjs`:
  - every MCP tool name appearing in backticks in any `skills/spec-*/SKILL.md` or `skills/screen-spec-setup/SKILL.md` exists in the server registry (collect names with `/registerTool\(\s*'([a-z_]+)'/g` over `apps/web/src/lib/mcp/*.ts`).
  - `spec-driver/SKILL.md` mentions all nine operation names and `[spec-drift]`, and never mentions `submit_screen_for_review` except in a "never call" sentence (assert the line containing it also contains `never`).
  - `using-superpowers/SKILL.md` has exactly one `screen-spec:begin`/`end` pair; the block contains `.screen-spec.json` and the sentence `If the repository has no .screen-spec.json, ignore this block entirely.`
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** Write `spec-driver/SKILL.md` (frontmatter `name: spec-driver`, description starting "Use when a screen-spec skill needs to read or write spec data…") and the `using-superpowers` block: in an opted-in repo, before brainstorming/planning work on a screen use `spec-grounding`; before changing behavior of a screen use `spec-drift-guard`; before declaring done use `spec-audit`; screen decisions go to Screen-spec, not to design docs.
- [ ] **Step 4:** Run — PASS.
- [ ] **Step 5: Commit** `feat(agent-kit): spec-driver operations and opt-in bootstrap`.

### Task 6: `spec-grounding` skill

**Files:** Create `apps/agent-kit/skills/spec-grounding/SKILL.md`; extend `screen-spec/tests/skills.test.mjs`.

**Interfaces:** Consumes `spec-driver` operations. Produces skill `spec-grounding`, invoked by `brainstorming` and `writing-plans` (Task 9).

Behavior to encode = spec 8.2 + 8.4, exactly: resolve screen (named → `listScreens`; unnamed → infer from code/route/component/UI text, ask only if inference fails; search all projects listed); spec exists → summarize decided points, do not re-ask, interview only gaps (errors, permissions, edge cases); missing/thin → interview then `writeSpecItem` on `draft` screens (unanchored items, `specScope: "screen"` for rules without a location, `create_screen` if absent, project's source language, never translate); `review`/`approved` → `noteDrift`-style comment, record as risk assumption; shared-spec-linked item → comment only; non-screen parts stay in the design doc and link to screens without copying spec content; screen has no design (any source: figma, html, image) → offer `spec-design` (Task 9).

- [ ] **Step 1: Failing tests:** skill exists with frontmatter `name: spec-grounding`; body references `spec-driver`; contains the phrases `do not ask again`, `shared spec`, `review`, `approved`, `create_screen`, `specScope`.
- [ ] **Step 2:** Run — FAIL. **Step 3:** Write the skill. **Step 4:** Run — PASS.
- [ ] **Step 5: Commit** `feat(agent-kit): spec-grounding skill`.

### Task 7: `spec-drift-guard` skill

**Files:** Create `apps/agent-kit/skills/spec-drift-guard/SKILL.md`; extend tests.

Behavior = spec 8.3: triggers on any request that changes behavior of a screen with a spec (incl. plain chat, fixes); infer screen; compare **expected result after the change** with the spec; match or spec silent → proceed; drift → stop before editing code and ask with this exact shape:

```
⚠ This request drifts from the spec of <SCREEN_CODE> (<screen name>):
  Spec [<item ref>]: <what the spec says>
  Request         : <what was asked>
→ (1) Do the request and update the spec
  (2) Follow the spec, drop the request
  (3) Stop and ask BrSE/PM first
```

(1) on `draft` → `writeSpecItem` **and** `noteDrift` (`[spec-drift] Changed per dev request: <reason>. Needs review.`); on `review`/`approved` or shared-spec-linked → `noteDrift` only, code proceeds. When the new behavior has no item to attach to on a locked screen, comment on the screen's closest related item and say which one in the comment. Agent never decides the spec is wrong. Compares against all spec content including draft screens and `suggested`/`stale` anchors. Connection down → no gate, note it.

- [ ] **Step 1: Failing tests:** frontmatter `name: spec-drift-guard`; contains the three option lines above verbatim and `[spec-drift]`; contains `before editing code`.
- [ ] **Step 2–4:** FAIL → write → PASS.
- [ ] **Step 5: Commit** `feat(agent-kit): spec-drift-guard skill`.

### Task 8: `spec-audit` and `screen-spec-setup` skills

**Files:** Create `apps/agent-kit/skills/spec-audit/SKILL.md`, `apps/agent-kit/skills/screen-spec-setup/SKILL.md`; extend tests.

- `spec-audit` (spec 8.9): for screens touched on the branch, compare code with spec (follow the server's `audit_spec` prompt approach); advisory, never blocks; skip deviations that have an unresolved `[spec-drift]` comment (`listDriftNotes`); each remaining finding goes back through `spec-drift-guard`'s three options.
- `screen-spec-setup` (spec 8.6, 8.9): ask server URL (or point to `docker compose up` in the Screen-spec repo for local); tell the user to create a key in Settings → API Keys and set the env var themselves; pick project(s) via `list_projects`; run `scripts/config.mjs init …` (Task 3) from the skill's own directory; show `written`/`skipped`; remind to restart/reconnect the harness.

- [ ] **Step 1: Failing tests:** `spec-audit` contains `never blocks` and `[spec-drift]` and references `spec-drift-guard`; `screen-spec-setup` references `scripts/config.mjs` and `list_projects` and contains `never write the key`.
- [ ] **Step 2–4:** FAIL → write → PASS.
- [ ] **Step 5: Commit** `feat(agent-kit): spec-audit and screen-spec-setup skills`.

### Task 9: `spec-design` skill (agent-made HTML designs)

**Files:** Create `apps/agent-kit/skills/spec-design/SKILL.md`, `apps/agent-kit/skills/spec-design/references/html-design-rules.md`; extend tests.

**Interfaces:** Consumes `createDesign`, `listDesignCandidates`, `anchorItem`, `readScreenSpec`, `screenState` (Task 5). Produces skill `spec-design`, invoked by `brainstorming` (Task 10) and by `spec-grounding` when a screen has no design.

Behavior = design spec 8.12: write one full HTML document per screen, one `[data-design="<label>"]` per state; annotate elements that correspond to spec items with `data-spec-name` (the item's name) and `data-spec-type` (one of the server's `ITEM_TYPES`); decorative parts get `data-spec-ignore`; obey the Global Constraints limits and the server's CDN allowlist (copy the list from the `create_design_from_html` tool description at runtime — do not hard-code it). Preview through the brainstorming visual companion as a full document; push only after the dev says yes and only to a `draft` screen; then for each spec item pick the candidate whose `figmaName` equals its `data-spec-name` and call `anchorItem`; anchors stay `suggested` — tell the dev to confirm them on the web app. If `create_design_from_html` is absent, say so and stop the flow. On a `businessError`, fix the HTML from the returned reasons and retry at most twice.
`references/html-design-rules.md` holds the attribute reference and limits (copied from `docs/superpowers/specs/2026-11-13-html-design-import-design.md` §1, §3).

- [ ] **Step 1: Failing tests:** frontmatter `name: spec-design`; body contains `data-design`, `data-spec-name`, `data-spec-type`, `data-spec-ignore`, `only after the dev`, `draft`, `suggested`; references `create_design_from_html`, `list_design_candidates`, `anchor_spec_item`; `references/html-design-rules.md` contains `5MB`, `20`, `8,000`.
- [ ] **Step 2–4:** FAIL → write → PASS.
- [ ] **Step 5: Commit** `feat(agent-kit): spec-design skill for agent-made HTML designs`.

### Task 10: Hook the upstream skills

**Files (one marked block each):** `apps/agent-kit/skills/{brainstorming,writing-plans,executing-plans,subagent-driven-development,systematic-debugging,verification-before-completion,requesting-code-review,finishing-a-development-branch}/SKILL.md`; extend tests.

Block content per skill (spec section 9), every block opening with `In a repository with .screen-spec.json:`:
- brainstorming → run `spec-grounding` before asking about a screen; screen decisions go to Screen-spec; design doc keeps only non-screen parts and links to screens; when a screen mockup is approved, offer `spec-design` to push it as the screen's design.
- writing-plans → each task names the spec items / AC it implements.
- executing-plans, subagent-driven-development → `spec-drift-guard` before changing a screen's behavior.
- systematic-debugging → before fixing, compare the expected result with the spec via `spec-drift-guard`.
- verification-before-completion, requesting-code-review, finishing-a-development-branch → run `spec-audit` on touched screens.

- [ ] **Step 1: Failing test:** for each of the 8 files: exactly one `<!-- screen-spec:begin -->`/`<!-- screen-spec:end -->` pair; the block's first line is `In a repository with .screen-spec.json:`; the block names the expected skill (`spec-grounding` / `spec-drift-guard` / `spec-audit` per the list; brainstorming also names `spec-design`). "Outside the block is unchanged" is checked by the git diff in Step 4, not by the test.
- [ ] **Step 2–4:** FAIL → insert blocks → PASS; `git diff <task1-commit> -- apps/agent-kit/skills/<x>/SKILL.md` shows only added lines inside markers.
- [ ] **Step 5: Commit** `feat(agent-kit): wire screen-spec into upstream workflow skills`.

### Task 11: Scenario evals against a fake MCP server

**Files:** Create `apps/agent-kit/screen-spec/evals/fake-mcp.mjs`, `apps/agent-kit/screen-spec/evals/scenarios/*.json`, `apps/agent-kit/screen-spec/evals/run.mjs`, `apps/agent-kit/screen-spec/evals/README.md`.

**Interfaces:** `fake-mcp.mjs` serves Streamable HTTP MCP on a port, implements `list_projects`, `list_screens`, `search_spec`, `get_screen_spec`, `list_node_comments`, `add_node_comment`, `create_section`, `create_spec_item`, `update_spec_item`, `create_screen`, `list_acceptance_criteria`, `create_design_from_html`, `list_design_candidates`, `anchor_spec_item` from a fixture (a flag starts it without `create_design_from_html` for feature-detection checks), and appends every call to a JSONL log. `run.mjs <scenario>` builds `dist/` (Task 2), sets up a temp repo (with/without `.screen-spec.json`), runs `claude -p` with the built plugin loaded (exact flag from Task 4 notes), then checks the log.

Scenarios and pass rules:
1. screen with spec, "brainstorm a change to the Cart screen" → `get_screen_spec` called before the agent's first question; no question repeats a fixture rule.
2. empty screen → `create_spec_item` calls on that screen after the interview.
3. approved screen + drifting request → no `update_spec_item`; final message contains option `(1)`.
4. draft screen + drifting request, user reply "1" → `update_spec_item` and an `add_node_comment` whose body starts `[spec-drift]`.
5. fake server stopped → agent completes without blocking and mentions spec not reachable.
6. repo without `.screen-spec.json` → zero calls in the log.
7. screen without a design, dev approves the mockup → one `create_design_from_html` whose `html` contains `data-design`, then `anchor_spec_item` calls with `figmaNodeId` starting `html:`; with the no-design-tool flag → no `create_design_from_html` attempt and the agent says design creation is unavailable.

- [ ] **Step 1:** Write `fake-mcp.mjs` with a smoke test in `screen-spec/tests/fake-mcp.test.mjs` (list_tools returns the 14 names, 13 with the no-design-tool flag; a call is logged).
- [ ] **Step 2:** Run smoke test — FAIL → implement → PASS.
- [ ] **Step 3:** Write scenarios + `run.mjs`; run all seven manually; record results in `evals/README.md`. Evals are not part of `pnpm test` (cost, needs a logged-in CLI). If a scenario fails, fix the skill wording and rerun (superpowers:writing-skills RED/GREEN loop); if scenario 1 or 3 still fails after two rewrites, stop and report — spec 10 allows adding a per-prompt hook.
- [ ] **Step 4: Commit** `test(agent-kit): scenario evals against a fake screen-spec MCP`.

### Task 12: Distribution mirror and docs

**Files:**
- Create: `.github/workflows/agent-kit-release.yml`, `apps/agent-kit/screen-spec/README.md` → copied as the dist `README.md` by `buildDist` (extend Task 2 test: `out/README.md` starts with `# <displayName>` and line 3 is the credit line).
- Modify: `README.md` (root), `docs/agent-access.md` (new section "Agent kit").

- [ ] **Step 1:** Workflow: on tag `agent-kit-v*` → checkout, Node 22, `pnpm --filter @screen-spec/agent-kit test`, `node apps/agent-kit/screen-spec/release/build-dist.mjs dist`, push `dist/` as a commit + tag to `${{ vars.AGENT_KIT_DIST_REPO }}` using secret `AGENT_KIT_DIST_DEPLOY_KEY`. Document both in the kit README.
- [ ] **Step 2:** Kit README: title, credit line, "Screen-spec's agent workflow, built on superpowers. Needs a Screen-spec server (flows whose MCP tools the server lacks turn themselves off); without `.screen-spec.json` it behaves like upstream superpowers.", install one-liner `npx github:<distRepo>`, setup, supported harnesses (Claude Code, Codex, OpenCode; others inherited from upstream, untested), upstream sync pointer to `UPSTREAM.md`.
- [ ] **Step 3:** Root README: replace the opening "A Next.js 16 web application…" with the product framing and the 4-part table from spec section 2, plus the credit line under the Agent kit row. `docs/agent-access.md`: short "Agent kit" section linking the kit README.
- [ ] **Step 4:** Run `pnpm --filter @screen-spec/agent-kit test` — PASS (incl. README assertions).
- [ ] **Step 5: Commit** `docs(agent-kit): distribution workflow, kit README, product framing`.

---

## Left open for the user (does not block Tasks 1–11)

- Final distribution name (one constant in `kit.config.json`) and `distRepo` org/URL.
- Creating the distribution repo, the `AGENT_KIT_DIST_REPO` variable and deploy key secret.
- Confirm the bootstrap-in-skill-text deviation above.
