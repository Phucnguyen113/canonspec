# Canonspec Kit

The `canonspec-dev` plugin extends [superpowers](https://github.com/obra/superpowers) by Jesse Vincent.

Canonspec's agent workflow, as two plugins from one marketplace (`canonspec-kit`):

- the `canonspec` plugin, for BrSE and QA (and anyone writing a spec): it stands alone, without superpowers. The person talks naturally, in Vietnamese, Japanese or English; at session start the plugin tells the agent which skill fits what they say, and adds the project's current state (`canonspec brief`: open questions, answers not applied, NG tests, criteria to re-check, open change requests).
- the `canonspec-dev` plugin, for agents that write code: it reads the spec before planning, stops on drift and audits before merge. It needs the `canonspec` plugin and superpowers, and installs beside superpowers: in a repository with `.canonspec.json` it adds Canonspec's steps to the superpowers skills at session start. Without `.canonspec.json` it adds nothing. It is frozen: kept working, not extended.

Needs a Canonspec server and its `canonspec` CLI, which is how the skills reach it (`canonspec call <operation>`, `canonspec checklist …`). The MCP server stays for clients without a shell.

This kit is one part of Canonspec, next to the web app, the Figma plugin, the CLI and the MCP server. Its hooks are adapted from superpowers (MIT, Copyright (c) 2025 Jesse Vincent); superpowers' license ships as `LICENSE.superpowers`.

## Skills

### `canonspec` plugin

By the person's job, not by tool. Rules every skill shares (the CLI, resolving a screen, read before write, read-back, failures, secrets) are in `skills/spec/reference.md`.

| Skill | The person says… | What it does |
|---|---|---|
| `spec` | "viết spec màn đăng nhập", "この画面の仕様を書いて", "adopt this app" | Writes or changes screens' specs (overview, flows, items, rules, AC), draws HTML designs (`design.md`), brings in an existing app or spec file (`adopt.md`) |
| `client-qa` | "khách trả lời Q-3 rồi…", "お客様から回答が来ました" | Questions to the client and their answers (pasted mail, chat or a returned Q&A sheet); applies them to the spec and closes them with a resolution; the Q&A sheet and 画面設計書 for the client |
| `test-cases` | "この画面のテストケースをうちのテンプレートで作って" | Test cases in the team's own checklist template: reads the template once (`canonspec checklist inspect`), saves the column mapping as a profile, writes rows from the AC plus extra viewpoints, exports with `canonspec checklist export` |
| `test-run` | "test giúp màn đăng nhập trên trình duyệt" | Runs checklist rows in a real browser and writes each result into the file (`canonspec checklist update`) |
| `test-results` | "QA gửi file kết quả test đây: qa/result.xlsx" | Imports a filled checklist (dry run, report, then import), and follows up NG rows with no AC and rows written against an older spec |
| `change-request` | "the client changed the approval rule on EXP_002" | Changes approved screens, flows or shared rules through a change request (or a one-screen reopen), with one confirmation block |
| `setup` | "kết nối repo với Canonspec", "set up Canonspec" | Connects the repository (this machine or a team server), its projects and languages; installs a team server (`team-server.md`) |

### `canonspec-dev` plugin

| Skill | What it does |
|---|---|
| `spec-grounding` | Reads the spec of the screens a plan touches before brainstorming or planning |
| `spec-drift-guard` | Checks a behavior change against the screen's spec before the code changes |
| `spec-audit` | Checks the screens a finished branch touched against their spec |

Testing in the browser needs one browser tool in the harness, set up once; `test-run` offers to add Playwright MCP the first time it needs one.

The superpowers skills stay superpowers' own. In a repository with `.canonspec.json`, `canonspec-dev` adds a section to eight of them (brainstorming, writing-plans, executing-plans, subagent-driven-development, systematic-debugging, requesting-code-review, finishing-a-development-branch, verification-before-completion). The `canonspec` plugin's session start adds the routing note (who the kit is for, phrase → skill) and the project brief.

## Install

```sh
npx github:{{distRepoSlug}}
```

{{distRepo}} is the distribution repo. Its name comes from `distRepo` in `canonspec/kit.config.json`, which the release build fills in here. The installer never installs silently. It prints what will be installed where and asks `Install into <harness> (<scope>)? [y/N]` for each supported harness found on your PATH (default No). Without a terminal it installs nothing unless you pass `--yes`. It does not write any MCP configuration.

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
/plugin marketplace add {{distRepoSlug}}
/plugin install canonspec@canonspec-kit
/plugin install canonspec-dev@canonspec-kit
```

The installer never uninstalls, disables or changes superpowers. [`canonspec/docs/harness-install.md`](canonspec/docs/harness-install.md) lists the exact commands per harness, where each comes from and what was tried for real, and how to uninstall the kit.

In Claude Code the `canonspec-dev` plugin also registers a Stop hook. When the agent changed app code and is about to finish without writing the spec, it is asked once to update the spec or say why not (one line starting "No spec change:"); it asks once per change. In a resumed session (`claude --resume`), only changes made after the resume count. To turn it off for a repository, set `"specUpdateCheck": false` in `.canonspec.json`. Files rewritten by other tools between turns (format-on-save, code generators) count as changes and can trigger one ask.

## Setup

In a project repo, ask your agent to set up Canonspec (the `setup` skill: "set up Canonspec", "kết nối repo với Canonspec"). Its first question is "this machine only, or your team's server?"

- **This machine only (local):** nothing to run or sign up for. The skill installs the `canonspec` command into `~/.canonspec/runtime` (once per machine), starts it, creates or picks a project, and writes `.canonspec.json` (kept out of git through `.git/info/exclude`). There is no API key. Needs macOS, Linux or Windows x64 and Node 22.12 or newer (on Windows the skill can install a per-user Node, no admin). Commands: `apps/cli/README.md` in the Canonspec monorepo.
- **Team's server:** no server yet → whoever sets it up asks their agent to set one up (the `setup` skill's `team-server.md`): `canonspec serve` on a Linux server they reach over SSH, each command shown and confirmed first; the GitHub client secret never passes through the agent. Each member's setup then writes `.canonspec.json` (server URL, the name of the env var that holds their API key, project ids). The key itself is never written to a file. On a team server the skills run the CLI as `npx -y canonspec-sync@<cliVersion>` unless `canonspec` is installed.

Setup also asks about a read-only copy of the spec in the repository (`.canonspec/spec/`, `"sync"` in `.canonspec.json`), agent guidance in `CLAUDE.md` / `AGENTS.md`, and the project's languages. It checks the connection with `canonspec call list_projects`.

The session-start brief runs `canonspec brief --quiet` from the local runtime (`~/.canonspec/runtime`, or `CANONSPEC_HOME`) with a 6-second limit and prints nothing on any failure; a team member without the runtime installed gets the routing note only.

## Supported harnesses

Claude Code, Codex and OpenCode. superpowers supports more harnesses; these plugins do not.

## Evals

Scenario evals run a headless agent against a fake Canonspec server. They are manual, cost model tokens, and are not part of the test suite. See [`canonspec/evals/README.md`](canonspec/evals/README.md) (in the Canonspec monorepo; evals are not shipped in this repo).

## Superpowers version

Only `canonspec-dev` needs superpowers (`superpowersFor` in `canonspec/kit.config.json`). The superpowers release it is tested with is `superpowers.testedTag` in [`canonspec/kit.config.json`](canonspec/kit.config.json). A weekly job in the Canonspec monorepo (`.github/workflows/canonspec-kit-upstream.yml`) checks the latest superpowers release and fails when a skill the kit extends, or a phrase its sections rely on, is gone. The phrases are `ANCHORS` in `apps/canonspec-kit/canonspec/release/check-upstream.mjs`; to run the check by hand there: `node apps/canonspec-kit/canonspec/release/check-upstream.mjs <superpowers checkout>`.

## Releasing (maintainers)

Pushing a tag `canonspec-kit-v<version>` to the Canonspec monorepo runs `.github/workflows/canonspec-kit-release.yml`. It runs the kit tests, builds `dist/` with `canonspec/release/build-dist.mjs`, and pushes it as a commit and a `v<version>` tag to the distribution repo. It needs:

- repository variable `CANONSPEC_KIT_DIST_REPO`: the distribution repo as `owner/name`;
- repository secret `CANONSPEC_KIT_DIST_DEPLOY_KEY`: private half of a deploy key with write access to that repo.

If either is missing the workflow fails with a message and pushes nothing.
