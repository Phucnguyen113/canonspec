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

**Setup:** Clone the repo and run:
```bash
pnpm install
docker compose up -d
cd apps/web && cp .env.example .env && pnpm prisma migrate dev && pnpm prisma db seed
cd ../..
pnpm dev
```

**Access the app:** `http://localhost:3000/vi` (Vietnamese, default locale)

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

## Requirements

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

Self-hosted. Requires:
- GitHub OAuth (settings page under Developer settings)
- Postgres 17 (same as dev)
- Persistent disk for design images (`uploads/`, served only through authenticated routes)
- Sign-in limited to users an admin added on /admin/users (fail-closed)

See `docs/deployment.md` and `docs/system-architecture.md` for auth and deployment notes.

## License

[MIT](./LICENSE)
