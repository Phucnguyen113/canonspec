# Harness install mechanics

The kit ships two plugins from one marketplace, `canonspec-kit`: the `canonspec` plugin
(standalone, for BrSE and QA: spec, client Q&A, test cases, test runs and results, change
requests, setup; no superpowers needed) and the `canonspec-dev` plugin (coding:
grounding, drift guard, audit; it needs `canonspec` and superpowers). The installer
(`canonspec/bin/install.mjs`) asks once per run "Do you use the agent to write code?":
No installs `canonspec` only; Yes installs superpowers where it is missing, then
`canonspec`, then `canonspec-dev`. `canonspec-dev` installs **beside** superpowers: the
installer never uninstalls, disables or changes superpowers, and with No it does not add it.

Commands below come from `claude plugin --help`, `codex plugin --help`, `opencode --help`
(and their subcommands' `--help`), superpowers' README and `.opencode/INSTALL.md` at tag
`v7.0.2`, and Codex's hooks docs. Versions: Claude Code 2.1.325, Codex CLI 0.167.1,
OpenCode 1.18.27.

**What was run for real** (2026-11-16, only in throwaway `HOME`, `CLAUDE_CONFIG_DIR`,
`CODEX_HOME` and `XDG_CONFIG_HOME` dirs under the system temp dir, management commands
only, no model call): the dependency experiment below; `codex plugin marketplace add
<dist dir>` + `codex plugin add canonspec-kit@canonspec-kit`; and the installer from a
built dist with `--yes` into all three harnesses, twice (the second run planned no
superpowers step and found every entry present). The installed Codex hook printed the
addendum for a repo with `.canonspec.json` and nothing for one without. OpenCode was
only configured, never started.

(That run was of the single-plugin kit, before the split into `canonspec` and
`canonspec-dev`; see "Two plugins" at the end for the checks of the split.)

`<marketplace>` is `kit.config.json` `name` (`canonspec-kit`), `<repo>` is the dist git URL
(`distRepo`). The dist build names the marketplace `<marketplace>`; its plugins are
`canonspec` and `canonspec-dev`, under `plugins/<plugin>/`.

## Install

Superpowers goes in only for a coding install (the code question answered Yes, or
`--dev`), and only where it is missing. The plugins go in in this order: `canonspec`, then
`canonspec-dev` (coding only). Codex has no plugin dependency field, so the installer adds
both there; Claude Code would pull `canonspec` in as `canonspec-dev`'s dependency, but the
installer installs both explicitly everywhere.

| Harness | superpowers (coding, when missing) | canonspec | canonspec-dev (coding) |
| --- | --- | --- | --- |
| Claude Code | `claude plugin install superpowers@anthropic-plugin-directory`; if that fails, `claude plugin install superpowers@claude-plugins-official` | `claude plugin marketplace update <marketplace>` (best effort, refreshes a cached marketplace), then `claude plugin install canonspec --marketplace <repo>` | `claude plugin install canonspec-dev --marketplace <repo>` |
| Codex | `codex plugin add superpowers@openai-curated`; if that fails, `codex plugin marketplace add obra/superpowers` then `codex plugin add superpowers@superpowers-dev` | `codex plugin marketplace add <repo>`, `codex plugin marketplace upgrade <marketplace>` (best effort), `codex plugin add canonspec@<marketplace>`, then its SessionStart hook (below) | `codex plugin add canonspec-dev@<marketplace>`, then its SessionStart hook |
| OpenCode | add `superpowers@git+https://github.com/obra/superpowers.git` to `plugin` (or `plugins`, see below) in the config, before the Canonspec entry | add `"canonspec@git+<repo>.git"` to `plugin` (or `plugins`) in the config | the same entry with the dev option instead: `["canonspec@git+<repo>.git", { "canonspecDev": true }]` in `plugin`, `{ "package": "canonspec@git+<repo>.git", "options": { "canonspecDev": true } }` in `plugins` |

Where the superpowers commands come from:

- Claude Code: superpowers' README says `/plugin install superpowers@claude-plugins-official`
  (or `superpowers@superpowers-marketplace` after `/plugin marketplace add
  obra/superpowers-marketplace`). A fresh Claude Code 2.1.325 config has only the built-in
  `anthropic-plugin-directory` marketplace: `superpowers@claude-plugins-official` failed
  there ("Plugin "superpowers" not found in marketplace "claude-plugins-official"") and
  `superpowers@anthropic-plugin-directory` installed 7.0.2. So the installer tries the
  directory first and the README's name second.
- Codex: superpowers' README points at the official Codex marketplace
  (`github.com/openai/plugins`, marketplace name `openai-curated`), installed from
  `/plugins` in the TUI. Codex syncs that marketplace itself (`codex plugin marketplace add
  openai/plugins` is refused: "marketplace `openai-curated` is reserved"), and in a fresh
  `CODEX_HOME` it had not synced, so `codex plugin add superpowers@openai-curated` failed
  ("plugin `superpowers` was not found in marketplace `openai-curated`"). The fallback is
  superpowers' own repo, whose `.agents/plugins/marketplace.json` is named
  `superpowers-dev`; it installed 7.0.2.
- OpenCode: `.opencode/INSTALL.md` (V1 `plugin` key).

Detecting superpowers (read-only): `claude plugin list --json` (array of `{ id:
"plugin@marketplace", scope, enabled, ... }`), `codex plugin list --json` (`{ installed:
[{ pluginId, name, ... }] }`), and the `plugin`/`plugins` lists of the OpenCode config
(user config, plus `./opencode.json` with `--scope project`). Any plugin named exactly
`superpowers` counts, from any marketplace, enabled or not: a disabled superpowers is the
user's choice, and installing a second one would duplicate its skills.

OpenCode notes. V2 (2.0.4+) reads the `plugins` key instead of `plugin`. The installer
runs `opencode --version` (read-only, no model call) and writes `plugins` for 2.0.4 and
later, `plugin` before that (1.18.27 reads it). When the version cannot be read it uses
the key the config already has, else `plugin`. Detection reads both keys, so a
superpowers listed under either is never added twice. `opencode plugin
<module>` takes an npm module name, so the installer edits the config directly. If the
file is not plain JSON (for example JSONC with comments) the installer prints the
snippet instead of editing it. A git-installed plugin loads through `main` in the dist's
`package.json` (`.opencode/plugins/canonspec.js`). OpenCode installs one package for both
plugins: the core part always loads, the dev part when the entry carries `"canonspecDev":
true` ("Two plugins", check 4). So the installer writes one entry, a plain string for a
core-only install and, for a coding install, the `[spec, { "canonspecDev": true }]` tuple in
`plugin` or the `{ "package": spec, "options": { "canonspecDev": true } }` object in `plugins`
(OpenCode 2.3.2 drops the tuple from `plugins` as a "malformed recognized value", "Two plugins,
installs" below; the installer reads both forms); switching between the two replaces the entry (an entry of the same spec under either key,
or pinned to a `#ref`, is replaced, never doubled).

### Codex SessionStart hook

Codex supports two hook sources: user or project `hooks.json` files, and hooks bundled in a
plugin (by default `hooks/hooks.json` in the plugin root, or a `hooks` entry in
`.codex-plugin/plugin.json` instead; Codex sets `PLUGIN_ROOT` and `CLAUDE_PLUGIN_ROOT`, and
bundled hooks go through the same trust review). The kit currently installs its hooks **at
user level**, one per plugin. Each plugin's `.codex-plugin/plugin.json` sets `"hooks": {}`,
as superpowers' does, so Codex does not also run the plugin's Claude-format
`hooks/hooks.json` (no double injection).
Whether to move to a plugin-bundled hook is evaluated in the Codex trial. (`codex features
list` in 0.167.1 shows `plugin_hooks removed`, `hooks stable true`; the 0.167.1 binary also
has plugin-hook code paths, such as "skipping plugin hook in", so `removed` most likely
means the flag is gone, not the feature.) For each plugin installed (`canonspec`, and
`canonspec-dev` for a coding install) the installer:

1. copies `plugins/<plugin>/hooks/codex-session-start.mjs` and that plugin's rendered
   `plugins/<plugin>/hooks/addendum-<n>.md` from the dist to `~/.canonspec/kit/<plugin>/`
   (stable: it does not move with Codex's plugin cache; old parts there are deleted first);
2. merges this group into `SessionStart` of `$CODEX_HOME/hooks.json` (default
   `~/.codex/hooks.json`), keeping every other hook, the other plugin's included:

   ```json
   {
     "matcher": "startup|clear|compact",
     "hooks": [{
       "type": "command",
       "command": "node '/home/you/.canonspec/kit/canonspec/codex-session-start.mjs'",
       "timeout": 30,
       "additionalContextLimit": 5000
     }]
   }
   ```

   A plugin's entry is the one whose command contains `/<plugin>/codex-session-start.mjs`
   (`canonspec/codex-session-start.mjs`, `canonspec-dev/codex-session-start.mjs`); a
   re-install replaces it. The single-plugin kit's entry
   (`canonspec-kit/codex-session-start.mjs`) is replaced too, and its folder
   `~/.canonspec/kit/canonspec-kit/` deleted. A core-only install removes a `canonspec-dev`
   entry left from an earlier coding install (and `~/.canonspec/kit/canonspec-dev/`). Codex runs a hook
   command with `$SHELL -lc` on POSIX and `%COMSPEC% /C` (cmd.exe) on Windows
   (`codex-rs/hooks/src/engine/command_runner.rs`). The path is single-quoted for the
   POSIX shell. On Windows it is double-quoted with `/` separators, and the user folder is
   written as `%USERPROFILE%` (`node "%USERPROFILE%/.canonspec/kit/canonspec/codex-session-start.mjs"`):
   cmd expands `%NAME%` even inside double quotes and has no escape for it there, but it
   expands only once, so a `%`, `$` or backtick in the user folder's name stays literal.
   A script outside the user folder with a `%` in its path is refused.
   `additionalContextLimit` is 5,000 tokens per addendum part (a part is at most 9,500
   characters), plus one part's worth for the `canonspec` plugin's project brief.

The `canonspec` plugin also copies `session-brief.mjs` next to its hook script; the hook
imports it and appends the project brief (`canonspec brief --quiet`, run from the local
runtime under `~/.canonspec/runtime` or `CANONSPEC_HOME`, 6-second limit, nothing on any
failure). In Claude Code the same script is its own SessionStart entry in the plugin's
`hooks/hooks.json` (`node "${CLAUDE_PLUGIN_ROOT}/hooks/session-brief.mjs"`), next to the
bash routing entry; with no `node` on the hook's PATH it fails and only the brief is lost.
OpenCode gets the routing only.

The format is from Codex's hooks docs (`developers.openai.com/codex/hooks`, now
`learn.chatgpt.com/docs/hooks`): the hook gets one JSON object on stdin with `cwd`; for
SessionStart, `hookSpecificOutput.additionalContext` "is added as extra developer
context" (plain stdout also is); output over ~2,500 tokens is saved to a file and
replaced by a preview unless the handler sets `additionalContextLimit`; matchers apply to
`source` (`startup`, `resume`, `clear`, `compact`, `fork`). Codex 0.167.1's binary has
`additionalContextLimit` and `hookSpecificOutput`. **Codex asks you to review and trust a
new or changed hook** (`/hooks` in the TUI) and skips it until then.

## Scope and prompts

The installer never installs silently. It first asks, once per run, `Do you use the agent
to write code? [y/N]` (`[Y/n]` when the single-plugin `canonspec-kit` or `canonspec-dev` is
already installed: listed in Claude Code or Codex, the `canonspecDev` option on OpenCode's
entry, or a `canonspec-dev` Codex hook entry or `~/.canonspec/kit/canonspec-dev/`; the old
kit was the coding kit; an empty answer takes the suggestion). `--dev` / `--no-dev` answer
it without asking; with `--yes` or `--dry-run` and neither flag, the suggested answer is
used and printed. A suggested No never removes the `canonspec-dev` Codex hook when the
Codex plugin listing failed (it may be installed unseen); an explicit No or `--no-dev` does. It then prints what goes where and
asks `Install into <harness> (<scope>)? [y/N]` per harness. Without a TTY it installs
nothing and exits 1 unless `--yes` is given. `--only claude,codex,opencode` limits
harnesses, `--scope user|project` picks the scope (default `user`), `--dry-run` prints the
plan only.

| Harness | `--scope user` | `--scope project` (run in the repo root) |
| --- | --- | --- |
| Claude Code | as above | same commands with `--scope project`, run in the current directory |
| Codex | as above | skipped: `codex plugin add` has no scope option, Codex is global only |
| OpenCode | entries in `~/.config/opencode/opencode.json` (honours `XDG_CONFIG_HOME`) | entries in `./opencode.json` |

Project scope warns when the current directory has no `.git`.

## Old kits (the fork, the single-plugin kit)

Before it was an add-on, this kit was a fork of superpowers published as
`canonspec-agent` (earlier `screen-spec-agent`). It ships skills with the superpowers
names, so it duplicates them. Before the split it was one plugin, `canonspec-kit`
(`canonspec-kit@canonspec-kit`, or `canonspec-kit@git+<repo>.git` in OpenCode), which
`canonspec` + `canonspec-dev` replace. Re-running the installer is the only migration path
(no `canonspec-kit-v*` release was published). The OpenCode entries differ by name
(`canonspec@git+…` vs `canonspec-kit@git+…`, same repository), so removing the old one
never removes the new one; the marketplace keeps its name, so nothing is done to it.

When the list commands above show an old kit, the installer first asks the install
question for that harness; a No skips the harness and keeps the old kit without asking
about it. On Yes it asks `Remove the old kit <id> from <harness> once the new plugins are
installed (<why>)? [y/N]` (default No), installs the plugins, and only when every install
step of that harness succeeded, removes the old kit (a failed install keeps it, so nobody
ends up with neither):

- Claude Code: `claude plugin uninstall <id>` (for example `claude plugin uninstall
  screen-spec-agent@screen-spec-agent`; a project-scoped one needs `--scope project`, run
  it yourself in that project);
- Codex: `codex plugin remove <id>`;
- OpenCode: removes the entry from the `plugin`/`plugins` lists of the config files it
  read.

With `--yes` it keeps the old kit unless `--remove-old-kit` is also given; then too the
old kit goes only after the new plugins installed. In Codex the single-plugin kit's
user-level hook is replaced by the new hooks either way (it would inject the same
guidance twice).

## Uninstall

`canonspec-dev` alone (keeps `canonspec`):

- Claude Code: `claude plugin uninstall canonspec-dev@canonspec-kit`.
- Codex: `codex plugin remove canonspec-dev@canonspec-kit`, then delete the `SessionStart`
  group whose command contains `canonspec-dev/codex-session-start.mjs` from
  `~/.codex/hooks.json` and delete `~/.canonspec/kit/canonspec-dev/` (re-running the
  installer and answering No to the code question does both).
- OpenCode: replace the `{ "package": "canonspec@git+<repo>.git", "options": { "canonspecDev": true } }`
  object (under `plugins`, OpenCode 2.0.4+) or the `["canonspec@git+<repo>.git", { "canonspecDev": true }]`
  tuple (under `plugin`) with `"canonspec@git+<repo>.git"` (the installer with `--no-dev` does this).

Both plugins:

- Claude Code: `claude plugin uninstall canonspec-dev@canonspec-kit`, `claude plugin
  uninstall canonspec@canonspec-kit`, then `claude plugin marketplace remove canonspec-kit`.
- Codex: `codex plugin remove canonspec-dev@canonspec-kit`, `codex plugin remove
  canonspec@canonspec-kit`, `codex plugin marketplace remove canonspec-kit`, then remove the
  hooks: delete the `SessionStart` groups whose command contains
  `canonspec/codex-session-start.mjs` or `canonspec-dev/codex-session-start.mjs` from
  `~/.codex/hooks.json` (`removeCodexHook` in `canonspec/bin/install.mjs` does exactly that,
  the single-plugin kit's entry included) and delete `~/.canonspec/kit/canonspec/` and
  `~/.canonspec/kit/canonspec-dev/`.
- OpenCode: remove the `canonspec@git+<repo>.git` entry (string or tuple) from the
  `plugin` (or `plugins`) list of the config file it was added to.

Uninstalling leaves superpowers installed. To remove superpowers too, use
the same harness commands with its id (`claude plugin uninstall
superpowers@<marketplace>`, `codex plugin remove superpowers@<marketplace>`, or drop its
OpenCode entry); `claude plugin disable <plugin>` only turns a plugin off.

## Dependency decision (Claude Code)

Spec §5.4 asked whether the Claude manifest can declare superpowers as a dependency so
Claude Code installs it when missing. Tested 2026-11-16 with Claude Code 2.1.325 in
throwaway `HOME` + `CLAUDE_CONFIG_DIR`, management commands only. The dist was built
with `"dependencies": [{ "name": "superpowers", "marketplace":
"claude-plugins-official" }]` in `.claude-plugin/plugin.json` and
`"allowCrossMarketplaceDependenciesOn": ["claude-plugins-official"]` in
`.claude-plugin/marketplace.json` (`claude plugin validate` passed).

1. superpowers from another marketplace first: `claude plugin marketplace add
   obra/superpowers-marketplace`, `claude plugin install
   superpowers@superpowers-marketplace` (installed 7.0.2), then `claude plugin install
   canonspec-kit --marketplace <dist>`: "Warning: dependency
   "superpowers@claude-plugins-official" was not installed (no marketplace you have added
   lists it). "canonspec-kit" will not load without it", and `claude plugin list` shows
   canonspec-kit "✘ failed to load".
2. No superpowers: same warning, same "failed to load".

The same two runs against `anthropic-plugin-directory` (the marketplace a fresh config
has): with superpowers from `superpowers-marketplace` already installed, the install
pulled in **a second** superpowers (`superpowers@anthropic-plugin-directory` beside
`superpowers@superpowers-marketplace`, both enabled); with none installed, it pulled one
in.

**Decision: no dependency.** A dependency names one marketplace, so it either fails to
load the kit or installs a second superpowers next to one from another marketplace. The
installer checks for superpowers by name and installs it only when it is missing.

## Subdirectory installs

- Claude Code: `claude plugin marketplace add --sparse <paths...>` and Codex:
  `codex plugin marketplace add --sparse <PATH>` only limit what is checked out.
  A marketplace still has to sit at the repo root (`.claude-plugin/marketplace.json`,
  `.agents/plugins/marketplace.json`), and a plugin entry can point at a relative
  subdirectory `source`. So both harnesses can install a plugin that lives in a
  subdirectory, provided the repo root carries a marketplace file.
- OpenCode: the `pkg@git+<url>` spec clones the repo and treats its root as the
  npm package (root `package.json`, `main`). It cannot point at a subdirectory.

Conclusion: the monorepo root (Canonspec) is not a package root, so the
separate dist repo (`distRepo`) stays; it is what OpenCode needs, and one repo
then serves all three harnesses. The dist build writes both marketplace files
(`.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json`) at its root.

## Two plugins (2026-11-20 checks)

Checks for splitting the kit into `canonspec` and `canonspec-dev` (design
`docs/superpowers/specs/2026-11-20-plugin-split-design.md`, §3 and §5.6). Run against a
scratch marketplace named `canonspec-kit` with root `.claude-plugin/marketplace.json` and
`.agents/plugins/marketplace.json` listing `plugins/canonspec` and `plugins/canonspec-dev`
(one dummy skill each; canonspec-dev's `.claude-plugin/plugin.json` has `"dependencies":
[{ "name": "canonspec" }]`). Throwaway `HOME` + `CLAUDE_CONFIG_DIR` / `CODEX_HOME` /
`XDG_*`, management commands only; the one `--plugin-dir` run used the real login because
it installs nothing.

1. Claude Code 2.1.329: `claude plugin validate` passes (warnings only: no author, no
   description). `claude plugin install canonspec-dev@canonspec-kit` with nothing
   installed prints "(+ 1 dependency: canonspec)"; `claude plugin list` shows both
   enabled. **Decision: keep `dependencies` in canonspec-dev's `.claude-plugin/plugin.json`**
   (a same-marketplace dependency works, unlike the cross-marketplace superpowers one).
2. Claude Code 2.1.329, `claude -p --plugin-dir <canonspec> --plugin-dir <canonspec-dev>`:
   both load (`canonspec:canonspec-hello`, `canonspec-dev:canonspec-dev-hello`), so the
   dependency field does not break inline loading when both directories are passed.
   With `--plugin-dir <canonspec-dev>` alone, its skill does not load (the dependency is
   unmet). **Decision: evals that load inline must pass both `--plugin-dir`s; the
   dependency can stay in the source manifest.** If an eval has to load canonspec-dev
   alone, the build writes the dependency only into the dist manifest.
3. Codex 0.170.0: `codex plugin marketplace add <dir>`, then `codex plugin add
   canonspec-dev@canonspec-kit` installs canonspec-dev only; canonspec stays "not
   installed" (Codex has no dependency field). After `codex plugin add
   canonspec@canonspec-kit` both show "installed, enabled". **Decision: the Codex installer
   adds both plugins;** canonspec-dev's skills say to install `canonspec` when
   its skills are missing (Task 3; then spec-driver, since 2026-11-25 the `spec` skill).
4. OpenCode v2.3.2 (V2 only; no 1.x binary here, so the V1 `config` hook is not checked:
   it is not called under 2.3.2). In `setup(ctx)`, `ctx.plugin.list()` returns an empty
   list even with superpowers loaded, so it cannot see superpowers. `ctx.skill.list()`
   does list superpowers' skills (`using-superpowers`, `brainstorming`, ...) when
   superpowers comes earlier in the `plugin` array. `ctx.options` carries the plugin
   options (`["<pkg dir>", { "canonspecDev": true }]` gave `{"canonspecDev":true}`).
   **Decision: the OpenCode installer writes `"canonspecDev": true` into the plugin
   options and the plugin reads it** (verified on V2; V1 unchecked; a V2-only `skill.list()`
   gate on superpowers depends on plugin order). As built (`.opencode/plugins/canonspec.js`):
   V2 loads the dev part (canonspec-dev skills and addendum) only when
   `ctx.options.canonspecDev === true`; V1 loads it when the `config` hook's `config.plugin`
   (or `config.plugins`) list has an entry whose spec contains `superpowers`, or when the V1
   plugin function receives the same option. **The V1 path is unverified** (no 1.x binary
   here). The core part (canonspec skills and core routing) always loads.
5. OpenCode v2.3.2, `"plugin": ["canonspec@git+file://<dir>"]`: loads as plugin id
   `canonspec@git+file://<dir>` from `cache/opencode/npm/git-<dir>-<hash>/.../node_modules/canonspec`,
   a cache directory keyed by the git URL. It does not touch or reuse the `canonspec` npm
   CLI package. **Decision: no name collision;** the OpenCode plugin can be named
   `canonspec` beside the CLI.

## Two plugins (2026-11-20, installs)

Real installs of the built dist (`buildDist` with the real `kit.config.json`, `git init` + commit),
with the installer from that dist, per harness in throwaway `HOME`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`
and `XDG_CONFIG_HOME` dirs. Claude Code 2.1.329, Codex CLI 0.170.0, OpenCode v2.3.2. Claude and Codex
took the dist as a local path (`--repo <dir>`; `file://` is refused by both: "Invalid marketplace source
format"); OpenCode took `file://<dir>`; the migration case used `https://example.test/canonspec-kit.git`
redirected to a local bare repo by `url.<path>.insteadOf` in the temp home's `.gitconfig`, so both
harnesses cloned (and cached) the marketplace as they do from GitHub. `superpowers` came from the
network. OpenCode loading was checked with `opencode run --standalone` and the free `big-pickle`
model (one short question per check; the plugin id appears in OpenCode's log, the skills and addendum
blocks were listed by the model); the Claude and Codex hooks were run directly with the stdin JSON
(`cwd`, `source: startup`) in a repo with `.canonspec.json` and in one without.

1. **Core only** (`--no-dev --yes`). Claude: `canonspec@canonspec-kit` the only plugin, no
   superpowers; Codex: `canonspec` installed, `canonspec-dev` "not installed", no superpowers; hooks.json
   has the `canonspec` entry only; OpenCode: one plain-string entry. Hooks: the core part
   (`<canonspec-addendum plugin="canonspec" part="1/1">`, 2,311 bytes) in the repo, nothing outside it,
   from both the Claude plugin cache and the Codex user-level hook. OpenCode: the model saw the 8
   skills of canonspec (setup, server, spec-adopt/authoring/design/driver, qa-checklist, qa-run), one
   `canonspec` addendum block in the repo, none outside, no `canonspec-dev` block. **Pass.**
2. **Dev** (`--dev --yes`). Claude: superpowers (`anthropic-plugin-directory`), `canonspec`,
   `canonspec-dev` all enabled. Codex: `openai-curated` did not have superpowers (as before), the
   fallback `superpowers-dev` installed 7.0.2; `canonspec` and `canonspec-dev` installed; hooks.json has
   both entries. OpenCode: superpowers before the Canonspec entry. Hooks: core part, dev parts 1/2 and 2/2
   (8,965 and 996 bytes), and `canonspec-dev`'s Stop hook (`spec-update-check.mjs`, timeout 15; run
   directly, exit 0, no output = stop allowed). OpenCode: the model listed the 3 dev skills
   (spec-grounding, spec-drift-guard, spec-audit) beside the 8 and the three blocks (canonspec,
   canonspec-dev 1/2, 2/2). **Pass after two fixes (below).**
3. **Dev, then core only** (`--no-dev --yes` on the same home). Codex: the `canonspec-dev` hook entry and
   `~/.canonspec/kit/canonspec-dev/` removed; the `canonspec-dev` Codex plugin stays installed (skills
   only). OpenCode: the tuple entry replaced by the plain string, the dev skills and addendum gone
   (model check). **Claude Code: `canonspec-dev` stays installed and keeps injecting**: the installer
   never uninstalls a plugin it installed, so going from Yes to No leaves the Claude (and Codex) plugin.
   The core-only run therefore prints one note per such harness (listed in Claude Code or Codex) saying
   `canonspec-dev` was kept and still loads there, with the command to remove it
   (`claude plugin uninstall canonspec-dev@canonspec-kit` / `codex plugin remove canonspec-dev@canonspec-kit`,
   "Uninstall" above); OpenCode needs no note, the run already removes the dev option.
4. **Migration from the single-plugin `canonspec-kit`** (old dist built from `2a521f0d`, installed
   with its own installer into Claude, Codex and OpenCode; then the new installer with
   `--yes --remove-old-kit`). The old kit was found in all three harnesses, the code question defaulted
   to yes "since the canonspec-dev kit is installed"; after the run Claude listed `canonspec`,
   `canonspec-dev`, superpowers (old kit uninstalled), Codex the same two plus superpowers (old plugin
   removed, its hook folder `~/.canonspec/kit/canonspec-kit/` deleted, hooks.json holds the two new
   entries), OpenCode the `{ package, options }` entry with `canonspec-kit@git+...` removed. The hooks
   and an OpenCode model check were as in case 2. A stale `canonspec-kit` directory stays in Claude's
   plugin cache (not listed, not loaded). **Pass after the R11 fix.** The interactive removal prompt
   was not driven (no TTY here); unit tests cover it.
5. **R11: cached marketplace.** With the old kit installed from a git marketplace, `claude plugin
   install canonspec --marketplace <same repo>` failed with `Plugin "canonspec" not found in
   marketplace "canonspec-kit"` ("Marketplace 'canonspec-kit' is already added"), and `codex plugin add
   canonspec@canonspec-kit` with ``plugin `canonspec` was not found in marketplace `canonspec-kit` ``
   (`codex plugin marketplace add` reports "already added" and keeps the old snapshot). So a refresh is
   needed. `claude plugin marketplace update <name>` and `codex plugin marketplace upgrade <name>` fix it
   (verified); Codex refuses a local-path marketplace ("not configured as a Git marketplace", exit 1),
   Claude accepts it. **The installer now runs both before the plugin installs as a best-effort step:** a
   failure is not an error (a new or local marketplace has nothing to refresh) and its output is hidden.
   After that the migration above passed.

Bugs the run found, fixed with a test each: the OpenCode V2 plugin never injected the addendum on
2.3.2, because the session record carries the directory as `location.directory`, not `directory`
(`6e422144`); the installer wrote the `[spec, options]` tuple into `plugins`, which 2.3.2 drops
(`dddfddad`); and the R11 refresh above (`17e2f607`).
