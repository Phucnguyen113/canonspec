# Canonspec Kit

Powered by [superpowers](https://github.com/obra/superpowers) by Jesse Vincent.

Canonspec's agent workflow, as two plugins from one marketplace (`canonspec-kit`):

- the `canonspec` plugin, for everyone: setup, writing and adopting specs, HTML design, and QA. It does not need superpowers.
- the `canonspec-dev` plugin, for agents that write code: it reads the spec before planning, stops on drift and audits before merge. It needs the `canonspec` plugin and superpowers, and installs beside superpowers: in a repository with `.canonspec.json` it adds Canonspec's steps to the superpowers skills at session start. Without `.canonspec.json` it adds nothing, and superpowers behaves as if the plugin were not installed.

Needs a Canonspec server (flows whose MCP tools the server lacks turn themselves off).

This kit is one part of Canonspec, next to the web app, the Figma plugin and the MCP server. Its hooks are adapted from superpowers (MIT, Copyright (c) 2025 Jesse Vincent); superpowers' license ships as `LICENSE.superpowers`.

## Skills

### `canonspec` plugin

| Skill | What it does |
|---|---|
| `canonspec-setup` | Connects the repo to Canonspec on this machine or on the team's server |
| `canonspec-server` | Walks you through installing a team server, showing each command before it runs |
| `spec-authoring` | Builds the spec itself: overview, actors, flows, screens, items |
| `spec-adopt` | Rebuilds the spec of an existing app from its code and spec files |
| `spec-design` | Drafts an HTML design for a screen that has none, or for another of its states |
| `qa-checklist` | Writes acceptance criteria for what QA should test on a screen and exports the checklist file |
| `qa-run` | Runs a screen's checklist in a real browser, records each result with a screenshot, and reports what failed |
| `spec-driver` | Calls the MCP tools for the other skills |

### `canonspec-dev` plugin

| Skill | What it does |
|---|---|
| `spec-grounding` | Reads the spec of the screens a plan touches before brainstorming or planning |
| `spec-drift-guard` | Checks a behavior change against the screen's spec before the code changes |
| `spec-audit` | Checks the screens a finished branch touched against their spec |

Testing in the browser needs one browser tool in the harness, set up once; `qa-run` offers to add Playwright MCP the first time it needs one.

The superpowers skills stay superpowers' own. In a repository with `.canonspec.json`, `canonspec-dev` adds a section to eight of them (brainstorming, writing-plans, executing-plans, subagent-driven-development, systematic-debugging, requesting-code-review, finishing-a-development-branch, verification-before-completion) that points them at the skills above. The `canonspec` plugin's session start only adds a short routing note.

## Install

```sh
npx github:Phucnguyen113/canonspec-kit
```

https://github.com/Phucnguyen113/canonspec-kit is the distribution repo. Its name comes from `distRepo` in `canonspec/kit.config.json`, which the release build fills in here. The installer never installs silently. It prints what will be installed where and asks `Install into <harness> (<scope>)? [y/N]` for each supported harness found on your PATH (default No). Without a terminal it installs nothing unless you pass `--yes`. It does not write any MCP configuration.

It asks once: "Do you use the agent to write code?". No installs the `canonspec` plugin only. Yes installs superpowers first where it is missing, then `canonspec`, then `canonspec-dev`. For Codex it also adds a SessionStart hook per plugin at user level, in `~/.codex/hooks.json` (Codex can also load hooks bundled in a plugin; the kit's Codex plugins turn that off, and whether to switch to it is decided in the Codex trial). Codex asks you to trust the hooks once (`/hooks`). On OpenCode the two plugins are one package: the coding part is switched on by the plugin option `{ "canonspecDev": true }`, which the installer writes for a coding install.

The installer finds an old single-plugin `canonspec-kit` install and offers to remove it (`--remove-old-kit` removes it under `--yes`).

- `--yes`: skip the prompts (the notice is still printed). The code question then takes its default: yes when the single-plugin `canonspec-kit` or `canonspec-dev` is already installed, else no.
- `--dev` / `--no-dev`: answer the code question without asking. `--dev` installs `canonspec-dev` (and superpowers where missing); `--no-dev` installs `canonspec` only.
- `--only claude,codex,opencode`: only these harnesses.
- `--scope user|project`: default `user`. `project` installs into the current repo (Claude Code and `./opencode.json`); Codex has no project scope and is skipped.
- `--dry-run`: print the plan only.
- `--remove-old-kit`: with `--yes`, remove an old install of this kit from before the two plugins (the single `canonspec-kit` plugin, which the new plugins replace, or the superpowers fork kits, which duplicate the superpowers skills), once the new plugins are installed in that harness. Without `--yes` the installer asks instead, after you agree to install.

Claude Code can also install from inside the app. The `canonspec` plugin first; developers who write code with the agent add `canonspec-dev` too, with superpowers installed first (this way does not add superpowers):

```text
/plugin marketplace add Phucnguyen113/canonspec-kit
/plugin install canonspec@canonspec-kit
/plugin install canonspec-dev@canonspec-kit
```

The installer never uninstalls, disables or changes superpowers. [`canonspec/docs/harness-install.md`](canonspec/docs/harness-install.md) lists the exact commands per harness, where each comes from and what was tried for real, and how to uninstall the kit.

In Claude Code the `canonspec-dev` plugin also registers a Stop hook. When the agent changed app code and is about to finish without writing the spec, it is asked once to update the spec or say why not (one line starting "No spec change:"); it asks once per change. In a resumed session (`claude --resume`), only changes made after the resume count. To turn it off for a repository, set `"specUpdateCheck": false` in `.canonspec.json`. Files rewritten by other tools between turns (format-on-save, code generators) count as changes and can trigger one ask.

## Setup

In a project repo, ask your agent to run the `canonspec-setup` skill. Its first question is "this machine only, or your team's server?"

- **This machine only (local):** nothing to run or sign up for. The skill installs the `canonspec` command into `~/.canonspec/runtime` (once per machine), starts it, creates or picks a project, and connects your harness through `canonspec mcp`, which starts the local server whenever the harness needs it. There is no API key. `.canonspec.json` and the MCP entry stay private to you: the file is listed in `.git/info/exclude`, Claude Code gets a local-scope entry, and Codex and OpenCode get a user-level one. Needs macOS, Linux or Windows x64 and Node 22.12 or newer (on Windows the skill can install a per-user Node, no admin, when none is installed; an older Node gets an error with how to switch), and the `canonspec` npm package, so it works once that package is released. Commands: `apps/cli/README.md` in the Canonspec monorepo.
- **Team's server:** no server yet → whoever sets it up asks their agent to run the `canonspec-server` skill. It walks them through `canonspec serve` on a Linux server they reach over SSH (DNS, ports, GitHub OAuth App, HTTPS), showing each server command and asking before it runs. The GitHub client secret never passes through the agent: the person types it into the wizard's hidden prompt in their own terminal. Team setup also works on Windows, including ARM64; the server itself is Linux only. Once the server is up, each member's setup writes `.canonspec.json` (server URL, name of the env var that holds your API key, project ids) and a project-level MCP config for your harness. The key itself is never written to a file; export it in the env var (default `SPEC_TOOL_KEY`).

Setup also asks "Keep a read-only copy of the spec in this repository?" (the default is yes for a team's server; for this machine only it asks, and warns that the copy becomes part of the repository, and is public if the repository is). The answer is stored as `"sync": true` or `"sync": false` in `.canonspec.json` (a script can pass `--sync yes|no` to the setup script's `init` or `init-local`), and setup writes the first copy into `.canonspec/spec/`. With `"sync": true` the agent runs `canonspec sync` after it writes to the spec and when it finishes a branch, and when the server is unreachable it reads `.canonspec/spec/` instead. Details: `apps/cli/README.md`.

Restart the harness afterwards, then run the skill again to verify the connection.

## Supported harnesses

Claude Code, Codex and OpenCode. superpowers supports more harnesses; these plugins do not.

## Evals

Scenario evals run a headless agent against a fake Canonspec server. They are manual, cost model tokens, and are not part of the test suite. See [`canonspec/evals/README.md`](canonspec/evals/README.md) (in the Canonspec monorepo; evals are not shipped in this repo).

## Superpowers version

The superpowers release this kit is tested with is `superpowers.testedTag` in [`canonspec/kit.config.json`](canonspec/kit.config.json). A weekly job in the Canonspec monorepo (`.github/workflows/canonspec-kit-upstream.yml`) checks the latest superpowers release and fails when a skill the kit extends, or a phrase its sections rely on, is gone. The phrases are `ANCHORS` in `apps/canonspec-kit/canonspec/release/check-upstream.mjs`; to run the check by hand there: `node apps/canonspec-kit/canonspec/release/check-upstream.mjs <superpowers checkout>`.

## Releasing (maintainers)

Pushing a tag `canonspec-kit-v<version>` to the Canonspec monorepo runs `.github/workflows/canonspec-kit-release.yml`. It runs the kit tests, builds `dist/` with `canonspec/release/build-dist.mjs`, and pushes it as a commit and a `v<version>` tag to the distribution repo. It needs:

- repository variable `CANONSPEC_KIT_DIST_REPO`: the distribution repo as `owner/name`;
- repository secret `CANONSPEC_KIT_DIST_DEPLOY_KEY`: private half of a deploy key with write access to that repo.

If either is missing the workflow fails with a message and pushes nothing.
