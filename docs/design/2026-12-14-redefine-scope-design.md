# Redefine scope: spec management, no coding workflow

Date: 2026-12-14 · Branch: `phucrr/redefine-scope` (from local master `b57e7cbd`)

## 1. Intent

Canonspec becomes a **spec management tool**: people write, review and approve screen specs in
the web app, and an LLM agent helps them work on the spec faster (import a spec, write and
anchor items, designs, Q&A, change requests, QA checklists) through the MCP tools, the CLI and a
set of skills. Whether it runs on one machine (`canonspec` CLI, local server) or as a shared
server for a team (`canonspec serve`, or the Docker deploy from source) is the user's choice.

What goes away is the **coding workflow**: the skills and hooks that sit inside a coding agent's
process (read the spec before planning, guard before editing code, check code against the spec
before review, superpowers addenda, the Stop hook that asks for a spec update, session-start
context). Benchmarks showed agents code equally well with or without them; the value is the
human-approved spec itself.

Follow-up project, designed separately after this one lands: a CLI command that loads a folder
of `.md` + `.html` files into the local server for review.

## 2. Goals, non-goals, anti-goals

Goals
- Remove every coding-workflow piece of `canonspec-kit` (list in §4.2).
- Keep every MCP tool, the CLI (local and team), the web app, the Docker deploy, the Figma
  plugin and the renderer working as today.
- Keep the spec-work skills, shipped from the main `canonspec` repository:
  - Claude Code and Codex through a plugin marketplace declared in this repo.
  - OpenCode and other agents through a new `canonspec skills install` CLI command.
- Archive the old design history (`docs/superpowers/`) and, at the very end, the separate
  `canonspec-kit` distribution repo.

Non-goals
- No new skill (a "review/audit the spec content" skill is a possible later item).
- No change to MCP tool behaviour, the database or the web UI.
- No push, publish or release as part of this work.

Anti-goals (a failure even if it "works")
- An MCP tool, a CLI command other than the ones listed in §4.3, or a web feature disappears or
  breaks.
- A kept skill still tells the agent to use a removed skill, hook or plugin.
- A user on Claude Code, Codex or OpenCode has no documented way to install the skills.

## 3. Constraints

- The kit's history must stay recoverable: tag `archive/kit-final` at `b57e7cbd` before deleting.
- The main repo is a pnpm monorepo, so OpenCode cannot install a plugin from it (OpenCode only
  installs a package with `package.json` at its root). Hence the CLI copy command.
- Master is 190 commits ahead of `origin/master` and unpushed, and the `canonspec` repo is
  private today. The new install line (`/plugin marketplace add Phucnguyen113/canonspec`) only
  works after a push and once the repo is public; the user will make it public at push time.
- Outward-facing steps (archiving the GitHub repo, deleting a remote branch, removing repo
  secrets) need the user's go at the time they are done.

## 4. Decisions

### 4.1 Kept (unchanged unless named)

| Area | Kept |
|---|---|
| Server | All ~80 MCP tools (read, write, anchor, design HTML, AC, flows, Q&A, CR, checklist, Excel, history/diff, sync, reopen/approve, `allowAgentReopen`) |
| CLI | `init`, `mcp`, `start/stop/status/ui/logs`, `project`, `backup/restore`, `serve`, `sync`, `tools`, `call`, `brief` (without `--quiet`), `checklist`, `excel`, `qa-import`, `test-import`, `upgrade`, `version`; the `canonspec-sync` npm package (minus `agents-md`) |
| Deploy | `docker-compose.yml`, `docker-compose-prod.yml`, `docs/deployment.md`, from-source run |
| Apps | web, figma-plugin, renderer, packages/shared, packages/viewer |
| Skills | `spec` (write, import/adopt, HTML design, anchor), `change-request`, `client-qa`, `test-cases`, `test-run`, `test-results`, `setup` |

### 4.2 Removed

From `apps/canonspec-kit/`:
- Plugin `canonspec-dev` entirely: skills `spec-grounding`, `spec-drift-guard`, `spec-audit`;
  9 superpowers addenda; hooks `spec-update-check.mjs` (Stop hook) and `skill-reminder`.
- `plugins/canonspec/addendum/` (routing) and the shared hooks: `hooks/session-start`,
  `session-brief.mjs`, `codex-session-start.mjs`, `run-hook.cmd`.
- Installer and harness docs: `canonspec/bin/install.mjs`, `canonspec/docs/harness-install.md`,
  `canonspec/lib/addendum.mjs`, `canonspec/lib/layout.mjs` (if only the installer/dist use it).
- Release: `canonspec/release/` (`build-dist.mjs`, `check-upstream.mjs`), `LICENSE.superpowers`,
  the superpowers fields of `kit.config.json`.
- Evals: `benchmark/`, `workflow/`, `lifecycle/`, `legacy/`, `experiments/`, `repos/` if only
  those use it, and every scenario whose subject is a removed skill or hook (grounding,
  drift, stop-check, silent-rule, history-question via grounding, core-only-vs-dev, etc.).
- Tests that cover only removed parts (addendum, attribution, benchmark-*, build-dist,
  check-upstream, codex-hook, hooks, install, layout, lifecycle*, opencode-plugin,
  session-brief, spec-update-check, workflow-*, eval-arms if arms are gone).

Elsewhere:
- `apps/agent-kit/` (untracked leftover `dist/`).
- `.github/workflows/canonspec-kit-release.yml`, `canonspec-kit-upstream.yml`.
- CLI: the `agents-md` command (in `canonspec` and `canonspec-sync`), `lib/agents-md.mjs` and
  its tests; the `--quiet` flag of `brief` and `QUIET_BRIEF_MS`.
- `setup` skill: the `specUpdateCheck` setting in `scripts/config.mjs` (the Stop hook's switch).
- `docs/agent-first/` (kit guide + Excalidraw flows), `docs/agent-first-results.md`.
- README / README.vi: "superpowers gives the agent a process", "For your coding agent" (kit
  install, superpowers table, skills in the kit), "Benchmark", the kit release row, the
  superpowers credit. Rewritten around the new positioning (§4.6).

### 4.3 New home for the kept skills

`apps/canonspec-kit/` is renamed **`apps/skills/`** (package `@canonspec/skills`, private):

```
apps/skills/
  plugin/                  # the one plugin, "canonspec"
    .claude-plugin/plugin.json
    .codex-plugin/plugin.json
    skills/<7 skills>/
      setup/config.json    # was kit.config.json, now { "cliVersion": "0.2.0" } inside the setup
                           # skill, so every layout (plugin, CLI copy, sync copy) finds it at
                           # <skill dir>/../setup/config.json (plan-time refinement)
  tests/                   # tests for kept skills and scripts
  evals/                   # runner, fake MCP, fixture, scenarios for kept skills
  package.json
```

Marketplace files at the repo root point at `./apps/skills/plugin`:
- `.claude-plugin/marketplace.json` (Claude Code): `/plugin marketplace add Phucnguyen113/canonspec`
  then `/plugin install canonspec@canonspec`.
- `.agents/plugins/marketplace.json` (Codex): `codex plugin marketplace add Phucnguyen113/canonspec`
  then `codex plugin add canonspec@canonspec`.

`plugin.json` homepage/repository move to `https://github.com/Phucnguyen113/canonspec`; the
description drops "standalone" / workflow wording.

### 4.4 `canonspec skills install` (new CLI command)

For OpenCode and any agent that reads skill folders. Both npm packages ship a copy of
`apps/skills/plugin/skills/` plus `config.json` (copied in at build time; added to `files`):
the full `canonspec` CLI and the small `canonspec-sync` package, because a team member on a
shared server never installs the full CLI (it carries embedded Postgres and Playwright) and
reaches the server through `npx -y canonspec-sync@<version>`. *(Builder call: one shared
module, `lib/skills-install.mjs`, importing only `node:` built-ins, like `agent.mjs`.)*

```
canonspec skills install --agent <opencode|agents> [--global] [--dir <path>]
canonspec skills remove  --agent <opencode|agents> [--global] [--dir <path>]
npx -y canonspec-sync skills install|remove …        # same command, same flags
```

- `--agent` is required. `opencode` → OpenCode's skill directory; `agents` → `.agents/skills/`
  (the cross-agent folder). Claude Code and Codex are not targets: they use the marketplace.
  *(Builder call: never write to `.claude/skills/`, even if OpenCode also reads it, so a person
  who installed the Claude plugin does not get every skill twice.)*
- Project level by default (`--dir`, default: the git root), user level with `--global`.
  Whether to commit project-level copies is the team's choice; the command prints one line
  saying the folders can be committed or git-ignored. *(Builder call.)*
- Writes a marker file in each folder it owns; overwrites or removes only folders with that
  marker, never a folder with the same name it did not write.
- Prints what it wrote. Re-running updates to the package's own version of the skills.
- The skills find `cliVersion` at `<skill dir>/../setup/config.json` in every layout: plugin,
  CLI copy, sync copy.
- Directories, checked against the agents' docs on 2026-12-14 (plural `skills`, not the
  recollected `skill`): OpenCode reads `.opencode/skills/` and `~/.config/opencode/skills/`
  (opencode.ai/docs/skills; it also reads `.agents/skills/` and `.claude/skills/`); Codex reads
  `.agents/skills/` from the working directory up to the repository root and `~/.agents/skills/`
  (developers.openai.com/codex/skills). A run on the real agents is still due.

### 4.4b Old kit installs

Nothing was released (`canonspec` and `canonspec-sync` never reached npm; the kit repo has no
known users), so there is **no migration code**. *(Builder call.)* Instead:
- The archived `canonspec-kit` README gets a short "remove the old kit" section: uninstall the
  plugins (`/plugin uninstall`, `codex plugin remove`, the OpenCode `plugin` entry), delete the
  `canonspec` entries from `~/.codex/hooks.json` and `~/.canonspec/kit/`, and delete the block
  between `<!-- canonspec:start -->` / `<!-- canonspec:end -->` in `CLAUDE.md` / `AGENTS.md`.
- The builder cleans the author's own machine the same way at the end (with the user's go).

### 4.5 Archive

- `git mv docs/superpowers docs/archive/superpowers`; update the 15 files outside it that link
  to `docs/superpowers/` (code comments, CONTEXT.md, READMEs, kept skill references).
- New design docs go in `docs/design/` (this file is the first).
- **Gate:** the `canonspec` repo is made public when master is pushed (user decision
  2026-12-14). Nothing about `canonspec-kit` is archived until `canonspec` is public and the
  marketplace install works from it.
- Last step, with the user's go: tag `archive/kit-final` is pushed; the `canonspec-kit` GitHub
  repo gets a README notice pointing at the new install lines, then is archived; remote branch
  `phucrr/feat.canonspec-kit` is deleted; secret `CANONSPEC_KIT_DIST_DEPLOY_KEY` and variable
  `CANONSPEC_KIT_DIST_REPO` are removed.

### 4.6 Wording in kept skills and docs

- `spec/operations.md` exists for `canonspec-dev`: delete it, or fold anything another kept skill
  uses into `spec/reference.md`.
- `change-request/SKILL.md`: drop "canonspec-dev's spec-drift-guard" from its callers.
- Comments in `apps/web` (`server-instructions.ts`, `api/mcp/route.ts`, `project-brief.ts`,
  `usage/registry.ts`, `project-tools.ts`) say "the kit's skills / the kit's session start":
  reword to "the Canonspec skills" and drop session-start mentions.
- README positioning: Canonspec keeps screen specs (items pinned to the design, rules, AC,
  history, approval) in one place; an agent works on the spec through MCP/CLI and the skills;
  run it locally or as a shared server.

## 5. Approaches considered (distribution of the kept skills)

1. **Marketplace in the main repo + `skills install` for other agents** — chosen. One place to
   edit, no dist repo or push workflow; Claude Code and Codex get plugin updates; OpenCode and
   others get a copy from the CLI they already have. Cost: plugin installs fetch the whole repo.
2. CLI copies skills for every agent — no marketplace, but no plugin updates for Claude Code and
   Codex either, and more CLI code.
3. Keep `canonspec-kit` as the dist repo — least change, but contradicts archiving it and keeps
   the build/push workflow.

## 6. Verification

- `pnpm test` passes (root script updated: `@canonspec/skills` instead of
  `@canonspec/canonspec-kit`); CI (`ci.yml`) points at the new package and paths, Windows
  `install-node.ps1` step at `apps/skills/plugin/skills/setup/scripts/`.
- `git grep` finds no `canonspec-dev`, `spec-grounding`, `spec-drift-guard`, `spec-audit`,
  `brief --quiet`, `agents-md`, `canonspec-kit` outside `docs/archive/` and this file.
- Builder-check notes: the eval runner imports `benchmark/arms.mjs` and the Stop hook's
  `BLOCK_MARKER`; untangle those when trimming evals. The CI Windows step moves to the new
  `setup/scripts/` path.
- Local install check, no model call: `claude plugin marketplace add <repo path>` +
  `claude plugin install canonspec@canonspec`; same with `codex plugin`; `canonspec skills
  install` in a temp project, then OpenCode lists the skills.
- Trigger evals for the 7 kept skills re-run once (small set, ask the user before running).

### Results (2026-12-14)

- Tests on the branch: `apps/skills` 243/243, `apps/cli` 570/570, typecheck clean. Web
  `test:unit` / `test:mcp` show 3 failures that this branch did not cause (it changes only
  comments in `apps/web` and `packages/*`): `test-results-import` "next export starts from the
  recorded results", the flaky change-request `members` isNew case, and `design-revisions` with
  no renderer on this machine.
- Claude Code (temp `CLAUDE_CONFIG_DIR`): `claude plugin marketplace add <repo>` +
  `claude plugin install canonspec@canonspec` → 7 skills, no hooks; the version shown is the
  commit sha, so updates follow commits without a `version` field.
- Codex 0.171.0 (temp `CODEX_HOME`): `codex plugin marketplace add <repo>` +
  `codex plugin add canonspec@canonspec` → 7 skills, no hooks. The cache path is keyed by the
  manifest `version` (`0.1.0`). With a local-path marketplace, running `plugin add` again picks up
  a changed skill without a version bump. Whether `codex plugin marketplace upgrade` on the GitHub
  source does the same is checked after the push (plan Task 10 Step 1). Codex also takes
  `--sparse <path>` for Git marketplaces.
- OpenCode 2.3.2 (temp project, isolated XDG dirs): `canonspec skills install --agent opencode`
  → OpenCode's `/api/skill` lists all 7 from `.opencode/skills`; with `--global` all 7 from
  `$XDG_CONFIG_HOME/opencode/skills`; `remove` cleans both. OpenCode also lists `~/.claude/skills`,
  which confirms why `skills install` never writes there.
- Trigger evals `40`–`53`: sonnet 14/14 PASS, haiku 14/14 PASS, $1.48 in total. The other
  scenarios (2, 5–11, 13–25), rewritten for the CLI and the change-request skill, have not been run.

## 7. Left to the builder

- Exact per-file sorting of evals scenarios and tests under the rule in §4.2.
- Whether `lib/layout.mjs` or `evals/repos/` are still needed by kept parts.
- Wording of the README rewrite, within §4.6.
- Order of tasks, as long as the tag comes before any deletion and outward-facing steps come last.
