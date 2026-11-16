# Rename Screen-spec → Canonspec Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One product name, Canonspec, across code, config, infra, docs and UI, with logo B and the new README tagline.

**Architecture:** A regression test lists every surviving old name (outside an allowlist) and goes red first. Each task then renames one layer with a scoped, table-driven replace script (never a blind repo-wide `sed`), reviews the diff for domain "screen" words that must survive, and proves the layer still works with that layer's own suites. The last task turns the guard green.

**Tech Stack:** pnpm monorepo (Next 16 web, Vite viewer, Node CLI `.mjs`, Figma plugin, agent-kit = superpowers fork), Vitest, Playwright, `node --test`.

**Spec:** `docs/superpowers/specs/2026-11-16-rename-to-canonspec-design.md`

## Global Constraints

- Rename only the **product name**: `screen-spec`, `Screen-spec`, `Screen-Spec`, `Screen Spec`, `screenspec`, `SCREEN_SPEC`, `sspec`, `X-Frame-Spec`, `x-frame-spec`, "Interactive Screen-Spec Tool", "Screen Spec Tool".
- Never rename the domain "screen": Prisma models `Screen*`, routes `/screens`, components (`ScreenList`, `ScreenTabs`…), i18n strings about screens, MCP tool names with underscores (`diff_screen_spec`, `*_screen*`), the file `apps/web/tests/mcp/diff-screen-spec.test.ts` (named after that tool), the phrase "screen spec(s)" in lowercase prose.
- Kit MCP registration name `spec-tool` stays. No compatibility layer for old names (nothing is published).
- History is not rewritten: `docs/superpowers/specs/*`, `docs/superpowers/plans/*` (other than this plan), recorded eval results (`apps/agent-kit/*/evals/experiments/*/results*.jsonl`, `verdicts.jsonl`, `TRIAL.md`).
- New names (from the spec's table): display **Canonspec**; npm `canonspec`; bins `canonspec`, `cspec` (`bin/canonspec.mjs`); workspace `@canonspec/{shared,viewer,renderer,figma-plugin,agent-kit}`; root `canonspec-monorepo`; env `CANONSPEC_*`; data dir `~/.canonspec`; MCP `initialize` name `canonspec`; `.canonspec.json`; `apps/agent-kit/canonspec/`; skills `canonspec-setup`, `canonspec-server`; markers `canonspec:begin`/`canonspec:end`; mirror `Phucnguyen113/canonspec-agent`; repo `github.com/Phucnguyen113/canonspec`; storage keys `canonspec-theme`, `canonspec-sidebar`; Postgres user/password/db `canonspec` (`canonspec_unit_test`, `canonspec_test`); `admin@canonspec.dev`; base path example `/canonspec`; Figma manifest id `canonspec-sync-dev`; other prefixes `canonspec-*`.
- Unit and MCP suites share Postgres: never run them at the same time. Pre-existing unit failure: `usage registry stays in sync` (registry-drift). The user's own `next dev` runs in another worktree; MCP tests start their own server on 3411 in this directory.

## Review Focus

1. **Domain word caught by the replace:** a "screen spec" that means "the spec of a screen" turned into "canonspec" (tool names, prose, i18n). → every task's diff-review step; guard test does not catch over-renaming, so the step greps the diff for `canonspec` next to `screen` words.
2. **Env var renamed on one side only:** CLI sets `CANONSPEC_*` for the web standalone server; a missed reader silently falls back to defaults. → Task 3 renames all env vars in one pass and its test asserts no `SCREEN_SPEC_` reader remains in `apps/`.
3. **Test databases:** suites connect as `canonspec`; the local Docker Postgres only has role `screenspec`. → Task 3 Step 1 adds the role before any suite runs.
4. **User-facing strings:** CLI `--help`, MCP `initialize` server name, OG image text, page title. → Task 3 CLI help test, Task 4 MCP name assertion.
5. **Links:** README and package `repository`/`homepage` fields point at `github.com/Phucnguyen113/canonspec` and the mirror `canonspec-agent`. → Task 8 guard + a grep step.

---

### Task 1: Guard test for the old product name

**Files:**
- Create: `apps/web/tests/unit/product-name.test.ts`

**Interfaces:**
- Produces: `OLD_NAME_PATTERNS: RegExp[]` and `ALLOWLIST: string[]` (repo-relative path prefixes or globs) exported from the test file for reuse by later tasks' scoped greps.

- [ ] **Step 1: Write the test.** Walk the repo root (`path.resolve(__dirname, '../../../..')`) with `git ls-files` (tracked files only, so `node_modules`, `.next`, `dist`, `.superpowers` drop out by themselves), skip binaries, skip `ALLOWLIST`:
  - `docs/superpowers/specs/`, `docs/superpowers/plans/` (history, and this plan names the old names on purpose)
  - `apps/agent-kit/*/evals/experiments/**/results*.jsonl`, `**/verdicts.jsonl`, `**/TRIAL.md`
  - `apps/web/tests/unit/product-name.test.ts` itself
  Patterns (`OLD_NAME_PATTERNS`): `/screen-spec/i`, `/screenspec/i`, `/SCREEN_SPEC/`, `/\bsspec\b/`, `/x-frame-spec/i`, `/\bScreen Spec\b/` (case-sensitive: lowercase "screen spec" prose is domain). Exclusion for the domain file name: ignore matches of `diff-screen-spec.test` (the file path itself, referenced from configs).
  Assertion: `expect(hits).toEqual([])` where each hit is `path:line: text`, so the failure lists exactly what is left.
- [ ] **Step 2: Run it.** `cd apps/web && pnpm exec vitest run tests/unit/product-name.test.ts` → FAIL listing hits in every area (hundreds).
- [ ] **Step 3: Commit** `test: guard against the old product name (red until the rename lands)`.

### Task 2: Package identifiers and file names

**Files:** every `package.json`; all imports of `@screen-spec/*`; `pnpm-workspace.yaml`; Next/Vite/TS configs that list workspace packages; `apps/cli/bin/screen-spec.mjs` → `apps/cli/bin/canonspec.mjs`; `pnpm-lock.yaml` (regenerated).

**Interfaces:**
- Produces: package names from Global Constraints; CLI `bin: { canonspec: 'bin/canonspec.mjs', cspec: 'bin/canonspec.mjs' }`; root `name: 'canonspec-monorepo'`.

- [ ] **Step 1: Scratch replace script** (scratchpad, not committed): `rename.mjs <rules> <paths…>` applies an ordered list of literal or regex replacements to tracked text files under the given paths and prints a per-file count. Rules for this task, in order: `@screen-spec/` → `@canonspec/`; `"interactive-screen-spec"` → `"canonspec-monorepo"`; in `apps/cli/package.json` the package name and bins.
- [ ] **Step 2: Apply**, `git mv apps/cli/bin/screen-spec.mjs apps/cli/bin/canonspec.mjs` and fix references to that path, then `pnpm install` (lockfile regenerates).
- [ ] **Step 3: Verify:** `pnpm run typecheck` OK; `pnpm --filter @canonspec/viewer build` and `test` pass; `pnpm --filter web exec next build` OK; `grep -rn "@screen-spec/" --exclude-dir=node_modules apps packages` → nothing.
- [ ] **Step 4: Commit** `refactor: workspace packages and CLI package are named canonspec`.

### Task 3: Runtime identifiers — env vars, data dir, databases, prefixes

**Files:** `apps/cli/**` (`lib/paths.mjs`, `lib/db-url.mjs`, `lib/postgres.mjs`, `lib/shortcuts.mjs`, `lib/commands.mjs`, help text, scripts, tests), `apps/web/**` readers of `SCREEN_SPEC_*`, `docker-compose.yml`, `docker-compose-prod.yml`, `apps/web/.env.example`, `apps/web/tests/unit/support/db.ts`, `apps/web/tests/unit/global-setup.ts`, `apps/web/tests/mcp/fixtures.ts`, `.github/workflows/*.yml`, `apps/renderer/**`, `apps/web/src/lib/instance-backup/**`, `apps/web/scripts/**`.

**Interfaces:**
- Consumes: package names from Task 2.
- Produces: `CANONSPEC_HOME` (default `~/.canonspec`), `CANONSPEC_LOCAL`, `CANONSPEC_UI_TOKEN`, `CANONSPEC_SKIP_BROWSER`, `CANONSPEC_VIEWER_IIFE`, `CANONSPEC_STANDALONE`, `CANONSPEC_INSTALL_SPEC`, `CANONSPEC_SMOKE_RENDERER_IMAGE`, `CANONSPEC_CADDY_LEAK` (same suffixes as today); DB URLs `postgresql://canonspec:canonspec@localhost:5432/{canonspec,canonspec_unit_test,canonspec_test}`.

- [ ] **Step 1: Local DB role (additive, does not touch existing data):** `docker exec screen-spec-postgres-1 psql -U screenspec -c "CREATE ROLE canonspec LOGIN SUPERUSER PASSWORD 'canonspec'"` (skip if it exists). Ledger it; the post-merge migration finishes the move.
- [ ] **Step 2: Failing test** in `apps/cli/tests/` (existing `node --test` layout): `defaultHome()` from `lib/paths.mjs` returns `join(homedir(), '.canonspec')` when `CANONSPEC_HOME` is unset and the env value when set; `canonspec --help` output (spawn `bin/canonspec.mjs --help`) contains `canonspec` and not `screen-spec`/`sspec`. Plus in `product-name.test.ts`-style scope: `grep -rn "SCREEN_SPEC_" apps` returns nothing. Run → FAIL.
- [ ] **Step 3: Apply the replace** over the files above with rules: `SCREEN_SPEC_` → `CANONSPEC_`; `.screen-spec` → `.canonspec`; `screenspec_unit_test` → `canonspec_unit_test`; `screenspec_test` → `canonspec_test`; `screenspec` → `canonspec`; `screen-spec-` → `canonspec-`; `/screen-spec` (base path examples) → `/canonspec`; `\bsspec\b` → `cspec`; remaining `screen-spec` → `canonspec`. Remove `LEGACY_PASSWORD` and its fallback branch from `apps/cli/lib/postgres.mjs` (and its test cases), since no install uses it.
- [ ] **Step 4: Review the diff** for over-renaming (Review Focus 1): `git diff | grep '^+' | grep -i canonspec | grep -i screen` and read each line.
- [ ] **Step 5: Verify:** CLI tests (`pnpm --filter canonspec test`) pass; `cd apps/web && pnpm test:unit` → only registry-drift fails (its DB is now `canonspec_unit_test`); then, separately, `pnpm test:mcp` → 302 passed.
- [ ] **Step 6: Commit** `refactor: env vars, data dir and databases use the canonspec name`.

### Task 4: Web app product name

**Files:** `apps/web/messages/{en,vi,ja}.json` (`appName` and any product-name strings), `apps/web/src/lib/site-metadata.ts`, `apps/web/src/app/[locale]/opengraph-image.tsx` (subtitle becomes the tagline), `apps/web/src/lib/init-scripts.ts` (storage keys), `apps/web/src/app/api/mcp/route.ts` (`initialize` name), `apps/web/src/lib/mcp/prompts.ts` (X-Frame-Spec), `apps/web/src/proxy.ts`, export HTML titles in `apps/web/src/lib/export/**`, remaining `apps/web/**` and `packages/**` hits.

**Interfaces:**
- Produces: `THEME_STORAGE_KEY = 'canonspec-theme'`, `SIDEBAR_STORAGE_KEY = 'canonspec-sidebar'`; MCP `serverInfo.name === 'canonspec'`; `appName: "Canonspec"` in all three locales; OG subtitle "The living spec of your product, pinned to its screens".

- [ ] **Step 1: Failing tests:** in the MCP suite's endpoint test (`apps/web/tests/mcp/mcp-endpoint.test.ts`) assert the `initialize` result's `serverInfo.name` is `canonspec`; in a unit test assert `THEME_STORAGE_KEY === 'canonspec-theme'` and every locale's `Nav.appName === 'Canonspec'`. Run → FAIL.
- [ ] **Step 2: Apply** the replace over `apps/web` and `packages` (rules: `x-frame-spec-agent-access` → `canonspec`; `X-Frame-Spec` → `Canonspec`; `Interactive Screen-Spec Tool` / `Screen Spec Tool` → `Canonspec`; `Screen Spec` / `Screen-spec` / `Screen-Spec` → `Canonspec`; `screen-spec` → `canonspec`), then hand-edit the OG subtitle and `SITE_DESCRIPTION` to the tagline.
- [ ] **Step 3: Review the diff** for domain words (Review Focus 1), especially i18n strings and MCP tool descriptions.
- [ ] **Step 4: Verify:** unit (`pnpm test:unit`, registry-drift only), MCP (`pnpm test:mcp`, all pass), export Playwright (`pnpm --filter web test`), viewer tests.
- [ ] **Step 5: Commit** `feat(web): the app calls itself Canonspec`.

### Task 5: Agent kit

**Files:** `git mv apps/agent-kit/screen-spec apps/agent-kit/canonspec`; `git mv apps/agent-kit/skills/screen-spec-setup …/canonspec-setup`, `…/screen-spec-server …/canonspec-server`; all kit files (`skills/**`, `hooks/**`, `canonspec/**` except recorded eval results, `AGENTS.md`, `GEMINI.md`, `gemini-extension.json`, `README.md`, `package.json`); `canonspec/kit.config.json` (`name: "canonspec-agent"`, `distRepo: "https://github.com/Phucnguyen113/canonspec-agent"`); `.github/workflows/agent-kit-release.yml`.

**Interfaces:**
- Consumes: Task 2 package name `@canonspec/agent-kit`.
- Produces: opt-in file `.canonspec.json`; markers `canonspec:begin` / `canonspec:end`; skills `canonspec-setup`, `canonspec-server`; MCP registration `SERVER_NAME = 'spec-tool'` unchanged.

- [ ] **Step 1: Failing test** in the kit's `node --test` suite: the setup script writes `.canonspec.json` and wraps its block in `canonspec:begin`/`canonspec:end`; `SERVER_NAME` is still `'spec-tool'`. Run `pnpm --filter @canonspec/agent-kit test` → FAIL.
- [ ] **Step 2: Apply** the moves and the replace (rules: `screen-spec-agent` → `canonspec-agent`; `screen-spec:begin`/`end` → `canonspec:…`; `.screen-spec.json` → `.canonspec.json`; `screen-spec-setup`/`-server`/`-team`/`-backups` → `canonspec-…`; `Screen-spec`/`Screen Spec` → `Canonspec`; `screen-spec` → `canonspec`), skipping recorded eval results. Keep every "superpowers" credit and upstream reference untouched.
- [ ] **Step 3: Review the diff:** skill bodies change only in names, never in instructions (spec: no kit behaviour change).
- [ ] **Step 4: Verify:** kit tests pass; `node -p "require('./apps/agent-kit/canonspec/kit.config.json').distRepo"` prints the new mirror URL.
- [ ] **Step 5: Commit** `refactor(agent-kit): the kit is canonspec-agent`.

### Task 6: Figma plugin

**Files:** `apps/figma-plugin/manifest.template.json` (`name: "Canonspec"`, id `canonspec-sync-dev`), `apps/figma-plugin/src/**` UI strings ("Connect to Canonspec"), `apps/figma-plugin/README.md`, its tests and scripts.

- [ ] **Step 1: Failing test** in the plugin's test suite: the manifest template's `name` is `Canonspec` and its dev id is `canonspec-sync-dev`. Run → FAIL.
- [ ] **Step 2: Apply** the replace (rules as Task 4 plus `x-frame-spec-sync-dev` → `canonspec-sync-dev`).
- [ ] **Step 3: Verify:** `pnpm --filter @canonspec/figma-plugin test` and its build pass.
- [ ] **Step 4: Commit** `refactor(figma-plugin): the plugin is Canonspec`.

### Task 7: Logo B

**Files:**
- Create: `apps/web/src/components/brand-mark.tsx`
- Modify: `apps/web/src/app/icon.svg`, `apps/web/src/app/[locale]/opengraph-image.tsx`, `apps/web/src/components/app-sidebar.tsx`, `apps/web/src/app/[locale]/signin/page.tsx` (both variants), `docs/images/readme/logo.svg`
- Test: `apps/web/tests/unit/brand-mark.test.ts`

**Interfaces:**
- Produces: `BRAND_GLYPH` (exported from `brand-mark.tsx`): `{ frame: { x: 4, y: 6, width: 24, height: 20, rx: 4, strokeWidth: 2.4 }, slashes: [[11.5, 21, 14.5, 12], [17.5, 21, 20.5, 12]], slashWidth: 2.6 }` on a 32×32 grid; `BrandMark({ className }: { className?: string })` renders the bare glyph in `currentColor`.
- Tile form (icon.svg, OG, README): background `#10b981`, corner radius 7 on 32, glyph `#022c22` scaled to ~80% and centred.

- [ ] **Step 1: Failing test:** `icon.svg` and `docs/images/readme/logo.svg` contain the frame rect and both slash lines with `BRAND_GLYPH`'s coordinates (after the tile transform for the tile files, compare the inner `<g>`'s untransformed coordinates), and neither contains `#4f46e5`. Run → FAIL.
- [ ] **Step 2: Implement** `BrandMark`; draw the tile SVGs (glyph inside `<g transform="translate(3.2 3.2) scale(0.8)">`); use `BrandMark` in the sidebar and sign-in; draw the same tile in the OG image JSX.
- [ ] **Step 3: Verify:** test passes; typecheck; screenshot sidebar + sign-in + `/icon.svg` in dark and light from a dev server (temp worktree or port 3412) and look at them at 16px and 32px.
- [ ] **Step 4: Commit** `feat(brand): logo B — a screen with // inside`.

### Task 8: Docs, README, guard green

**Files:** `README.md`, `README.vi.md`, `CONTEXT.md`, `docs/*.md` (except `docs/superpowers/`), `docs/adr/*`, `.gitignore`, anything the guard still lists.

- [ ] **Step 1: README (both):** title Canonspec, logo B (`docs/images/readme/logo.svg`), tagline under the title — en: "The living spec of your product, pinned to its screens, readable by your team and your coding agent." vi: "Bản spec sống của sản phẩm, ghim lên từng màn hình, đọc được bởi cả team lẫn coding agent của bạn." Badges `color=10b981` / `-10b981`. Install and run commands use `canonspec` / `cspec`. Links to `github.com/Phucnguyen113/canonspec` and `canonspec-agent`. The old screenshots stay (spec: re-shoot later).
- [ ] **Step 2: Apply** the replace to the remaining docs; hand-review prose so "Screen-spec" sentences still read naturally as "Canonspec".
- [ ] **Step 3: Run the guard:** `pnpm exec vitest run tests/unit/product-name.test.ts` → PASS. Fix any remaining hit at its source (or extend the allowlist only for history files the spec names).
- [ ] **Step 4: Full verification:** typecheck; unit (registry-drift only); MCP (all); export Playwright; viewer; CLI; kit; figma-plugin; `next build`. Grep `github.com/Phucnguyen113/` → only `canonspec` and `canonspec-agent`.
- [ ] **Step 5: Commit** `docs: Canonspec README, tagline and docs`.

## After merge (user's machine, run with the user's go-ahead)

1. Docker Postgres: `ALTER DATABASE screenspec RENAME TO canonspec; ALTER DATABASE canonspec OWNER TO canonspec;` (no connections open — stop the user's dev servers first), then drop old test DBs `screenspec_unit_test` / `screenspec_test` (tests recreate theirs under new names), `REASSIGN OWNED BY screenspec TO canonspec; DROP ROLE screenspec;` once no worktree's `.env` still uses it.
2. Update `DATABASE_URL` in `apps/web/.env` of the main checkout and any active worktree.
3. Remove the test CLI install: stop it if running, `rm -rf ~/.screen-spec ~/.local/bin/screen-spec ~/.local/bin/sspec`.
4. Start the app and check the projects are all there.
5. Tell the user: renaming the repo folder on disk creates a new empty Docker volume — copy the volume first if they do.
