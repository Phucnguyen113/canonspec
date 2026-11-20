<div align="center">

<img src="docs/images/readme/logo.svg" width="72" height="72" alt="Canonspec logo">

# Canonspec

**The living spec of your product, pinned to its screens, readable by your team and your coding agent.**

[![npm](https://img.shields.io/npm/v/canonspec?color=10b981&label=npm)](https://www.npmjs.com/package/canonspec)
[![CI](https://github.com/Phucnguyen113/canonspec/actions/workflows/ci.yml/badge.svg)](https://github.com/Phucnguyen113/canonspec/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-10b981)](LICENSE)
![Node 22.12+](https://img.shields.io/badge/node-%E2%89%A522.12-339933)
![macOS | Linux | Windows](https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-lightgrey)

[Why](#why-canonspec) · [Quick start](#quick-start) · [For your agent](#for-your-coding-agent) · [Web app](#in-the-web-app) · [Team server](#team-server) · [Docs](#documentation) · [Tiếng Việt](README.vi.md)

<img src="docs/images/readme/viewer-en.png" alt="Clicking the password field of a sign-up screen opens its spec: required, 8 to 72 characters, the error messages. The rest of the screen is dimmed." width="900">

</div>

## Why Canonspec

### superpowers gives the agent a process

[superpowers](https://github.com/obra/superpowers) by Jesse Vincent teaches a coding agent the way a careful engineer works. Its skills fire on their own, in this order:

1. **brainstorming** asks what you want and why, plays its understanding back, and writes a design document.
2. **using-git-worktrees** opens an isolated branch and checks that the tests pass before any change.
3. **writing-plans** breaks the work into tasks of a few minutes each, with exact files, code and checks.
4. **subagent-driven-development** gives each task to a fresh subagent and reviews the result before the next one.
5. **test-driven-development** makes every change start from a failing test.
6. **requesting-code-review** reviews the work against the plan between tasks.
7. **finishing-a-development-branch** runs the tests again and offers to merge, open a PR or discard.

The result is code that does what the developer and the agent agreed on in chat.

### Client work has a source of truth outside the repo

superpowers is code-first. The design document from brainstorming describes the code to write, and the developer is the one who approves it. In a company that builds software for clients, most of those decisions were made before the developer arrived. The client approved a set of screens. Each screen has a spec that says, field by field, what is required, the limits, the error messages and what happens on click. Developers build to that spec, QA tests against it, and the client accepts the work by comparing the two.

superpowers has no idea those documents exist. A feature can be well planned and fully tested and still contradict a screen the client approved, and the first person to notice is QA or the client. The spec does not make checking easy either. It usually sits in a spreadsheet next to a design file, so the reader of row 14 ("Password: required, 8 to 72 characters") has to work out which box on which screen it means, and the copies drift apart as the spec changes.

### Your own product: the rules live in chat

Not everyone has a client. When you build your own product with an agent, you decide how it works, and those decisions pile up over weeks: who may cancel a booking and until when, which fields a form needs, what an empty list shows. They get settled in chat, in a design document or in your head, and a new session starts without them. An agent adding a feature a month later has no way to know it breaks a rule you settled in the first week, and you find out when something you thought was done stops working.

### Canonspec gives the spec one home

Whether the decisions come from a client or from you, Canonspec keeps them in one place. Each spec item is pinned to the part of the design it describes, written in the project's languages (English, Vietnamese, Japanese and more), and approved screen by screen. A client opens the same spec as an HTML file and clicks through it. Canonspec Kit adds Canonspec to each step of the superpowers process, so the agent reads the spec before it plans, stops when a change would contradict it, and checks the branch against it before you merge.

| Reader | What they get |
|---|---|
| 🧑‍💻 **You, building your own product** | The rules you settled, kept screen by screen, which your agent reads before every change. One command on your machine, no account |
| 🧑‍💼 **The team writing the spec** (BrSE, PM, BA, designer) | A web app to pin items to designs, write them in one or more languages and review screen by screen; the Q&A with the client in one place |
| 🧪 **QA** | The test specification built from the acceptance criteria, as an Excel workbook; the results come back into Canonspec, and criteria the spec outgrew are flagged |
| 📨 **The client** | The screen specification, the test specification and the Q&A sheet as Excel workbooks in their language, or one HTML file per screen that opens offline |
| 🤖 **The coding agent** (Claude Code, Codex CLI, OpenCode) | An MCP server with the same specs and designs, and skills that check its plan and its branch against them |

## For offshore teams

In client work the documents are the contract: the client approves a screen specification, asks and answers through a Q&A sheet, and accepts the work against a test specification. They live in Excel. Canonspec keeps them in one place and the agent does the paperwork:

| Document | What Canonspec does |
|---|---|
| 画面設計書 (screen specification) | One workbook: screen list, a sheet per screen with the numbered design image, every item (the importer's columns, so it imports back), business rules, change history. `canonspec excel --kind spec` |
| 質問管理表 (Q&A sheet) | While writing the spec the agent files what the requirement leaves open as questions (Q-n) instead of guessing. Send the open ones as Excel (`canonspec excel --kind qa --open-only`), import the client's filled-in copy (`canonspec qa-import <file>`); the agent applies each answer to the spec and closes the question. Open questions show on the screen list and in the spec the coding agent reads, as "not decided yet". |
| テスト仕様書 (test specification) | One row per acceptance criterion with result, date, tester and bug columns and a live summary (`canonspec excel --kind test`). QA's results import back (`canonspec test-import <file>`): failing criteria show on the screen list and in the spec the coding agent reads. A criterion written before its item's spec changed is flagged for review. |

The same files download from the project's export page and Q&A page. Wording follows the project's primary language (Japanese, Vietnamese or English).

## At a glance

<table>
<tr>
<td width="50%" valign="top">

### 📍 The spec sits on the design
Click a field and its rules open next to it while the rest of the screen dims. Rules that belong to the whole screen are business rules (`BR-n`), and a rule used on many screens is written once as a shared spec (`CS-xx`).

</td>
<td width="50%" valign="top">

### 🤖 The agent follows the approved spec
It reads the screens before planning, stops before code contradicts them, and audits the branch before merge. It never decides on its own that the spec is wrong.

</td>
</tr>
<tr>
<td valign="top">

### 🎨 No designer required
The agent can draft a screen as an HTML file in your repo. After you approve it, Canonspec renders it and the spec items are pinned to it. Figma frames and plain images work too.

</td>
<td valign="top">

### 📦 One file for the client
Each export carries its own viewer, every language of the project and the design images, so it works from an email attachment with no server behind it.

</td>
</tr>
<tr>
<td valign="top">

### ⚡ One command on your machine
On macOS, Linux or Windows it needs Node.js and nothing else: no Docker, no database to install, no account. Data stays in `~/.canonspec/` (`%USERPROFILE%\.canonspec` on Windows) and every port listens on `127.0.0.1` only.

</td>
<td valign="top">

### 👥 One command for a team server
`canonspec serve` sets up HTTPS, GitHub sign-in and a systemd service on a Linux machine, so the team reviews and comments in one place.

</td>
</tr>
</table>

## How it works

```mermaid
flowchart LR
    D["Design<br/>HTML file · Figma frame · image"] --> S["Spec items<br/>pinned to regions<br/>in the project's languages"]
    S --> R{"Review<br/>draft → approved"}
    R --> E["HTML export<br/>for the client"]
    R --> M["MCP server"]
    M <--> A["Coding agent<br/>Canonspec skills (+ superpowers for code)"]
    A -. "drafts HTML designs,<br/>writes spec items" .-> S
```

## Quick start

You need macOS, Linux or Windows x64, [Node.js](https://nodejs.org) 22.12 or newer, and Claude Code, Codex CLI or OpenCode. On Windows ARM64, only team setup works. The team server (`canonspec serve`) runs on Linux only.

**1. Install Canonspec Kit** once per computer. It asks "Do you use the agent to write code?": No installs the `canonspec` plugin (setup, specs, design, QA); Yes also installs `canonspec-dev` (reads the spec before planning, stops on drift, audits before merge) beside your superpowers, and installs superpowers where it is missing. It shows what it will install and asks before touching each agent it finds. `--dev` / `--no-dev` answer the question for scripts.

```bash
npx github:Phucnguyen113/canonspec-kit
```

**No Node on Windows yet?** Install the LTS version from [nodejs.org](https://nodejs.org) and run the command above. Or, in Claude Code, install the kit from inside the app:

```text
/plugin marketplace add Phucnguyen113/canonspec-kit
/plugin install canonspec@canonspec-kit
/plugin install canonspec-dev@canonspec-kit   # only if the agent writes code here
```

Installed this way, nothing adds superpowers, so install superpowers before `canonspec-dev` if you don't have it (see [its README](https://github.com/obra/superpowers)). The setup in step 2 installs Node 22 for your Windows user, with no administrator rights.

**2. Open your project in your agent and ask:**

> Set up Canonspec for this repo.

When it asks *"this machine only, or your team's server?"*, answer **this machine only**. The agent installs the `canonspec` command, starts it, asks you to pick or name a project and connects itself. The first run downloads a few hundred MB, so give it a few minutes.

**3. Start a new session of your agent** (in Claude Code, quit and run `claude` again, or run `/clear`) and ask for the setup once more. This time it checks that the connection works. Don't use `claude --continue` or `/mcp` for this: they keep the old session, which started before the repo had `.canonspec.json` and so runs without Canonspec's steps.

**4. Open the web app:**

```bash
cspec ui --open
```

`cspec` is short for `canonspec`. If your shell can't find it yet, use `~/.canonspec/runtime/node_modules/.bin/canonspec`. On Windows, open a new PowerShell or Command Prompt window first: setup puts `cspec` and `canonspec` in `%APPDATA%\npm`, and windows opened before that don't see them. The link signs this browser in, so there is no password to remember. Canonspec starts when your agent needs it and stops after 30 minutes of no use.

Prefer to skip the agent? `npx canonspec init` installs and starts it directly. Every command, backups and uninstalling are in [`apps/cli/README.md`](apps/cli/README.md).

## For your coding agent

Keep your superpowers, add Canonspec. Canonspec Kit is two plugins. The `canonspec` plugin needs nothing else: it brings the setup, spec, design and QA skills. The `canonspec-dev` plugin needs `canonspec` and [superpowers](https://github.com/obra/superpowers): in a repo that has a `.canonspec.json` file (the setup writes it) it adds Canonspec's steps to the superpowers skills at the start of each session (a new session, `/clear` or `/compact`; a resumed session keeps what it started with). You keep the same process, and each step now looks at the screens. Outside a repo with `.canonspec.json` nothing changes: superpowers works as if the kit were not installed.

| Step in superpowers | What the agent now does |
|---|---|
| **brainstorming**, **writing-plans** | `spec-grounding` reads the spec of every screen the work touches, tells you what it already decides and asks only about what it leaves open. Your answers go back into Canonspec as draft items. A gap on a screen that is already in review becomes a comment on the item and a risk noted in the plan. |
| A product or feature with no spec yet | `spec-authoring` drafts the scope, actors, flows and screen list, reads them back to you and writes nothing before your yes. Then it asks whether the UI should follow designs or go code-first. |
| An existing app or spec document | `spec-adopt` reads the code and spec files, drafts the screens and flows, reads them back to you and writes nothing before your yes. |
| A screen with no design | `spec-design` writes the screen as an HTML file in your repo (`design/screens/<code>.html`), lets you preview it, and pushes it only after you approve. The server pins the spec items to it, and a reviewer with fresh context checks those pins before they are confirmed. |
| **subagent-driven-development**, **test-driven-development**, debugging, plain requests | `spec-drift-guard` runs before code changes how a screen behaves. It compares the result with the screen's spec, and when they disagree it stops before editing anything. |
| **requesting-code-review**, **finishing-a-development-branch** | `spec-audit` compares the code of every screen the branch touched with its spec. It is advisory and never blocks a merge. It catches what got past the guard: edits made by hand, sessions without the server, older code. |

When the agent finds a conflict, it shows this and waits for you:

```text
⚠ This request drifts from the spec of AUTH-02 (Sign up):
  Spec [6. Password (candidate)]: Required, 8 to 72 characters, at least one letter and one digit
  Request                      : allow passwords of 6 characters
→ (1) Do the request and update the spec
  (2) Follow the spec, drop the request
  (3) Stop and ask BrSE/PM first
```

The developer chooses, and BrSE or PM decide the spec through review. A few rules hold everywhere:

- Screens in review or approved are locked. The agent writes nothing there and leaves a comment instead.
- A shared spec is never edited from a screen.
- Pins the agent confirmed are marked "Agent-confirmed" so a person looks at them before review.
- Spec text is written in the project's source language, and the agent never translates existing text.

<details>
<summary><b>The MCP server</b>: what any MCP client can do, with or without the kit</summary>

<br>

Canonspec serves MCP at `/api/mcp` on a team server, or through `canonspec mcp` on your machine. Its tools cover:

| Area | Tools |
|---|---|
| Reading | `list_projects`, `list_screens`, `get_screen_spec`, `search_spec`, `get_related_specs`, `get_project_overview`, `list_flows`, `get_flow`, `list_acceptance_criteria`, `export_spec_files` |
| Designs | `get_design_image`, `get_design_image_annotated`, `create_design_from_html`, `replace_design_html`, `preview_design_html`, `get_design_html`, `list_design_candidates`, `confirm_anchors` |
| History | `list_screen_versions`, `list_design_revisions`, `diff_design_revisions`, `diff_screen_spec` |
| Change requests | `list_change_requests`, `get_change_request`, `create_change_request`, `submit_change_request`, `approve_change_request`, `reject_change_request` and 5 more |
| Writing | `create_screen`, `write_screen_spec`, `create_spec_item`, `update_spec_item`, `create_shared_spec`, `link_shared_spec`, `create_flow`, `set_flow_steps`, `create_acceptance_criteria`, `add_node_comment` |

Every spec change is kept as a screen version (changes by the same person and tool within 10 minutes are grouped); `get_screen_spec` with `version` or `at` returns the screen as it was. `write_screen_spec` writes a screen's sections, new items (with their section and spec) and edits in one all-or-nothing call; `create_spec_item` also takes `sectionId` and `spec` for a single item. `preview_design_html` renders without saving, and `maxImages: 0` returns only its JSON checks (it still counts as a render). Replacing a design keeps its spec items pinned and reports any that moved or need a second look. Writes need the editor role and are refused on approved screens. Connecting a client by hand: [`docs/agent-access.md`](docs/agent-access.md). `export_spec_files` is read-only; to keep a copy of the spec in your repository, run `canonspec sync` (details in [`apps/cli/README.md`](apps/cli/README.md)). Changes to approved spec go through change requests: a group of screens, flows and shared specs changed for one reason and reviewed as one (`create_change_request`, `submit_change_request`, `approve_change_request`, `reject_change_request`, `get_change_request` and the rest). The reason is kept, every history row carries the `CR-n` code, and `get_change_request` returns a page link to look at; the web pages only show change requests, your agent makes the changes on them. `canonspec sync` copies each one to `changes/CR-<n>.md` in the spec folder. To tell coding agents in the repository how to use Canonspec, run `canonspec agents-md` (or `npx -y canonspec-sync agents-md`): it adds a short marked section to `CLAUDE.md` and `AGENTS.md`.

</details>

### Skills in the kit

| Skill | What it does |
|---|---|
| `canonspec-setup` | Connects the repo to Canonspec on this machine or on the team's server |
| `canonspec-server` | Walks you through installing a team server, showing each command before it runs |
| `spec-grounding` | Reads the spec of the screens a plan touches before brainstorming or planning |
| `spec-authoring` | Builds the spec itself: overview, actors, flows, screens, items |
| `spec-adopt` | Rebuilds the spec of an existing app from its code and spec files |
| `spec-design` | Drafts an HTML design for a screen that has none, or for another of its states |
| `spec-drift-guard` | Checks a behavior change against the screen's spec before the code changes |
| `spec-audit` | Checks the screens a finished branch touched against their spec |
| `qa-checklist` | Writes acceptance criteria for what QA should test on a screen and exports the checklist file |
| `qa-run` | Runs a screen's checklist in a real browser, records each result with a screenshot, and reports what failed |
| `spec-driver` | Calls the MCP tools for the other skills |

Testing in the browser needs one browser tool in the harness, set up once; `qa-run` offers to add Playwright MCP the first time it needs one.

The kit never uninstalls, disables or changes superpowers. Installer options: [`apps/canonspec-kit/canonspec/README.md`](apps/canonspec-kit/canonspec/README.md).

### Benchmark

Before the kit was rebuilt to sit beside superpowers, both versions were measured on the same 39 scenarios: a coding agent works in a small shop app against a Canonspec MCP server that holds the screens' specs, and each run is checked automatically (which tools it called, in what order, which files it changed), plus a judge model that does not know which version it is grading. Every scenario ran 5 times per version and per model.

| Model | Previous kit (a fork of superpowers) | Canonspec Kit (beside superpowers) |
|---|---|---|
| Claude Haiku | 91% (178/195) | 90% (175/195) |
| Claude Sonnet | 94% (184/195) | 98% (192/195) |
| Claude Opus | 96% (187/195) | 98% (192/195) |

- **Long sessions** (a plan written six turns after brainstorming, a drift found inside a subagent, a session after `/compact`): 76% → 89% over the three models.
- **Repositories that don't use Canonspec**: the kit stayed out of the way in 15 of 15 runs (it loaded no Canonspec skill and called no spec tool), against 13 of 15 for the previous kit.
- No scenario was significantly worse on any model after a Holm correction. The only difference close to significance favours the new kit (Sonnet, p = 0.053).

The first round of this benchmark found two defects in the new kit, which were fixed and measured again before these numbers. The scenarios, the decision rule and every run's result are in [`apps/canonspec-kit/canonspec/evals/benchmark/`](apps/canonspec-kit/canonspec/evals/benchmark/README.md) ([full results](apps/canonspec-kit/canonspec/evals/benchmark/RESULTS-main2.md)). These numbers compare the two kits; they do not measure an agent without Canonspec.

## In the web app

<img src="docs/images/readme/curate-en.png" alt="The curate page: a sign-up design with numbered regions on the left, the list of spec items with their status on the right." width="100%">

<p align="center"><sub>Pinning spec items to an HTML design. The tabs above the design are the screen's states: the company form, an invitation link, error cases.</sub></p>

**Writing specs**
- Pin an item by clicking the design, or draw the region by hand. Items with nothing to point at belong to the whole screen.
- Several designs per screen for its states: popups, tooltips, error cases.
- Designs from an HTML file, a Figma frame or an uploaded image.
- Acceptance criteria per item, and flows that link screens in order.
- Bulk import from Excel, matched to the design automatically.
- Each project picks the languages its spec is written in: English by default, plus Vietnamese, Japanese, Korean, Chinese, Thai, Indonesian, French, German or Spanish.

**Designs and history**
- Replacing an HTML design keeps the items pinned where they were.
- Every replace or Figma resync records a revision. Compare two side by side, see what changed since the screen was approved, and restore an older HTML design.

**Review**
- Each screen goes draft → review → approved, and approval locks its spec.
- Comment threads on items, and a version history of spec content with diff and restore.
- Change requests: why approved spec changed, which screens, flows and shared specs it touched, and who approved it.
- Live presence on a screen. An edit that would overwrite someone else's change is stopped.

**Reading and sharing**
- Explore mode (click the design) or table mode (read it like a document), in any of the project's languages.
- Every screen has a Curate | View switch, so going from editing to reading the result is one click.
- Export one screen, or the whole project as a ZIP with an index page and previous/next links between screens.
- Dark theme by default, with light and system options. The interface is in English, Vietnamese or Japanese.

<img src="docs/images/readme/table-en.png" alt="Table mode: the design on the left, every spec item of the screen on the right with type, required flag, limits and error messages." width="100%">

## Team server

One person sets it up on a Linux machine with systemd and Node.js 22.12+. It needs a domain pointing at the machine, ports 80 and 443 open, and a GitHub OAuth App for sign-in. Run it as a normal user with `sudo`, not as root:

```bash
npm install --prefix ~/.canonspec/runtime canonspec@latest
~/.canonspec/runtime/node_modules/.bin/canonspec serve --domain spec.example.com
```

The wizard sets up HTTPS, sign-in, the database and a service that comes back after a reboot. HTML designs need Docker on the server. You can also ask your agent to do it with you through the `canonspec-server` skill; it never asks for your GitHub client secret, which you type into the wizard yourself.

Each team member then runs the [quick start](#quick-start), answers **your team's server** and gives its address. Members can be on macOS, Linux or Windows, Windows ARM64 included; only the server needs Linux. Full guide, including running behind your own nginx: [`docs/deployment.md`](docs/deployment.md).

## Run from source

<details>
<summary>For working on Canonspec, or for setups the CLI doesn't cover (a subpath behind your own proxy, a server without systemd)</summary>

<br>

Requirements: Node.js 22+, pnpm 11+, Docker with Docker Compose, Git.

```bash
pnpm install
docker compose up -d
cd apps/web && cp .env.example .env && pnpm prisma migrate dev && pnpm prisma db seed
cd ../..
pnpm dev
```

The app runs at `http://localhost:3000`, which opens in your browser's language if it is Vietnamese or Japanese and in English (`/en`) otherwise. For GitHub sign-in, set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` and `ADMIN_GITHUB_LOGINS` in `apps/web/.env`.

HTML designs need the renderer container:

```bash
docker compose up -d --build renderer   # listens on 127.0.0.1:3100
```

> [!WARNING]
> Keep the renderer port private. Its WebSocket endpoint has no authentication, and anything that connects to it can reach the network from inside the container. Expose it only on loopback or on an internal network the app alone can reach. See [`apps/renderer/README.md`](apps/renderer/README.md).

Tests:

```bash
pnpm test        # typecheck, then unit tests of every package (no database)
pnpm test:mcp    # MCP endpoint tests (needs Docker and the canonspec_test database)
pnpm test:render # renderer tests (needs the renderer running and Internet access)
pnpm lint
pnpm build
```

Full setup, including Figma and known dependency issues: [`docs/getting-started.md`](docs/getting-started.md).

</details>

## Repository layout

| Path | What it is |
|---|---|
| [`apps/web`](apps/web) | Next.js app: authoring, review, viewer, export, MCP endpoint at `/api/mcp` |
| [`apps/cli`](apps/cli) | The `canonspec` npm package: local mode and team server |
| [`apps/canonspec-kit`](apps/canonspec-kit) | Canonspec Kit, released to [canonspec-kit](https://github.com/Phucnguyen113/canonspec-kit) |
| [`apps/renderer`](apps/renderer) | Isolated Chromium container that renders HTML designs |
| [`apps/figma-plugin`](apps/figma-plugin) | Figma plugin |
| [`packages/shared`](packages/shared) | The `SpecBundle` contract and pure spec logic, with tests |
| [`packages/viewer`](packages/viewer) | Preact viewer used in the app and inside every export |

## Documentation

| | |
|---|---|
| [Getting started](docs/getting-started.md) | Local development setup |
| [Deployment](docs/deployment.md) | Team server with `canonspec serve`, or from source |
| [Agent access (MCP)](docs/agent-access.md) | Connecting Claude Code, Codex CLI or OpenCode by hand |
| [System architecture](docs/system-architecture.md) | Code structure, data model, `SpecBundle` |
| [Codebase summary](docs/codebase-summary.md) · [Code standards](docs/code-standards.md) | Where things are and how code is written |
| [Design system](docs/design-system.md) | Typography, colors, components |
| [Decisions](docs/adr) | Architecture decision records |

In Vietnamese: [project overview](docs/tong-quan-du-an.md), [install guide for non-developers](docs/huong-dan-cai-dat.md), [spec writing conventions](docs/quy-uoc-viet-spec.md) and the [glossary](CONTEXT.md).

## Releasing

<details>
<summary>For maintainers: pushing commits releases nothing, a tag does</summary>

<br>

| Tag | Releases | Needs |
|---|---|---|
| `cli-v<version>` | The `canonspec` npm package and the renderer image `ghcr.io/phucnguyen113/canonspec-renderer:<version>` | `version` in `apps/cli/package.json` equal to the tag, and the `NPM_TOKEN` secret |
| `canonspec-kit-v<version>` | Canonspec Kit, pushed to the distribution repo with a `v<version>` tag | The `CANONSPEC_KIT_DIST_REPO` variable and the `CANONSPEC_KIT_DIST_DEPLOY_KEY` secret |

`cliVersion` in `apps/canonspec-kit/canonspec/kit.config.json` is the oldest CLI the kit's setup accepts, so release the CLI before a kit that raises it. Step by step: [CLI](apps/cli/README.md#releasing-maintainers), [Canonspec Kit](apps/canonspec-kit/canonspec/README.md#releasing-maintainers).

</details>

## Credits and license

Canonspec Kit is an add-on to [superpowers](https://github.com/obra/superpowers) by Jesse Vincent (MIT license). Its hooks are adapted from superpowers, whose license ships with the kit as [`apps/canonspec-kit/LICENSE.superpowers`](apps/canonspec-kit/LICENSE.superpowers).

Canonspec is released under the [MIT license](LICENSE).
