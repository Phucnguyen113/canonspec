---
name: setup
description: Use when the person wants to connect a repository to Canonspec (on this machine only, or a team server), change which server, projects or languages it uses, check that the connection works, or set up or maintain the team server itself. Runs in a repository without .canonspec.json, since it creates it. Examples - "kết nối repo này với Canonspec", "cài Canonspec", "Canonspecをセットアップして", "チームサーバーを立てたい", "set up Canonspec here", "the spec tool doesn't connect", "add the Japanese language to the project"
---

# Setup

Connect this repository to Canonspec: write `.canonspec.json` and the harness configs, then check the connection with the CLI. Shared rules: `../spec/reference.md` (read it once the repository is connected). Setting up or maintaining the **team server itself** (a Linux machine over SSH) → `team-server.md` in this directory. On Windows → `windows.md` alongside every step.

**Keys never pass through you.** On a team server the person creates the API key and sets the environment variable themselves. Never ask for the key, print it or write it into any file, a shell profile included; configs name only the variable. Local mode has no key.

## First question

"Use Canonspec on this machine only, or your team's server?" This machine → Local. Team → Team. No team server yet → "Nobody has set up a team server yet: I can help you set one up (`team-server.md`), or you can use Canonspec on this machine only for now." Start neither before they answer; just trying it → suggest local.

`.canonspec.json` exists → show it and ask what they want: check it, change projects or languages, turn the repository copy (`"sync"`) on or off, add or remove the agent guidance in `CLAUDE.md` / `AGENTS.md` (only that → run `agents-md` alone, `--remove` to take it out), or switch mode. `config.mjs` overwrites `.canonspec.json` with exactly what you pass (keeping `designDir`, `qaDir`, `qa` and an unpassed `"sync"`): pass every project id to keep. Local → team: first `claude mcp remove spec-tool --scope local`, and remove the `.canonspec.json` line from `.git/info/exclude` if the team commits the file.

## Local

The `canonspec` command lives in `~/.canonspec/runtime` (usually not on PATH; use the full path `~/.canonspec/runtime/node_modules/.bin/canonspec`). Needs Node 22.12 or newer.

1. **Install or upgrade.** `~/.canonspec/runtime/node_modules/.bin/canonspec version`, and the minimum version this kit needs: `node -p "require('<this skill's directory>/../../kit.config.json').cliVersion"`. "canonspec needs Node 22.12 or newer" → show it and stop. Not found → `npm install --prefix ~/.canonspec/runtime canonspec@latest`. Older than `cliVersion` → `… canonspec upgrade` (never `npm install` over it). Either downloads several hundred MB: a long timeout (10 minutes) or the background; never stop it at 2 minutes and retry. Never `npm install -g` or `npx`.
2. **Start.** `… canonspec init --json` (the first run takes tens of seconds). Its `commands` says whether `cspec` was linked: tell the person they can type `cspec ui --open` (the web UI, signed in) and `cspec status` in a new terminal; `commands.hint` → show that one line to run once; `cspec` in `commands.skipped` → give the full path instead. Never run plain `canonspec ui` for them: it prints a sign-in link with a secret token. A headless browser downloads in the background after the first `init`; designs may wait a few minutes for it.
3. **Projects.** `… canonspec project list --json`; let them pick one or more (a monorepo may have several). New → `… canonspec project create "<name>" --json`.
4. **Config.** Ask which harnesses they use (`claude`, `codex`, `opencode`; suggest the one you run in), whether to keep a read-only copy of the spec in the repository (`.canonspec/spec/`, committed: anyone who can read the repository reads the spec; do not pick for them), and whether to add Canonspec guidance for coding agents to `CLAUDE.md` and `AGENTS.md` (suggest yes). From the repository root:
   ```
   node <this skill's directory>/scripts/config.mjs init-local --cli "$HOME/.canonspec/runtime/node_modules/.bin/canonspec" --project <id> [--project <id> …] --harness <claude,codex,opencode> --sync <yes|no>
   ```
   Always pass `--harness` (the default is `claude` only). It writes `.canonspec.json` (kept out of git through `.git/info/exclude`) and the harness entries. "Already committed" → its team uses a server: offer Team. Any other error → show it, fix the input, run again.
5. **Show the result.** The `written:` and `ran:` lines; a `skipped:` line comes with a snippet: show it and ask them to add it (never edit that file yourself). Copy chosen → `… canonspec sync` now. Guidance chosen → `… canonspec agents-md`; show its lines and tell them to commit the files.
6. **Check.** `… canonspec call list_projects`: every configured id must be listed. Fails → `canonspec status` and `canonspec logs`, show the error lines. Then "Languages" and "Next step" below. Suggest restarting the harness: the session-start guidance loads only in a session opened with `.canonspec.json` present.

## Team

1. **Server URL** (with any subpath; the script adds `/api/mcp`).
2. **Key.** Tell them: in the web app, **Settings → API Keys**, create a key, and keep it for step 6. Variable name `SPEC_TOOL_KEY` unless they use several servers (`--key-env <NAME>`, matching `^[A-Z_][A-Z0-9_]*$`).
3. **Projects.** `node <this skill's directory>/scripts/config.mjs list-projects --server <url> [--key-env <NAME>]` (it reads the key from the variable itself) → let them pick. Variable not set → ask for the project ids (in the web app's URL, `…/projects/<projectId>`). Refused → the key is wrong or revoked.
4. **Harnesses, copy, guidance**: as Local step 4 (suggest yes to the copy: a pull request then shows the spec next to the code).
5. **Config.** `node <this skill's directory>/scripts/config.mjs init --server <url> --project <id> [--project <id> …] [--key-env <NAME>] --harness <claude,codex,opencode> --sync <yes|no>`. Show the `written:` / `skipped:` lines and the final `export <NAME>=…` line: they run it themselves with their key (Windows: `windows.md`, Team key). The files hold no secret; committing them is their call.
6. **Restart.** They set the variable in the shell that starts the harness, then restart it; Claude Code asks them to approve the project's MCP servers, and Codex reads `.codex/config.toml` only in a trusted project. Ask them to say "check the Canonspec setup" in the new session.
7. **Check.** `canonspec call list_projects` (`npx -y canonspec-sync@<cliVersion> call list_projects`): every configured id listed. Unreachable → the URL, or the host not allowed by the server; `401` → a new key, set again, restart; an id missing → wrong id or no access (a project maintainer adds them). Then, with the copy chosen, `npx -y canonspec-sync@<cliVersion>` for the first copy (exit 2 → one line why; setup still succeeds), and mention once that CI may check it (`npx -y canonspec-sync --check` on pull requests, with the key as a CI secret); do not add it yourself. Guidance chosen → `npx -y canonspec-sync@<cliVersion> agents-md`.
8. **Agents reopening approved screens.** For each project where the key has `maintainer` and `editor` and `allowAgentReopen` is false, ask one question, in the person's language:
   ```
   One more choice, for <project names>. Approved screens are locked: their spec changes only after someone reopens them.
   When an approved screen's spec has to change, I can offer to reopen that screen and update its spec.
   I always ask you first, and the screen then waits until a reviewer approves it again.
   Right now <this project does | these projects do> not allow that, so I can only leave a note for the reviewer.
   → Allow agents to reopen approved screens in <project name>? (yes / no)
   ```
   Wait. Yes → give that project's own `settingsUrl` to open and turn it on there; no → it stays off, and give the link for later. They open it themselves; never turn it on yourself (no tool can, on purpose). Then "Languages" and "Next step".

## Languages

The spec is written in the project's languages; the client's language usually comes first (`ja`, then `vi`). Show each configured project's `languages` and `primaryLanguage` from `list_projects` and ask once whether that is right. A change → read it back, then `canonspec call set_project_languages '{"languages":[…],"primaryLanguage":"…"}'`. Refused (only the project's owner or an admin may) → they change it in the app's project settings.

## Next step

One recommendation, no menu. `list_screens` for each project. Empty and the repository has application code, or they mentioned a spec file → the spec skill's adoption (`adopt.md`). Empty and no code → the spec skill, starting with the scope. Otherwise → the spec skill, or what they named. When `canonspec-dev:` skills are not installed and the repository has app code, say once that the `canonspec-dev` plugin (for developers, with superpowers) makes coding agents read the spec before planning: `npx github:Phucnguyen113/canonspec-kit --dev`. An offer, never a requirement.

## Red flags

| Thought | Reality |
|---|---|
| "I'll ask for the key so I can put it in the config" | Never. Configs name the variable only. |
| "No `--harness` needed" | The default is `claude` only. Pass every harness they use. |
| "I'll add the export line to their shell profile" | They set the variable. No file gets the key. |
| "The script skipped `.mcp.json`, I'll rewrite it" | Give them the snippet. |
| "The script printed `written`, setup is done" | Done only after `list_projects` lists every configured id. |
| "They said yes, I'll turn agent reopen on" | No tool can. Give them the `settingsUrl`. |
| "A local `.canonspec.json` should be committed" | It points at this machine only; it stays excluded. |
| "`init` is slow, I'll stop and retry" | The first run takes tens of seconds. Wait. |
