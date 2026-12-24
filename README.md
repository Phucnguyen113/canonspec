<div align="center">

<img src="docs/images/readme/logo.svg" width="72" height="72" alt="Canonspec logo">

# Canonspec

**One home for your screen specs: items pinned to the design, business rules, acceptance criteria, history and approval. Your agent works on them with you.**

[![npm](https://img.shields.io/npm/v/canonspec?color=10b981&label=npm)](https://www.npmjs.com/package/canonspec)
[![CI](https://github.com/Phucnguyen113/canonspec/actions/workflows/ci.yml/badge.svg)](https://github.com/Phucnguyen113/canonspec/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-10b981)](LICENSE)
![Node 22.12+](https://img.shields.io/badge/node-%E2%89%A522.12-339933)
![macOS | Linux | Windows](https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-lightgrey)

[Why](#why-canonspec) · [Quick start](#quick-start) · [Skills](#skills-for-your-agent) · [Web app](#in-the-web-app) · [Team server](#team-server) · [Docs](#documentation) · [Tiếng Việt](README.vi.md)

<img src="docs/images/readme/viewer-en.png" alt="Clicking the password field of a sign-up screen opens its spec: required, 8 to 72 characters, the error messages. The rest of the screen is dimmed." width="900">

</div>

## Why Canonspec

### Client work has a source of truth outside the repo

In a company that builds software for clients, the decisions about how a product behaves are made before the developer arrives. The client approved a set of screens. Each screen has a spec that says, field by field, what is required, the limits, the error messages and what happens on click. Developers build to that spec, QA tests against it, and the client accepts the work by comparing the two.

That spec usually sits in a spreadsheet next to a design file. The reader of row 14 ("Password: required, 8 to 72 characters") has to work out which box on which screen it means, the copies drift apart as the spec changes, and nobody can say afterwards why an approved screen changed.

### Your own product: the rules live in chat

Not everyone has a client. When you build your own product with an agent, you decide how it works, and those decisions pile up over weeks: who may cancel a booking and until when, which fields a form needs, what an empty list shows. They get settled in chat, in a design document or in your head, and a new session starts without them. An agent adding a feature a month later has no way to know it breaks a rule you settled in the first week, and you find out when something you thought was done stops working.

### Canonspec gives the spec one home

Whether the decisions come from a client or from you, Canonspec keeps them in one place. Each spec item is pinned to the part of the design it describes, written in the project's languages (English, Vietnamese, Japanese and more), and approved screen by screen. Changes to an approved screen go through a change request, and every version is kept. A client opens the same spec as an HTML file and clicks through it. An LLM agent (Claude Code, Codex CLI, OpenCode) works on the spec with you through MCP tools, the `canonspec` CLI and eight skills: it writes and changes items, rewrites an imported spec folder for readers, files questions for the client, writes test cases and records test results.

| Reader | What they get |
|---|---|
| 🧑‍💻 **You, building your own product** | The rules you settled, kept screen by screen, with their history. One command on your machine, no account |
| 🧑‍💼 **The team writing the spec** (BrSE, PM, BA, designer) | A web app to pin items to designs, write them in one or more languages and review screen by screen; the Q&A with the client in one place |
| 🧪 **QA** | The test specification built from the acceptance criteria, as an Excel workbook; the results come back into Canonspec, and criteria the spec outgrew are flagged |
| 📨 **The client** | The screen specification, the test specification and the Q&A sheet as Excel workbooks in their language, or one HTML file per screen that opens offline |
| 🤖 **An LLM agent** (Claude Code, Codex CLI, OpenCode) | An MCP server and CLI with the same specs and designs, and eight skills for the spec, its readable rewrite, change requests, client Q&A and QA |

## For offshore teams

In client work the documents are the contract: the client approves a screen specification, asks and answers through a Q&A sheet, and accepts the work against a test specification. They live in Excel. Canonspec keeps them in one place and the agent does the paperwork:

| Document | What Canonspec does |
|---|---|
| 画面設計書 (screen specification) | One workbook: screen list, a sheet per screen with the numbered design image, every item (the importer's columns, so it imports back), business rules, change history. `canonspec excel --kind spec` |
| 質問管理表 (Q&A sheet) | While writing the spec the agent files what the requirement leaves open as questions (Q-n) instead of guessing. Send the open ones as Excel (`canonspec excel --kind qa --open-only`), import the client's filled-in copy (`canonspec qa-import <file>`); the agent applies each answer to the spec and closes the question. Open questions show on the screen list and in the spec the agent reads, as "not decided yet". |
| テスト仕様書 (test specification) | One row per acceptance criterion with result, date, tester and bug columns and a live summary (`canonspec excel --kind test`). QA's results import back (`canonspec test-import <file>`): failing criteria show on the screen list and in the spec the agent reads. A criterion written before its item's spec changed is flagged for review. |

The same files download from the project's export page and Q&A page. Wording follows the project's primary language (Japanese, Vietnamese or English).

## At a glance

<table>
<tr>
<td width="50%" valign="top">

### 📍 The spec sits on the design
Click a field and its rules open next to it while the rest of the screen dims. Rules that belong to the whole screen are business rules (`BR-n`), and a rule used on many screens is written once as a shared spec (`CS-xx`).

</td>
<td width="50%" valign="top">

### 🤖 The agent works on the spec
It writes items and HTML designs, files client questions, writes and runs test cases and records results. Approved screens stay locked: changing one goes through a change request that a person approves.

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
    M <--> A["LLM agent<br/>Canonspec skills · CLI"]
    A -. "drafts HTML designs,<br/>writes spec items" .-> S
```

## Quick start

You need macOS, Linux or Windows x64, [Node.js](https://nodejs.org) 22.12 or newer, and Claude Code, Codex CLI or OpenCode. On Windows ARM64, only team setup works. The team server (`canonspec serve`) runs on Linux only.

**1. Install the Canonspec skills** once per computer, with the route for your agent (the same three routes are listed under [Skills for your agent](#skills-for-your-agent)):

```text
/plugin marketplace add Phucnguyen113/canonspec     # Claude Code
/plugin install canonspec@canonspec
```

```bash
codex plugin marketplace add Phucnguyen113/canonspec    # Codex
codex plugin add canonspec@canonspec

npx -y canonspec-sync skills install --agent opencode --global   # OpenCode (your user folder; --agent agents for agents that don't use the plugin)
```

**No Node on Windows yet?** The setup in step 2 installs Node 22 for your Windows user, with no administrator rights.

**2. Open your project in your agent and ask:**

> Set up Canonspec for this repo.

When it asks *"this machine only, or your team's server?"*, answer **this machine only**. The agent installs the `canonspec` command, starts it, asks you to pick or name a project and connects itself. The first run downloads a few hundred MB, so give it a few minutes.

**3. Start a new session of your agent** (in Claude Code, quit and run `claude` again, or run `/clear`) and ask for the setup once more. The other six skills load only in a repository that has `.canonspec.json`, which the setup just wrote, so a new session makes them available. This time the setup also checks that the connection works.

**4. Open the web app:**

```bash
cspec ui --open
```

`cspec` is short for `canonspec`. If your shell can't find it yet, use `~/.canonspec/runtime/node_modules/.bin/canonspec`. On Windows, open a new PowerShell or Command Prompt window first: setup puts `cspec` and `canonspec` in `%APPDATA%\npm`, and windows opened before that don't see them. The link signs this browser in, so there is no password to remember. Canonspec starts when your agent needs it and stops after 30 minutes of no use.

Prefer to skip the agent? `npx canonspec init` installs and starts it directly. Every command, backups and uninstalling are in [`apps/cli/README.md`](apps/cli/README.md).

## Skills for your agent

Seven skills teach an agent how to work on a Canonspec spec. Six of them load only in a repository that has a `.canonspec.json` file; `setup` loads anywhere and writes it, and the agent uses the MCP tools or the `canonspec` CLI underneath. Skills the task does not need stay unloaded.

| Skill | What it does |
|---|---|
| `spec` | Writes and extends the spec of screens (overview, flows, items, business rules, acceptance criteria), drafts HTML designs and pins items to them, and brings an existing app or spec file into Canonspec |
| `change-request` | Changes approved specs: reopens the screens, edits, and sends them for approval again as one change request |
| `client-qa` | The Q&A with the client: files questions, records and applies the answers, sends the Q&A sheet |
| `test-cases` | Writes test cases and the checklist in the team's own template (or the default one) |
| `test-run` | Runs the checklist rows in a real browser and writes each result into the checklist |
| `test-results` | Imports the results QA sent back against the acceptance criteria and follows up on failures |
| `setup` | Connects a repository to Canonspec, on this machine or on a team server, and checks the connection |

Install them with the route for your agent:

| Agent | Command |
|---|---|
| Claude Code | `/plugin marketplace add Phucnguyen113/canonspec`, then `/plugin install canonspec@canonspec` |
| Codex | `codex plugin marketplace add Phucnguyen113/canonspec`, then `codex plugin add canonspec@canonspec` |
| OpenCode, and agents that don't use the Canonspec plugin but read skill folders | `canonspec skills install --agent opencode` or `--agent agents`, add `--global` for your user folder. Without the full CLI: `npx -y canonspec-sync skills install --agent opencode` |

Details and the other options: [`apps/skills/README.md`](apps/skills/README.md) and [`apps/cli/README.md`](apps/cli/README.md#skills-for-opencode-and-other-agents).

A few rules hold in every skill:

- Screens in review or approved are locked. The agent writes nothing there and leaves a comment, or opens a change request.
- A shared spec is never edited from a screen.
- Pins the agent confirmed are marked "Agent-confirmed" so a person looks at them before review.
- Spec text is written in the project's source language, and the agent never translates existing text.

Testing in the browser needs one browser tool in the harness, set up once; `test-run` offers to add Playwright MCP the first time it needs one.

<details>
<summary><b>The MCP server</b>: what any MCP client can do</summary>

<br>

Canonspec serves MCP at `/api/mcp` on a team server, or through `canonspec mcp` on your machine. Its tools cover:

| Area | Tools |
|---|---|
| Reading | `list_projects`, `list_screens`, `get_screen_spec`, `search_spec`, `get_related_specs`, `get_project_overview`, `list_flows`, `get_flow`, `list_acceptance_criteria`, `export_spec_files` |
| Designs | `get_design_image`, `get_design_image_annotated`, `create_design_from_html`, `replace_design_html`, `preview_design_html`, `get_design_html`, `list_design_candidates`, `confirm_anchors` |
| History | `list_screen_versions`, `list_design_revisions`, `diff_design_revisions`, `diff_screen_spec` |
| Change requests | `list_change_requests`, `get_change_request`, `create_change_request`, `submit_change_request`, `approve_change_request`, `reject_change_request` and 5 more |
| Writing | `create_screen`, `write_screen_spec`, `create_spec_item`, `update_spec_item`, `create_shared_spec`, `link_shared_spec`, `create_flow`, `set_flow_steps`, `create_acceptance_criteria`, `add_node_comment` |

Every spec change is kept as a screen version (changes by the same person and tool within 10 minutes are grouped); `get_screen_spec` with `version` or `at` returns the screen as it was. `write_screen_spec` writes a screen's sections, new items (with their section and spec) and edits in one all-or-nothing call; `create_spec_item` also takes `sectionId` and `spec` for a single item. `preview_design_html` renders without saving, and `maxImages: 0` returns only its JSON checks (it still counts as a render). Replacing a design keeps its spec items pinned and reports any that moved or need a second look. Writes need the editor role and are refused on approved screens. Connecting a client by hand: [`docs/agent-access.md`](docs/agent-access.md). `export_spec_files` is read-only; to keep a copy of the spec in your repository, run `canonspec sync` (details in [`apps/cli/README.md`](apps/cli/README.md)). Changes to approved spec go through change requests: a group of screens, flows and shared specs changed for one reason and reviewed as one (`create_change_request`, `submit_change_request`, `approve_change_request`, `reject_change_request`, `get_change_request` and the rest). The reason is kept, every history row carries the `CR-n` code, and `get_change_request` returns a page link to look at; the web pages only show change requests, your agent makes the changes on them. `canonspec sync` copies each one to `changes/CR-<n>.md` in the spec folder.

</details>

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

The wizard sets up HTTPS, sign-in, the database and a service that comes back after a reboot. HTML designs need Docker on the server. You can also ask your agent to do it with you through the `setup` skill; it never asks for your GitHub client secret, which you type into the wizard yourself.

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
| [`apps/skills`](apps/skills) | The Canonspec plugin (eight skills) for Claude Code and Codex, and the same skills for other agents |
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

Order: publish the CLI (and `canonspec-sync`) to npm first, then merge any skill change that needs a new CLI command or raises `cliVersion` in `apps/skills/plugin/skills/setup/config.json`. Marketplace users get skills straight from master.

Step by step: [CLI](apps/cli/README.md#releasing-maintainers).

</details>

## License

Canonspec is released under the [MIT license](LICENSE).
