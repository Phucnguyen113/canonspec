---
name: canonspec-setup
description: Use when the developer wants to connect a repository to Canonspec (running on this machine or on a team server), change which server or projects it uses, or check that an existing connection works
---

# Canonspec Setup

## Overview

Connect this repository to Canonspec: write `.canonspec.json` and the MCP config for each harness, then verify the connection. This is the one canonspec skill that runs in a repository **without** `.canonspec.json`, because it creates the file. Format and connection rules: **canonspec:spec-driver**.

Canonspec runs in one of two ways:

- **Local**: on this machine only, through the `canonspec` command. No account, no server to run, no API key. Data stays in `~/.canonspec/`, and `.canonspec.json` stays on this machine too (it is listed in `.git/info/exclude`, never committed).
- **Team**: a Canonspec server the team shares, reached with an API key.

**The API key never passes through you.** On a team server the developer creates it and sets the environment variable themselves. Never ask for the key, never echo it, and never write the key into any file, shell profile included. Config files name only the environment variable. Local mode has no key at all.

## Superpowers

Skip this section unless `canonspec-dev:` skills are among your available skills. The `canonspec-dev` plugin's grounding, drift gate and audit run from inside the superpowers skills (brainstorming, writing-plans, executing-plans and the rest), so the developer needs superpowers installed beside it. Check your available skills: `superpowers:brainstorming` among them → it is installed. Otherwise tell the developer that `canonspec-dev` needs superpowers, give them the install for their harness (the same route the kit's installer takes; they run it in a terminal), and carry on with setup:

- Claude Code: `claude plugin install superpowers@anthropic-plugin-directory`; if that fails (older Claude Code), `claude plugin install superpowers@claude-plugins-official`. Then restart.
- Codex: `codex plugin add superpowers@openai-curated`; if that fails, `codex plugin marketplace add obra/superpowers` then `codex plugin add superpowers@superpowers-dev`. Then restart.
- OpenCode: add `"superpowers@git+https://github.com/obra/superpowers.git"` to the `plugin` list in `opencode.json` (`plugins` on OpenCode 2.0.4 or later), then restart.

Never uninstall, disable or edit superpowers.

## First question: this machine only, or your team's server?

Ask: "Use Canonspec on this machine only, or your team's server?"

- This machine only → **Local setup** below.
- Team's server → **Team setup** below.
- No team server yet → offer both, local or the **canonspec:canonspec-server** skill, and let them choose, in this shape: "Nobody has set up a team server yet, so: I can help you set one up (the canonspec-server skill), or you can use Canonspec on this machine only for now." Start neither before they answer. Just trying it → suggest local.

Already have `.canonspec.json` → show it and ask what the developer wants: verify it, change projects, turn the repository copy of the spec (`"sync"`) on or off, add or remove the agent guidance in `CLAUDE.md` and `AGENTS.md`, or switch mode. Only the agent guidance changes → no config rewrite: just run the `agents-md` command from the repository root (local: the command in Local step 5; team: the one in Team step 8), with `--remove` to take the guidance out. It holds `"mode": "local"` → local: verify is Local step 6, a change is Local step 4. Otherwise team: verify is Team step 8, a change starts at Team step 1 (only the copy changes → Team step 5 with the same server, projects and harnesses). The script overwrites `.canonspec.json` with exactly what you pass (keeping an existing `designDir`, `qaDir`, `qa` and `specUpdateCheck`, and an existing `"sync"` when `--sync` is not passed) and replaces only the `spec-tool` entry in the MCP configs, so on a reconfigure pass every project id to keep, existing ones included, and every harness whose config should be updated.

Switching a repository from local to a team server: in that repository, first run `claude mcp remove spec-tool --scope local`, since the Claude Code local-scope entry would otherwise shadow the team's `.mcp.json` entry. Leave the `spec-tool` entries in `~/.codex/config.toml` and `~/.config/opencode/opencode.json` alone: they are machine-wide, shared by every local-mode repository on this machine, and the team's project-level `.codex/config.toml` and `opencode.json` take precedence over them. Removing them is the developer's call. Also remove the `.canonspec.json` line from `.git/info/exclude` if the team will commit the file.

## Local setup

The `canonspec` command is installed once per machine under `~/.canonspec/runtime`. The MCP config runs it as `canonspec mcp`, which starts the local server on demand and stops it after 30 minutes idle. Unlike a team setup, the command works before any harness restart, so you can list projects for the developer to pick from.

The command is usually not on `PATH`. Run it by its full path, `~/.canonspec/runtime/node_modules/.bin/canonspec`; where this skill writes `canonspec status` or similar, it means that path.

### 1. Install or upgrade the command

Needs Node 22.12 or newer. On Windows, follow `windows.md` (in this skill's directory) alongside each step, including the command paths below. Check what is installed, and the minimum version this kit needs (`cliVersion` in the `canonspec` plugin's `kit.config.json`, two levels above this skill's directory):

```bash
~/.canonspec/runtime/node_modules/.bin/canonspec version
node -p "require('<this skill's directory>/../../kit.config.json').cliVersion"
```

If `version` prints a message starting with "canonspec needs Node 22.12 or newer", the command is installed but this Node is too old. Show the message, do not reinstall, and stop (Windows: `windows.md`, Node step).

Command not found → install it there:

```bash
npm install --prefix ~/.canonspec/runtime canonspec@latest
```

Installed, but its version lower than `cliVersion` → do not run `npm install` over it; upgrade it with the command itself, which stops a running server where it must (Windows cannot replace files the server holds open):

```bash
~/.canonspec/runtime/node_modules/.bin/canonspec upgrade
```

Either downloads several hundred MB (the app, an embedded Postgres, image and browser libraries) and can take several minutes. Run it with a long timeout (at least 10 minutes) or in the background, and let it finish; do not stop it at a default 2-minute timeout and retry. Install it only there, not with `npm install -g` or `npx`: the MCP config points at that path.

### 2. Start it

```bash
~/.canonspec/runtime/node_modules/.bin/canonspec init --json
```

It prints `{ "url": "...", "version": "...", "commands": { ... } }`. The first run sets up `~/.canonspec/` and takes tens of seconds; let it finish. That `url` alone does not sign anyone in. To open the web UI, where the developer sees and edits the spec, run `canonspec ui --open`: it opens their browser signed in and prints only the plain address. Plain `canonspec ui` prints a sign-in link with a secret token: never run it for the developer and never put that link in the chat. If `--open` cannot open a browser (a remote or headless machine), tell the developer to run `canonspec ui` in their own terminal and open the link it prints.

The developer may never have configured a terminal, so tell them how to type the command themselves. `commands` says what `init` did about that. `commands.dir` set and `cspec` not in `commands.skipped` (it linked `canonspec` and its short name `cspec` there, or they were already there) → tell them that in a new terminal they can type `cspec ui --open` to open the UI, and `cspec status` to check the server. `commands.hint` set → no directory on their `PATH` fit; show them that one line to run once in their terminal, then the same two commands in a new terminal. `cspec` in `commands.skipped` → something else already uses that name, so it was left alone: show the reason as it is and give the full path instead, `~/.canonspec/runtime/node_modules/.bin/canonspec ui --open`.

Tell them: after the first `init`, a headless Chromium downloads in the background. Until it is done, HTML design tools may answer that the renderer is still downloading. That is expected for a few minutes; everything else works meanwhile.

### 3. Projects

```bash
~/.canonspec/runtime/node_modules/.bin/canonspec project list --json
```

It prints `{ "projects": [{ "id": "...", "name": "...", ... }] }`. Show the names and let the developer pick one or more. A repository may list several projects (e.g. a monorepo with an admin app and a user app); grounding searches all of them. A new project → ask for its name and run:

```bash
~/.canonspec/runtime/node_modules/.bin/canonspec project create "<name>" --json
```

It prints `{ "id": "...", "name": "..." }`; use that `id`.

### 4. Harnesses and the config

Ask which harnesses the developer uses: `claude`, `codex`, `opencode`. Suggest the one you are running in. The MCP entries are private to the developer, not files in the repository:

- `claude`: a local-scope entry (this repository, this user), written through `claude mcp add-json --scope local`.
- `codex`: `~/.codex/config.toml`; `opencode`: `~/.config/opencode/opencode.json`. Both are user-level, so `spec-tool` shows up in every repository there. Repositories without `.canonspec.json` ignore it.

Then ask: "Keep a read-only copy of the spec in this repository (`.canonspec/spec/`, committed with the code)?" Explain that the copy becomes part of the repository: anyone who can read the repository can read the spec, so a public repository makes the spec public. Do not pick for them. With yes, the agent refreshes the copy after its spec writes and when a branch is finished (canonspec:spec-driver, "Repository copy"). Pass the answer as `--sync yes|no`.

Then ask: "Add Canonspec guidance for coding agents to CLAUDE.md and AGENTS.md (committed with the repository)?" Suggest yes: agents in this repository then read the spec before answering questions about a screen and update it after a change, even in sessions where no Canonspec skill loads. Do not pick for them. This is not a `config.mjs` option; step 5 runs it.

From the repository root (the script writes into the current directory), run the script that ships in this skill's own directory. Always pass the choice with `--harness`: without it the script configures `claude` only.

```bash
node <this skill's directory>/scripts/config.mjs init-local --cli "$HOME/.canonspec/runtime/node_modules/.bin/canonspec" --project <id> [--project <id> ...] --harness <claude,codex,opencode> --sync <yes|no>
```

It writes `.canonspec.json` as `{ "version": 1, "mode": "local", "projects": [...], "sync": true | false }` and adds it to `.git/info/exclude`. It checks every input before writing anything. Errors:

- The repository already commits `.canonspec.json` → its team uses a server. Tell the developer; offer Team setup instead. Do not remove the committed file yourself.
- Not inside a git repository → local mode needs one; run it from the repository root.
- Anything else (no project, unknown harness, `--sync` not yes or no) → show the message, fix the input with the developer, run it again.

### 5. Show the result and restart

Show the developer the script's output:

- `written: .canonspec.json (local, listed in .git/info/exclude)`, and `written: <file>` for each user-level file it created or updated. A chosen `codex` harness with no line for `~/.codex/config.toml` means that file was already up to date.
- `ran: claude mcp add-json spec-tool ... --scope local`: the Claude Code entry is in place (an existing one was replaced).
- `skipped: <file or entry> (<reason>). Add this yourself:` followed by a snippet: the script left that config untouched (file not plain JSON, `spec-tool` defined in a form it does not rewrite, or the `claude` command failed). Show the snippet and ask the developer to add it, or to run the `claude mcp` commands it prints. Do not edit the skipped file yourself.

Answered yes to the copy (`--sync yes`) → write the first copy now, before the restart: the command works already. From the repository root, run `~/.canonspec/runtime/node_modules/.bin/canonspec sync` (Windows: the Node form of `windows.md` step 4, with `sync` as its argument). Exit 0 → tell the developer the spec is now in `.canonspec/spec/` for them to commit with their next commit. Any other exit → tell them in one line that the first sync failed and why (its output says), and that the agent writes the copy at its next spec write; setup still goes on. Never retry it in a loop.

Answered yes to the agent guidance → from the repository root, run `~/.canonspec/runtime/node_modules/.bin/canonspec agents-md` (Windows: the Node form of `windows.md` step 4, with `agents-md` as its argument). Show the `created:` / `updated:` / `unchanged:` lines and tell the developer to commit the files. Exit 2 → show the message in one line; setup goes on. To remove the guidance later, run the same command with `--remove`.

There is no export line and nothing to set. Tell the developer to restart the harness or reconnect its MCP servers (in Claude Code, a restart or `/mcp`), then run this skill again to verify. Prefer a restart: it also loads Canonspec's session-start guidance, which starts only in a session opened in a repository with `.canonspec.json` (reconnecting the MCP servers does not load them).

### 6. Verify

Run `listProjects`. Every id in `.canonspec.json` must be in the result.

| Result | Likely cause | Fix |
|---|---|---|
| `spec-tool` tools missing | Harness not restarted, or a skipped entry not added | Add the snippet, restart |
| Connection error, or calls fail | The local server did not start | Run `canonspec status` and `canonspec logs`; show the developer the error lines |
| A configured id is missing | Wrong id, or the project was deleted | `canonspec project list --json`, then rerun step 4 with the right ids |
| HTML design tools say the renderer is still downloading | Chromium is still downloading after the first `init` | Wait a few minutes; `canonspec status` shows the renderer state |
| `spec-tool` fails to start | Node missing or too old | Run `node --version` (Windows: also `where.exe node`). Below 22.12 → the developer switches versions and restarts the harness. Not found → the harness was started before Node was on PATH: quit it fully, then reopen it |

All ids present → tell the developer setup is done. When the `spec-grounding` skill is among your available skills, add that grounding, the drift gate and the audit are now on for this repository, on this machine; otherwise say nothing about them.

When the `spec-grounding` skill is not installed (it is not among your available skills) and the repository has app code (source files beyond config and README) → say one line, once: if they write code here with the agent, installing `canonspec-dev` makes it read the spec before planning, ask before drifting from it and check the work before done (run `npx github:Phucnguyen113/canonspec-kit --dev`: it works for every harness, adds superpowers if it is missing, sets the OpenCode `canonspecDev` option and installs the Codex session-start hook; in Claude Code's own plugin commands, install superpowers first and then `claude plugin install canonspec-dev@canonspec-kit`). It is an offer, never a requirement; do not repeat it if they say no.

Then recommend the next step, once and without a menu. Run `listScreens` for each configured project. Empty for every configured project and the repository has application code (source files beyond config and README), or the developer mentioned a spec file → recommend `canonspec:spec-adopt` (it rebuilds the spec of what already exists). No application code (nothing beyond config and README) in an empty project → recommend `canonspec:spec-authoring`. Anything else (for example a partly filled project) → `canonspec:spec-authoring`, or the next step the developer named.

## Team setup

On Windows, `windows.md` (in this skill's directory) covers Node, the key variable and the restart.

### Bootstrap order

The `spec-tool` MCP server is not connected until the config exists **and** the harness was restarted with the environment variable set. So spec-driver's `listProjects` (`list_projects`) cannot help pick projects on a first setup; it is the check at the end:

1. Collect server, key env var name, project ids and harnesses (steps 1–4).
2. Write the config (steps 5–6).
3. Developer sets the env var and restarts or reconnects the harness (step 7).
4. Verify with `listProjects` (step 8), usually in the new session.
5. Ask a maintainer whether agents may reopen approved screens (step 9).

If `spec-tool` is already connected in this session, you may use `listProjects` in step 3 so they can pick from the list.

### 1. Server URL

Ask for the server's URL, e.g. `https://spec.example.com`, including any subpath (`https://example.com/canonspec`). The script adds `/api/mcp` itself.

No server yet → go back to the first question.

### 2. API key and env var name

Tell the developer: sign in to the web app, open **Settings → API Keys**, create a key, and copy it. They will set it as an environment variable in step 7 (on Windows: `windows.md`, Team key); do not ask them for it.

Env var name: `SPEC_TOOL_KEY` by default. Use a different name (`--key-env`) only when they work with several Canonspec servers and want a key per server. It must be an environment variable name (`^[A-Z_][A-Z0-9_]*$`), never the key itself.

If the developer pastes a key into the chat anyway: do not repeat it, do not use it, do not write it anywhere. Suggest revoking it in Settings → API Keys and creating a new one, since it is now in the chat history.

### 3. Projects

List the projects the key can see. This works when the developer set the key's env var before starting this session:

```bash
node <this skill's directory>/scripts/config.mjs list-projects --server <url> [--key-env <NAME>]
```

The script reads the key from the env var itself and prints `<id>  <name>` lines. Show the names and let the developer pick one or more. A new project → create it in the web app now and run the list again, or call `create_project` after the restart (step 7) and rerun step 5 with its id.

It says the env var is not set → do not ask the developer to set it now; ask for the project id(s) instead. The id is in the web app's URL when a project is open: `…/projects/<projectId>`. It says the server refused the key → the key is wrong or revoked (step 8's `401` row); ask for the ids meanwhile. Could not reach the server → check the URL from step 1.

A repository may list several projects (e.g. a monorepo with an admin app and a user app); grounding searches all of them.

### 4. Harnesses

Ask which harnesses the team uses in this repo: `claude` (`.mcp.json`), `codex` (`.codex/config.toml`), `opencode` (`opencode.json`). Suggest the one you are running in. Always pass the choice with `--harness`: without it the script configures `claude` only.

### 5. Write the config

First ask: "Keep a read-only copy of the spec in this repository (`.canonspec/spec/`, committed with the code)?" Suggest yes: a pull request then shows the spec change next to the code change, and agents can still read the spec when the server is down. With yes, the agent refreshes the copy after its spec writes and when a branch is finished (canonspec:spec-driver, "Repository copy"). Pass the answer as `--sync yes|no`.

Then ask: "Add Canonspec guidance for coding agents to CLAUDE.md and AGENTS.md (committed with the repository)?" Suggest yes: agents in this repository then read the spec before answering questions about a screen and update it after a change, even in sessions where no Canonspec skill loads. Do not pick for them. This is not a `config.mjs` option; step 8 runs it. It needs no key, so if the developer prefers, run step 8's command (`npx -y canonspec-sync@<cliVersion> agents-md`, from the repository root) right now.

From the repository root (the script writes into the current directory), run the script that ships in this skill's own directory:

```bash
node <this skill's directory>/scripts/config.mjs init --server <url> --project <id> [--project <id> ...] [--key-env <NAME>] --harness <claude,codex,opencode> --sync <yes|no>
```

The script checks every input before writing anything. An error (bad URL, bad env var name, no project, unknown harness, `--sync` not yes or no) → show the message, fix the input with the developer, run it again.

### 6. Show the result

Show the developer the script's output:

- `written: <file>` lines: the files created or updated. A chosen `codex` harness with no line for `.codex/config.toml` means that file was already up to date.
- `skipped: <file> (<reason>)` lines: the script left that file untouched (not plain JSON, unexpected shape, or a `spec-tool` entry in a form it does not rewrite). Show the snippet it printed and ask the developer to add it by hand. Do not edit the skipped file yourself.
- The final `export <NAME>=<paste key from Settings → API Keys>` line: the developer runs it themselves with their key in place of the placeholder (adding it to their shell profile is their choice). Never run it for them.

`.canonspec.json` and the MCP config files hold no secret; committing them is up to the developer.

### 7. Restart or reconnect

Tell the developer to set the env var in the shell that starts the harness, then restart the harness or reconnect its MCP servers (in Claude Code, a restart or `/mcp`). The new session picks up `spec-tool`. Prefer a restart: it also loads Canonspec's session-start guidance, which starts only in a session opened in a repository with `.canonspec.json` (reconnecting the MCP servers does not load them). Ask them to run this skill again afterwards to verify.

Tell them what the harness may ask on that restart:

- **Claude Code** asks the developer to approve the servers in a project `.mcp.json` before it connects them. They must approve `spec-tool` (or enable it later in `/mcp`).
- **Codex** loads `.codex/config.toml` only for a trusted project. If Codex has not marked this repository as trusted, it ignores the file and `spec-tool` stays missing.

### 8. Verify

Run `listProjects`. Every id in `.canonspec.json` must be in the result.

| Result | Likely cause | Fix |
|---|---|---|
| `spec-tool` tools missing | Env var not set where the harness started, harness not restarted, a skipped config file not added, the project `.mcp.json` server not approved in Claude Code, or the repository not trusted in Codex | Set the var, add the snippet, approve the server (`/mcp`) or trust the project, restart |
| Connection error | Server down, wrong URL, or the host is not allowed by the server (see the Canonspec repo's `docs/agent-access.md`) | Check the URL in a browser; rerun step 5 with the right one |
| `401` / unauthorized | Key wrong, revoked, or not the one in the env var | New key in Settings → API Keys, set the var again, restart |
| A configured id is missing | Wrong id, or the key's user has no access to that project | Rerun step 5 with the right ids, or ask a project maintainer for access |
| `spec-tool` fails to start | Node missing or too old | Run `node --version` (Windows: also `where.exe node`). Below 22.12 → the developer switches versions and restarts the harness. Not found → the harness was started before Node was on PATH: quit it fully, then reopen it |

All ids present → step 9. Do not say setup is done yet. With `"sync": true` in `.canonspec.json`, first write the first copy of the spec: now, not at step 5, because only now is the key's env var set in this session. From the repository root, run `npx -y canonspec-sync@<cliVersion>` (`cliVersion` as in Local step 1: the `canonspec` plugin's `kit.config.json`, two levels above this skill's directory). Exit 0 → tell the developer the spec is now in `.canonspec/spec/` for them to commit. Exit 2 (or any other failure) → tell them in one line that the first sync failed and why (its output says), and that the agent writes the copy at its next spec write; setup still succeeds. Never retry it in a loop. Then tell the developer once that the team may also check the copy in CI, which is optional and theirs to add: `npx -y canonspec-sync --check` on pull requests only (not on tags or release branches), with an API key stored as a CI secret under the env var named in `.canonspec.json`. It fails when the files under `.canonspec/spec/` are behind the server. Do not add it to their CI yourself.

Answered yes to the agent guidance (and it did not run at step 5) → from the repository root, run `npx -y canonspec-sync@<cliVersion> agents-md`. It needs no key. Show the `created:` / `updated:` / `unchanged:` lines and tell the developer to commit the files. Exit 2 → show the message in one line; setup goes on. To remove the guidance later, run the same command with `--remove`.

### 9. Ask about agents reopening approved screens

Use the `listProjects` result from step 8; do not call it again. A project qualifies when it is in `.canonspec.json`, its `myRoles` has both `maintainer` and `editor`, and its `allowAgentReopen` is `false`. Skip every other project and say nothing about it (the key lacks a role, or it is already on). No project qualifies → go to the last paragraph of this step.

The developer may not know how Canonspec works, so explain the choice in plain words, in the language they are writing in. Ask one question, whether one project qualifies or several. Use this shape, with one `→` line per qualifying project:

```
One more choice, for <project name, or the qualifying project names>. Approved screens are locked: their spec changes only after someone reopens them.
When an approved screen's spec has to change (you ask me to change it, or something I build no longer matches it), I can offer to reopen that screen and update its spec.
I always ask you first, and the screen then waits until a reviewer approves it again.
Right now <this project does | these projects do> not allow that, so I can only leave a note for the reviewer.
→ Allow agents to reopen approved screens in <project name>? (yes / no)
→ Allow agents to reopen approved screens in <next project name>? (yes / no)
```

Stop and wait for the answer. Do not finish setup before it. Take a yes or no for each project; an answer that does not say which projects it covers, when there are several → ask which ones.

- Yes for a project → give the developer that project's own `settingsUrl` and tell them to open it and turn on the option there. Several yeses → one link per project, each next to its project's name. They open the links themselves: do not run `open`, `start` or `xdg-open` on them. Never turn it on yourself: no tool can, on purpose, so that a comment in the app cannot talk an agent into reopening a screen. Only someone with the `maintainer` role, in the app, turns it on.
- No for a project → leave it off. Tell them they can change it later at that project's `settingsUrl`, and give it.

Then tell the developer setup is done. If the `spec-grounding` skill is among your available skills, add that grounding, the drift gate and the audit are now on for this repository; otherwise say nothing about them.

Then recommend the next step, once and without a menu. Run `listScreens` for each configured project. Empty for every configured project and the repository has application code (source files beyond config and README), or the developer mentioned a spec file → recommend `canonspec:spec-adopt` (it rebuilds the spec of what already exists). No application code (nothing beyond config and README) in an empty project → recommend `canonspec:spec-authoring`. Anything else (for example a partly filled project) → `canonspec:spec-authoring`, or the next step the developer named.

## Red flags

| Thought | Reality |
|---|---|
| "I'll ask for the key so I can put it in the config" | Never ask for it, never write the key. Configs name the env var only. Local mode has no key to ask for. |
| "No `--harness` needed, the default is fine" | The default is `claude` only. Always pass every harness the repo uses. |
| "I'll add the export line to their ~/.zshrc for them" | The developer sets the env var. No file gets the key, shell profiles included. |
| "I'll call `listProjects` so they can pick" | On a first team setup it is not connected yet. Run `config.mjs list-projects` (the key stays in the env var), or ask for the ids when the var is not set; verify with `listProjects` after the restart. Locally, use `canonspec project list --json` instead. |
| "The script skipped `.mcp.json`, I'll rewrite it" | Skipped files stay untouched. Give the developer the snippet. |
| "Script printed `written`, setup is done" | Done only after `listProjects` returns every configured id. |
| "They said yes, I'll turn it on for them" | No tool turns it on. Give them the `settingsUrl`; they turn it on in the app. |
| "No need to ask about reopening, they can find the setting" | They do not know it exists. On a team server, ask in step 9 for every project where the key has `maintainer` and `editor` and it is off. |
| "A local `.canonspec.json` should be committed so the team has it" | It points at a server only this machine has. It stays in `.git/info/exclude`. |
| "I'll paste the guidance into CLAUDE.md myself" | Run the command: it writes between markers that later runs update, and handles a CLAUDE.md that imports AGENTS.md. |
| "`init` is taking long, I'll stop it and retry" | The first run sets up the database and takes tens of seconds. Wait for its JSON. |
