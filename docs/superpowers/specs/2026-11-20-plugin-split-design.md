# Plugin split: `canonspec` for everyone, `canonspec-dev` for people who code with the agent

Date: 2026-11-20. Status: approved 2026-11-20. Size: project (kit layout, release build, installer, setup, 9 skills
touched, reopen flow moved, hooks, tests, evals).
Branch: `phucrr/feat.QA-Brse-plugin` (Orca worktree `feat.QA-Brse-plugin`), on master `19cad076`.

## 1. Intent

canonspec-kit is one plugin that needs superpowers. That fits a developer who writes code with the agent. It does
not fit the second group of target users: BrSE and QA who never write code. For them today:

- the installer and `canonspec-setup` install superpowers, a coding workflow they will never use;
- 8 of the 9 addendum blocks injected at session start extend superpowers coding skills (brainstorming,
  writing-plans, …), so they are dead text in a BrSE/QA session;
- the skills they do use (spec-authoring, spec-design, spec-adopt, qa-checklist, qa-run) name superpowers skills
  and paths (`brainstorming`, its visual companion, `docs/superpowers/specs/`), so they half-assume superpowers.

Split the kit into two plugins so a BrSE/QA install is Canonspec only, and a developer install is what it is today.

## 2. Goals, non-goals, anti-goals

Goals
- `canonspec` works on its own, with no superpowers installed: setup, spec authoring, adoption, HTML designs, QA
  checklist and browser runs, including editing approved screens end to end in the session (reopen / change
  request, edit, confirm in the harness; the web app is only for looking).
- `canonspec-dev` adds what only makes sense when the agent writes code: grounding before plans, the drift gate,
  the audit, the superpowers addendum, the Stop hook.
- A developer who installs both gets the same behaviour as canonspec-kit today.
- Existing canonspec-kit installs move to the new pair without manual cleanup.

Non-goals
- No split into more plugins (core / dev / QA / BrSE). Two, decided 2026-11-20.
- No new skills (spec-review, change-request skills, GitHub Action audit are separate projects).
- No rewording of skills beyond what the split needs (§5.3, §5.4) and the rename. §5.4 (editing an approved
  screen moves into `canonspec`) is the one deliberate rewrite, chosen by the user on 2026-11-20.
- No change to the MCP server or web app.

Anti-goals (a failure even if it technically works)
- A BrSE/QA install still pulls in superpowers, or still injects superpowers addendum text.
- A developer loses a behaviour they have today (grounding, drift gate, audit, Stop hook, addendum, routing).
- An old canonspec-kit install keeps loading next to the new plugins, so skills show up twice.
- `canonspec` points a QA-only user at a skill that is not installed (e.g. qa-run's "AC looks wrong" path naming
  spec-drift-guard).

## 3. Constraints (found in the code and earlier trials)

- **OpenCode installs a plugin from the root of a git repo** (`pkg@git+<url>`, root `package.json` `main`); it
  cannot point at a subdirectory (`canonspec/docs/harness-install.md`, "Subdirectory installs"). Claude Code and
  Codex can install a plugin from a subdirectory when the repo root has their marketplace file.
- **No cross-marketplace dependency on superpowers.** Tested 2026-11-16 (`harness-install.md`, "Dependency
  decision"): a dependency names one marketplace, so it either fails to load the kit or installs a second
  superpowers. The installer checks by name and installs superpowers only when missing. This stays.
- **Skill references are namespaced by plugin name.** `canonspec-kit:<skill>` appears 211 times in 56 files
  (skills, addendum, hooks, tests, evals, docs, CLI `agents-md`, release workflows).
- **Change Request plans 2–4 are not written yet; plan 4 changes the kit.** Doing the split first avoids writing
  CR kit changes against names that are about to change.
- Hooks must keep working on Windows (Git Bash via `run-hook.cmd`, zsh fallback) and with a broken PATH
  (bash builtins only in `session-start`).
- The Stop hook (`hooks/spec-update-check.mjs`) and the addendum are Claude Code hooks; Codex gets the addendum
  through a user-level hook the installer writes; OpenCode through its plugin file.

## 4. Approaches considered

**How many plugins** (decided 2026-11-20): two (`canonspec` + `canonspec-dev`) rather than four (core / dev /
QA / BrSE). Four would multiply installs and release work for roles that overlap in practice (a BrSE often also
writes AC; a solo owner is every role).

**How to package the two** (decided 2026-11-20, after finding the OpenCode constraint):

- **A. One distribution repo, two plugins — chosen.** The repo root carries the Claude and Codex marketplace files
  listing `plugins/canonspec` and `plugins/canonspec-dev`; `canonspec-dev` depends on `canonspec` inside the same
  marketplace. OpenCode keeps one package whose plugin file always loads the `canonspec` part and loads the dev
  part only when superpowers is installed. One release workflow, one deploy key, one marketplace to add.
  Trade-off: on OpenCode a QA user who installed superpowers for other reasons also gets the dev skills; harmless,
  since the addendum only acts in a repo with `.canonspec.json` and the Stop hook is Claude Code only.
- **B. Two distribution repos.** Each repo root is a plugin, as today, so OpenCode can install them separately.
  Rejected: two release workflows and deploy keys, two marketplaces to add, and `canonspec-dev` → `canonspec`
  becomes a cross-marketplace dependency, the kind that failed on 2026-11-16 when the other marketplace was not
  added.

## 5. Design

### 5.1 What goes where

| `canonspec` (everyone) | `canonspec-dev` (needs `canonspec` + superpowers) |
|---|---|
| canonspec-setup, canonspec-server, spec-driver | spec-grounding |
| spec-authoring, spec-adopt, spec-design | spec-drift-guard |
| qa-checklist, qa-run | spec-audit |
| editing an approved screen: reopen → edit → re-approve (§5.4) | |
| core routing lines (§5.5) | the 8 superpowers addendum blocks + dev routing lines |
| | Stop hook `spec-update-check.mjs`, PostToolUse `skill-reminder` (still optional) |
| | Codex SessionStart hook for the addendum |

spec-drift-guard stays in dev (decided). It gates code changes; a QA/BrSE user changes the spec, not code. The
reopen flow it holds today moves out of it (§5.4).

### 5.2 Screen resolution moves into spec-driver

spec-grounding step 2 ("Resolve the screens": by name, else infer from code/route/component/UI text, search every
project, text search, ask before treating as new) is used today by qa-checklist, qa-run and spec-design, and by
spec-audit. It moves into spec-driver as its own section; spec-grounding, spec-audit, qa-checklist, qa-run and
spec-design point there. (My call, stated 2026-11-20, not objected.)

### 5.3 Skills in `canonspec` drop their superpowers assumptions

Each change below keeps today's behaviour when superpowers *is* there and gives a working path when it is not.

- **qa-run.** "AC looks wrong" (today: "only through canonspec-kit:spec-drift-guard or by a person") → through
  spec-authoring, only after the person says yes; the row stays `Fail`. (Decided 2026-11-20. qa-run never lets the
  agent edit AC to make a run pass; "by a person" means a human, on the web or in the session.) The solo-owner
  fix path ("superpowers:systematic-debugging") → name it when it is installed, otherwise "fix it the usual way,
  then re-run the row".
- **spec-authoring.** Its handoffs from/to brainstorming and writing-plans become conditional ("when superpowers is
  installed"). The design doc it writes (UI decision, visual system, cross-screen rules) goes to
  `docs/superpowers/specs/` when that folder exists, otherwise `docs/canonspec/` (same file name pattern). The UI
  decision is asked in its own words, not "in brainstorming's words".
- **spec-adopt.** Same design-doc location rule; "compare with the code → spec-audit" → spec-audit when
  canonspec-dev is installed, otherwise say the comparison needs canonspec-dev.
- **spec-design.** Called-by list keeps brainstorming and spec-grounding as callers (they exist only with
  canonspec-dev). Showing a draft to the person: brainstorming's visual companion when it is available, otherwise
  open the HTML file (or the Canonspec preview page from "open review page") in the browser.
- **canonspec-setup.** The "Superpowers" section runs only when canonspec-dev is installed (check the available
  skills for `canonspec-dev:`). The agent-guidance question (`canonspec agents-md`) stays for everyone. The
  `specUpdateCheck` setting is only mentioned when canonspec-dev is installed. **Local setup hint** (decided
  2026-11-20): local mode, canonspec-dev not installed, and the repository has app code → one line, once: if they
  write code here with the agent, installing canonspec-dev makes it read the spec before planning, ask before
  drifting from it and check the work before done, with the install command. An offer, never a requirement
  (a local user is usually the solo owner who codes, the main target user, and may have answered "no" to the
  installer's question before this repository existed). Team setup does not show it.
- **spec-driver.** "work exactly as plain superpowers" → "work as if Canonspec were not installed".

How a skill checks "is X installed": by the skills the harness lists (`canonspec-dev:`, `superpowers:`), the way
canonspec-setup already checks for superpowers today.

### 5.4 Editing an approved screen moves into `canonspec`

Today the whole flow lives in spec-drift-guard §5 ("Reopening an approved screen", checks 1–4 before it), and
spec-driver allows `reopenScreen` / `approveScreen` / `resolveDriftNote` only after the developer's yes to
*spec-drift-guard's* blocks. With drift-guard in canonspec-dev, a `canonspec`-only user could only leave a comment
on an approved screen, and setup step 9 would ask them about agent reopen they could never use. Decided
2026-11-20: move the flow now (option 1), not with Change Request plan 4.

- **New home:** a section "Changing an approved screen" in spec-authoring. It holds, moved from drift-guard and
  reworded only where it assumed code: the `listProjects` refresh rule; the ordered checks (all items shared →
  comment only; key lacks `maintainer`/`editor` → comment only + one line; `allowAgentReopen` false → comment only
  + settings line; otherwise the reopen block); the reopen block and its yes/no; `reopenScreen` with the reason;
  writing exactly the block's lines; the local-mode re-approval question, `approveScreen` and resolving the notes;
  the final report. Shared-spec items still get a comment only.
- **Two callers, one flow.** The section takes the change (lines for the block), the reason, and whether a
  `[spec-drift]` note is needed.
  - spec-drift-guard option (1) on an approved screen → calls it with `[spec-drift]` notes (format unchanged) and
    does the code change after it returns, whatever the answers (today's step 7). Drift-guard keeps deciding
    whether something is drift, the three options, and the `draft` / `review` / shared / viewer cases.
  - A person changing the spec directly (BrSE, QA, spec-authoring, qa-run's "AC looks wrong" with their yes) →
    calls it without `[spec-drift]` notes: there is no code to describe. The reopen note and the screen version
    record the change. My call: no new comment type for this path.
- **spec-driver rows** for `reopenScreen`, `approveScreen`, `resolveDriftNote` point at the new section instead
  of drift-guard's blocks; the rules themselves (roles, `allowAgentReopen`, local-only approve, fingerprints)
  do not change.
- **canonspec-setup step 9** (ask maintainers about agent reopen) stays in `canonspec`, since the flow now exists
  there for everyone.
- When Change Request plan 4 turns reopens into CRs, it changes this one section.

### 5.5 Routing and session-start injection

`addendum/routing.md` is split:
- **core routing** (in `canonspec`): working context on the design path; spec-authoring, spec-adopt, spec-design
  (UI decision asked by the skill itself when brainstorming is absent), qa-checklist, qa-run; looking at images
  through a subagent; screen decisions go to Canonspec.
- **dev routing** (in `canonspec-dev`): spec-grounding before plans, spec-drift-guard before behaviour changes,
  spec-audit before done, "ask the UI decision (brainstorming)".

`canonspec` gets its own session-start injection of the core routing, only in a repo with `.canonspec.json`, by
the same mechanisms as today: a SessionStart hook in its `hooks/hooks.json` (Claude Code), a user-level hook the
installer writes (Codex), the plugin file (OpenCode). `canonspec-dev` keeps injecting the 8 blocks plus dev
routing. Both use the existing `<canonspec-addendum ` marker scheme with distinct part ids so neither guard
swallows the other's injection.

### 5.6 Distribution layout (approach A)

```
<dist repo root>
  .claude-plugin/marketplace.json     # lists canonspec, canonspec-dev (source ./plugins/<name>)
  .agents/plugins/marketplace.json    # Codex, same two
  package.json                        # OpenCode package; main → .opencode/plugins/canonspec.js
  .opencode/plugins/canonspec.js      # loads core always, dev part when superpowers is installed
  plugins/canonspec/                  # .claude-plugin/, .codex-plugin/, skills/, hooks/
  plugins/canonspec-dev/              # .claude-plugin/ (dependency on canonspec), .codex-plugin/, skills/, addendum/, hooks/
  canonspec/bin/install.mjs, canonspec/kit.config.json, canonspec/docs/harness-install.md
  README.md, LICENSE, LICENSE.superpowers
```

My calls:
- The distribution repo stays `Phucnguyen113/canonspec-kit` and the marketplace keeps the name `canonspec-kit`, so
  `npx github:…/canonspec-kit` and existing marketplace registrations keep working. Plugin ids become
  `canonspec@canonspec-kit` and `canonspec-dev@canonspec-kit`; skill refs become `canonspec:<skill>` and
  `canonspec-dev:<skill>`.
- The monorepo source mirrors the dist: `apps/canonspec-kit/plugins/canonspec/…` and
  `apps/canonspec-kit/plugins/canonspec-dev/…`; the shared tooling (`canonspec/` with bin, lib, release, tests,
  evals) stays where it is. `build-dist.mjs` assembles the layout above.
- One release tag (`canonspec-kit-v*`) releases both plugins at one version.
- OpenCode's dev part is gated on superpowers being in OpenCode's plugin list. The builder checks how to read that
  in V1 (`config` hook) and V2 (`setup` ctx); if neither exposes it, fall back to an explicit opt-in the installer
  writes, and record which it is in `harness-install.md`.

### 5.7 Installer

- One question per machine (user scope): "Do you use the agent to write code?" Yes → superpowers (when missing),
  `canonspec`, `canonspec-dev`. No → `canonspec` only. `--dev` / `--no-dev` answer it for `--yes` runs. The
  existing per-harness `Install into <harness> (<scope>)? [y/N]` stays.
- **Migration:** an installed `canonspec-kit` plugin (Claude, Codex) or `canonspec-kit` entry (OpenCode) is
  detected; after the person agrees to install, the installer offers to remove it, the way it handles the old fork
  today (`--remove-old-kit`; add `canonspec-kit` to `OLD_KITS`, and move the Codex hook dir / `CODEX_HOOK_MARKER`
  that contain `canonspec-kit`). It asks the code question with "yes" suggested, since the old kit was the dev kit.
  My call: re-running the installer is the only migration path. Nothing has been released (no `canonspec-kit-v*`
  tag), so old installs exist only on the maintainer's machines and trial sandboxes; no temporary `canonspec-kit`
  entry stays in the marketplace. On OpenCode the new entry is named `canonspec@git+…`, so removing the old
  `canonspec-kit` entry never removes the new one.
- Claude in-app install path (README): `/plugin install canonspec@canonspec-kit`, and for developers also
  `canonspec-dev@canonspec-kit` (superpowers first).
- Codex: if Codex marketplaces cannot express the dependency, the installer installs both and `canonspec-dev`'s
  skills say to install `canonspec` when spec-driver is missing. The builder verifies and records it.

### 5.8 Outside the kit

- `apps/cli/lib/agents-md.mjs`: "If the canonspec-kit skills are installed…" → names canonspec-dev for
  grounding/drift/audit and canonspec for authoring/QA. Released with the CLI at the kit's `cliVersion`.
- `.github/workflows/canonspec-kit-release.yml` and `canonspec-kit-upstream.yml`: new paths; the upstream check
  covers only canonspec-dev's addendum.
- `ci.yml`, root `package.json` scripts, `README.md` / `README.vi.md` (install section), `docs/` mentions.
- Historical plans/specs under `docs/superpowers/` are not rewritten.

### 5.9 Tests and evals

- Unit tests in `canonspec/tests` follow the move: skills.test (which skill lives where, no `canonspec-kit:` left,
  no superpowers reference in `canonspec` skills outside the conditional wording), addendum.test (two addenda),
  build-dist.test (layout, both marketplace files, hooks.json per plugin, dependency entry), install tests
  (code question, migration, `--dev/--no-dev`), hooks tests, product-name test, opencode-plugin test (gate).
- Evals (manual, cost tokens; **ask the user before running any**): QA scenarios (28/29 last time) with
  `canonspec` only; spec-authoring and spec-adopt with no superpowers; a BrSE changing an approved screen with
  `canonspec` only (reopen block, local re-approval); the existing drift-guard reopen scenarios with both plugins
  (the moved flow must behave as before); 1–2 dev lifecycle scenarios with both plugins. Behaviour changes are
  checked on opus + haiku.
- One real install per harness from a locally built dist: core-only and core+dev, plus migration from an
  installed canonspec-kit.

## 6. Left to the builder

- Exact wording of the conditional lines in §5.3 (keep them short; one line each), and of the moved flow in §5.4
  where it no longer talks about code.
- Part ids and file names for the two session-start injections.
- A writing convention so "canonspec" the CLI command and "canonspec" the plugin are not confused in skills and
  docs (e.g. the command always in backticks as a command, the plugin always "the `canonspec` plugin").
- How `build-dist.mjs` is restructured, and whether `canonspec/lib/addendum.mjs` renders both addenda or each
  plugin has its own render.
- Order of work, as long as tests pass at each commit and the rename is one mechanical commit apart from the
  behaviour changes.
