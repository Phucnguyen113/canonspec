# Screen-spec

Where screen specs and designs are managed, for people and for agents. Author and review interactive specs of UI screens, export them as self-contained HTML, and let coding agents read the same specs and designs over MCP.

| Part | For | Where |
|---|---|---|
| Web app | BrSE/PM/designers who write and review specs | `apps/web` |
| Figma plugin | Designers | `apps/figma-plugin` |
| MCP server | Agents | `apps/web` (`/api/mcp`) |
| Agent kit | Devs/PM/QA working through an agent | `apps/agent-kit` |

Powered by [superpowers](https://github.com/obra/superpowers) by Jesse Vincent. The agent kit is documented in [`apps/agent-kit/screen-spec/README.md`](apps/agent-kit/screen-spec/README.md).

The web app bridges **Figma** (design source-of-truth) → **curated spec data** (Postgres) → **multi-language interactive viewer** (Preact engine) → **self-contained HTML exports**.

## Features

- **Figma Import**: Pull designs directly from Figma and anchor interactive spec items to UI regions (click-to-create).
- **Excel Bulk Import**: Rapidly import spec items from Excel sheets with auto-matching to Figma designs.
- **Multi-Language Support**: Author specs in Vietnamese, English, and Japanese (vi/en/ja).
- **Interactive Viewer**: Explore specs via hotspot-based navigation or structured table view; fully self-contained HTML export for offline sharing.
- **Project-Wide Export**: Download every screen of a project as one ZIP — an `index.html` table of contents plus one self-contained HTML file per screen, with back-to-index and previous/next navigation.
- **Review Workflow**: Submit screens for review (draft → review → approved) with per-node comment threads.
- **Version History & Diff**: Track all changes to spec content with full-text restoration.
- **Agent Access (MCP)**: Expose spec data and design images to coding agents via an HTTP MCP endpoint for Claude Code, Codex CLI, OpenCode, and other MCP-capable tools.
- **Self-Hosted**: GitHub OAuth sign-in limited to users an admin added on /admin/users; design images are served only through authenticated routes.

## Quick Start

Use Screen-spec on your own computer, through your coding agent. You need macOS or Linux, [Node.js](https://nodejs.org) 22.12 or newer, and Claude Code, Codex CLI or OpenCode. You don't need Docker, a database, a `.env` file or an account.

> This path needs the first npm release of the `screen-spec` package and the agent kit release that ships with it. Until they are out, use [Run from source](#run-from-source-contributors-custom-deployments).

1. **Install the agent kit** once per computer:
   ```bash
   npx github:Phucnguyen113/screen-spec-agent
   ```
   It asks before installing into each agent it finds. Details: [`apps/agent-kit/screen-spec/README.md`](apps/agent-kit/screen-spec/README.md).
2. **Open your project's folder in your agent and ask:** "Set up Screen-spec for this repo." The agent runs the `screen-spec-setup` skill.
3. **When it asks "this machine only, or your team's server?", answer "this machine only".** The agent installs the `screen-spec` command, starts it, asks you to pick a project or name a new one, and connects your agent to it. The first time, it downloads a few hundred MB, so it can take several minutes.
4. **Restart your agent** (in Claude Code: quit and start it again, or run `/mcp`), then ask it to run the setup again. It checks that the connection works.

That's it. Your agent can now read and write specs and designs. To look at them in a browser:

```bash
~/.screen-spec/runtime/node_modules/.bin/screen-spec ui --open
```

The command opens a link that signs this browser in; there is no password. Opening the plain address later (a bookmark, say) shows a page asking you to run `screen-spec ui` again, so other people who use this computer can't open your Screen-spec. Everything stays on your computer in `~/.screen-spec/`. Screen-spec starts by itself when your agent needs it and stops after 30 minutes of no use. Other commands, and how to remove it: [`apps/cli/README.md`](apps/cli/README.md).

**Working with a team?** One person sets up a shared server on a Linux machine with one command, `screen-spec serve --domain spec.example.com` (HTTPS, GitHub sign-in, a service that starts again after a reboot), or asks their agent to, through the kit's `screen-spec-server` skill. Guide: [`docs/deployment.md`](docs/deployment.md#fastest-screen-spec-serve). Then each member runs the same setup as above, answers "your team's server" and gives the server's address; they create their own API key in the web app.

## Run from source (contributors, custom deployments)

For working on Screen-spec itself, or running it somewhere the steps above don't cover (a subpath behind your own nginx, a server without systemd, Windows).

**Setup:** Clone the repo and run:
```bash
pnpm install
docker compose up -d
cd apps/web && cp .env.example .env && pnpm prisma migrate dev && pnpm prisma db seed
cd ../..
pnpm dev
```

**Access the app:** `http://localhost:3000` — it redirects to your browser's language if it is Vietnamese or Japanese, otherwise to `/en` (the default locale)

**Configure auth:** Set `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET`/`ADMIN_GITHUB_LOGINS` in `apps/web/.env` (see `docs/getting-started.md` for details).

## Documentation

- **[Getting Started](./docs/getting-started.md)** — Local setup, dev server, key dependency gotchas
- **[System Architecture](./docs/system-architecture.md)** — Code structure, data model, SpecBundle contract, carry-forward issues
- **[Agent Access (MCP)](./docs/agent-access.md)** — Set up Claude Code, Codex CLI, or OpenCode to read specs programmatically
- **[Design System](./docs/design-system.md)** — Typography, colors, component classes

## Project Structure

**Monorepo:**
- `apps/web` — Next.js 16 app (auth, spec authoring, viewer, export)
- `packages/shared` — Frozen `SpecBundle` type, pure spec logic (extraction, parsing, matching, completeness)
- `packages/viewer` — Preact engine (interactive viewer, embedded in app + standalone exports)

**Key phases:**
- Phase 1–2: Spec authoring (click-to-create, Excel import, nested-node selection)
- Phase 3: SpecViewer engine (Preact, Explore/Table modes)
- Phase 4: Spec detail editor inline, RBAC, review workflow
- Phase 5–6: Export (self-contained HTML), version history & diff
- Phase 7: Agent access (MCP endpoint) — in progress

## Requirements (run from source)

- Node.js 22+
- pnpm 11+
- Docker & Docker Compose (Postgres 17)
- Git

See `docs/getting-started.md` for full setup details, including Figma, auth, and known dependency gotchas.

## Testing

```bash
pnpm test              # Unit tests (DB-less)
pnpm test:mcp          # MCP endpoint integration tests (requires Docker + screenspec_test database)
pnpm lint
pnpm build
```

See `docs/getting-started.md` for test prerequisites.

## HTML design renderer

Designs made from an HTML file are rendered by Chromium in a separate container
(`apps/renderer`). The app must never run Chromium on its own host: it only
connects to the container over WebSocket, and the container's browser has no
network of its own (the app fetches allowlisted CDN resources for it).

```bash
docker compose up -d --build renderer   # listens on 127.0.0.1:3100
```

App environment (`apps/web/.env`):

| Variable | Default | Meaning |
| --- | --- | --- |
| `RENDERER_WS_URL` | `ws://127.0.0.1:3100` | Playwright endpoint of the renderer container |
| `HTML_DESIGN_ALLOWED_HOSTS` | `cdn.tailwindcss.com,fonts.googleapis.com,fonts.gstatic.com,cdn.jsdelivr.net,unpkg.com` | Hosts (HTTPS only) the app fetches for the page |
| `HTML_DESIGN_RENDER_TIMEOUT_MS` | `20000` | Time limit for one render |

**Security: keep the renderer port private.** Its WebSocket endpoint is
unauthenticated and network-capable: any Playwright client that connects can
use `APIRequestContext`, which runs in the renderer's Node process and ignores
Chromium's no-network flags (it reaches the Internet and the container host's
ports). Never publish it beyond loopback or an internal network the app alone
can reach. Handshakes carrying an `Origin` header (web browsers) are refused.
Only egress blocking on the container (planned with the dockerize work, spec §4
layer 7) makes the container itself network-less; a shared secret
(`RENDERER_TOKEN`) is planned with the same work.

If the renderer is not running, HTML designs fail with a clear error; the rest
of the app is unaffected. See `apps/renderer/README.md` for details and a
manual verification recipe.

Render tests: `pnpm test:render` (needs the renderer running and Internet access, since some tests load Tailwind and Google Fonts from their CDNs).

## Deployment

Self-hosted. The quickest team server is `screen-spec serve` on a Linux server with systemd: it sets up HTTPS (Caddy, or behind your own nginx), the database, the service, and HTML designs when Docker is there. See [`docs/deployment.md`](docs/deployment.md).

Running from source instead requires:
- GitHub OAuth (settings page under Developer settings)
- Postgres 17 (same as dev)
- Persistent disk for design images (`uploads/`, served only through authenticated routes)
- Sign-in limited to users an admin added on /admin/users (fail-closed)

See `docs/deployment.md` and `docs/system-architecture.md` for auth and deployment notes.

## License

[MIT](./LICENSE)
