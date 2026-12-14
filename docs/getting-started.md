# Getting Started

There are three ways to run Canonspec:

- **[On your own computer, through your coding agent](#on-your-computer-no-server-to-run)**: for using Canonspec. You install the Canonspec skills; the agent does the rest. No Docker, no database, no `.env`.
- **[A server for your team](#a-server-for-your-team)**: one shared Canonspec on a Linux server, set up with one command (`canonspec serve`).
- **[Run from source](#run-from-source-contributors-custom-deployments)**: for working on Canonspec itself, a deployment under a subpath behind your own nginx, or Windows.

## On your computer (no server to run)

> This needs the first npm release of the `canonspec` package and the Canonspec skills in the GitHub repository. Until they are out, use [Run from source](#run-from-source-contributors-custom-deployments).

You need macOS or Linux, [Node.js](https://nodejs.org) 22.12 or newer (check with `node --version`), and Claude Code, Codex CLI or OpenCode. Windows is not supported this way yet; use Run from source.

1. Install the Canonspec skills once per computer, with the route for your agent:
   - Claude Code: `/plugin marketplace add Phucnguyen113/canonspec`, then `/plugin install canonspec@canonspec`.
   - Codex: `codex plugin marketplace add Phucnguyen113/canonspec`, then `codex plugin add canonspec@canonspec`.
   - OpenCode and other agents: `npx -y canonspec-sync skills install --agent opencode --global` (your user folder; for the project only, drop `--global`; `--agent agents` is for agents that don't use the Canonspec plugin).

   Details: [`apps/skills/README.md`](../apps/skills/README.md).
2. Open your project's folder in your agent and ask: "Set up Canonspec for this repo." The agent runs the `setup` skill.
3. It asks "this machine only, or your team's server?" Answer **this machine only**. Then the agent:
   - installs the `canonspec` command into `~/.canonspec/runtime` (a few hundred MB the first time, so it can take several minutes);
   - starts it and gives you the web address of your Canonspec;
   - asks you to pick a project or name a new one;
   - connects your agent to it, for this repository and this computer only. Nothing is added to the files you commit.
4. Start a new session of your agent (in Claude Code: quit and start it again, or run `/clear`). Then ask it to run the setup again; it checks that the connection works.

Your agent can now read and write specs and designs. Right after the first setup, a browser engine for HTML designs downloads in the background. Until it is done, HTML design tools answer that the renderer is not available yet; wait a few minutes and try again. Everything else works meanwhile.

To see and edit specs in a browser:

```bash
cspec ui --open
```

`cspec` is the short name of the `canonspec` command; setup puts both on your `PATH`. If your terminal says `cspec` is not found, open a new terminal, or use the full path: `~/.canonspec/runtime/node_modules/.bin/canonspec ui --open`.

It opens a link that signs this browser in; there is no password. Your agent's edits show up live. If you open the plain address later (from a bookmark, say), Canonspec asks you to run `canonspec ui` again: only that command signs a browser in, so other people who use this computer can't open your specs. (`canonspec ui` without `--open` prints the sign-in link instead; it holds a secret token, so don't paste it anywhere.)

Good to know:

- Everything stays on your computer, in `~/.canonspec/`. Nothing listens beyond your own machine.
- Canonspec starts by itself when your agent needs it and stops after 30 minutes of no use. You never have to start a server.
- When something goes wrong, ask your agent to run `canonspec status` and `canonspec logs`, or run them yourself with `cspec` as above.
- All commands, and how to remove Canonspec completely: [`apps/cli/README.md`](../apps/cli/README.md).

Without the skills, you can install and start Canonspec yourself:

```bash
npx canonspec init
```

The first run installs it into `~/.canonspec/runtime` (a few minutes), starts it and prints its address. Then, in a new terminal, use `cspec`, e.g. `cspec ui --open`. To install it by hand instead: `npm install --prefix ~/.canonspec/runtime canonspec@latest`, then `~/.canonspec/runtime/node_modules/.bin/canonspec init`.

## A server for your team

When several people work on the same specs, one person sets up a team server: a Linux server with systemd, a domain like `spec.example.com`, and a GitHub OAuth App for sign-in. The `serve` wizard does the rest (HTTPS, database, a service that survives reboots):

```bash
npm install --prefix ~/.canonspec/runtime canonspec@latest
~/.canonspec/runtime/node_modules/.bin/canonspec serve --domain spec.example.com
```

With the skills installed, you can instead ask your agent to set up a Canonspec team server; its `setup` skill checks the server with you step by step. The full guide, with nginx (`--behind-proxy`), Docker for HTML designs, backups and upgrades: [deployment.md](./deployment.md#fastest-canonspec-serve).

Then each member signs in on the server's web address, creates an API key in **Settings → API Keys**, and asks their agent "Set up Canonspec for this repo", answering **your team's server**. Once their key is in its environment variable, the agent lists the server's projects to pick from.

## Run from source (contributors, custom deployments)

> Not a developer, or setting this up for the first time? [**huong-dan-cai-dat.md**](./huong-dan-cai-dat.md) walks through the same setup in Vietnamese, step by step, assuming no prior tooling.

### Prerequisites

- **Node.js** 22+ (check with `node --version`; see root `package.json` `engines`)
- **pnpm** 11+ (install with `npm install -g pnpm` if needed)
- **Docker & Docker Compose** (for the Postgres database, plus an optional pgadmin console)
- **Git** 2.34+

### Windows Notes

The app itself is cross-platform (all filesystem access goes through `path.join`, and Prisma 7
here uses the `@prisma/adapter-pg` driver adapter, so there is no native query engine binary to
match to your OS). The friction is environmental:

- **Shell.** Use PowerShell or Git Bash. The commands below are POSIX-flavoured: `cp` works in
  PowerShell (alias) but not in `cmd.exe` (use `copy`). `openssl` only exists if you installed
  Git for Windows -- see the secret-generation note in step 3 for a Node one-liner instead.
- **Keep the repo path short.** A pnpm workspace plus `.next` nests deep enough to hit the
  260-character `MAX_PATH` limit. Clone to something like `C:\dev\canonspec`, not a deep
  path under `Documents`, and enable long paths: `git config --system core.longpaths true`.
- **Not inside OneDrive** (or any synced folder). The sync client fights Next's file watcher --
  expect `EPERM` on `.next` writes and rebuild loops. Also add `node_modules` and `.next` to
  Windows Defender's exclusions, or HMR crawls.
- **Docker Desktop with the WSL2 backend** is required for `docker compose up -d`. If you have a
  native Postgres service installed, it already owns port 5432 -- stop it or remap the port in
  `docker-compose.yml`.
- **Line endings.** `.gitattributes` normalizes everything to LF in the repo, so leave
  `core.autocrlf` alone; the checkout works fine with LF on Windows.

One caveat that cuts the other way: macOS and Windows are both case-insensitive by default, so
an import written with the wrong casing (`./SpecViewer` vs `./specViewer`) resolves fine on both
and only breaks on a Linux build. Match the file's real casing.

### Initial Setup

#### 1. Clone the repository and install dependencies

Run from the **repo root** (this is a pnpm workspace -- installing from `apps/web` directly won't link `packages/shared` correctly):

```bash
git clone <repo-url>
cd <repo-root>
pnpm install
```

**Important:** `apps/web`'s `postinstall` script automatically runs `prisma generate` to ensure the Prisma client is up-to-date. This is required because **Prisma 7 no longer auto-generates after `prisma migrate dev`** — it must be done explicitly.

#### 2. Start the database

From the repo root:

```bash
docker compose up -d
```

This starts two containers:

**Postgres 17** — the database the app uses:
- Host: `localhost`
- Port: `5432`
- User: `canonspec`
- Password: `canonspec`
- Database: `canonspec`

**pgadmin 4** — a browser DB console at `http://localhost:5050`, for looking at the data without a `psql` client:
- Sign in with `admin@canonspec.dev` / `admin`
- Then register the server by hand: host `postgres` (the compose service name, **not** `localhost` — pgadmin connects from inside the Docker network), port `5432`, and the Postgres credentials above

pgadmin is a local convenience only; it is not part of any deployment. Verify both are running: `docker compose ps`

#### 3. Configure environment variables

Copy the example file and fill in real values (from `apps/web`):

```bash
cd apps/web
cp .env.example .env
```

Then edit `apps/web/.env`:
- `DATABASE_URL` — already set to the docker-compose Postgres (no change needed for local dev)
- `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` — from a GitHub OAuth App (Settings → Developer settings → OAuth Apps → New OAuth App; callback URL `http://localhost:3000/api/auth/callback/github`)
- `ADMIN_GITHUB_LOGINS` — comma-separated GitHub usernames that may sign in and are made `admin` on their first sign-in, even though no admin has added them yet; this is how a fresh database gets its first admin. Matching is case-insensitive. It lets a login with no `User` row at all sign in, and on that person's first sign-in it promotes their row to `admin` if no admin has set its role yet — including a row an admin pre-added on `/admin/users`. After that first sign-in the list no longer affects them; manage everyone on `/admin/users`. Empty or unset: nobody bootstraps, so a fresh DB has nobody who can sign in
- `ALLOW_DEV_AUTH_FALLBACK` — set to `"1"` to work locally without creating an OAuth App at all; requests then run as a local admin user. Only takes effect together with `NODE_ENV=development`, so it is inert in production
- `NEXTAUTH_SECRET` — generate one: `openssl rand -base64 32`, or without openssl (Windows): `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` (the `.env.example` value is intentionally empty, not a usable placeholder)
- `NEXTAUTH_URL` — set to `"http://localhost:3000"`
- `FIGMA_TOKEN_ENCRYPTION_KEY` (Phase 3+) — generate one the same way as `NEXTAUTH_SECRET` above (used to encrypt/decrypt Figma PATs at rest; required only if you plan to use the import feature)

#### 4. Initialize and seed the database schema

From the repo root (or `apps/web`, using `npx`/`pnpm exec prisma` directly):

```bash
pnpm prisma migrate dev
pnpm prisma db seed
```

**Note:** unlike some earlier Prisma versions, `migrate dev` does **not** automatically run the seed command here -- run `prisma db seed` explicitly (or re-run it any time you want to reset back to just the sample project). `pnpm prisma` is a root-level convenience script (`pnpm --filter web exec prisma`); running it from the repo root is equivalent to `cd apps/web && pnpm exec prisma ...`.

#### 5. Start the dev server

```bash
pnpm dev
```

This builds `@canonspec/viewer` (the Preact SpecViewer engine, a separate build step
since apps/web imports its compiled output, not raw source) and then starts two processes
side by side: the Next dev server and the realtime presence server (`apps/web/realtime/server.ts`,
port `REALTIME_PORT`, default 3401; it reads the same `apps/web/.env`).

If you instead run `pnpm --filter web dev` directly, build the viewer package first with
`pnpm --filter @canonspec/viewer build` or its import will fail; that starts only the Next
server, not realtime (`pnpm --filter web dev:realtime` starts the realtime server alone).

Realtime is optional: to see who else is on a screen and get live refreshes, set
`NEXT_PUBLIC_REALTIME_URL="ws://localhost:3401"` in `apps/web/.env` and restart. Left empty, the app
runs exactly as before. Health check (200 once it is listening to Postgres):
`curl http://localhost:3401${NEXT_PUBLIC_BASE_PATH}/realtime/healthz`, i.e. `/realtime/healthz`
when the base path is empty.

The app runs at `http://localhost:3000` with locale routing:
- `http://localhost:3000/en` — English (default; used when the browser asks for none of these)
- `http://localhost:3000/vi` — Vietnamese
- `http://localhost:3000/ja` — Japanese

Switch locales using the dropdown in the top-right.

### Troubleshooting

#### `prisma: command not found`

Run `pnpm install` again. The postinstall script should have installed Prisma, but if it didn't:

```bash
npx prisma generate
```

#### `Error: connect ECONNREFUSED 127.0.0.1:5432`

Postgres isn't running. Check:

```bash
docker compose ps
docker compose logs postgres
```

If the container exited, restart it:

```bash
docker compose down
docker compose up -d
```

#### Database migration errors

If `prisma migrate dev` fails with `PrismaClientInitializationError: PrismaClient can't find a `PostgreSQL` database server`:

1. Verify Postgres is running: `docker compose ps`
2. Verify `DATABASE_URL` in `.env` matches the docker-compose credentials
3. If the schema is corrupted, nuke and recreate:

```bash
docker compose down -v  # Remove the postgres-data volume
docker compose up -d    # Recreate the container
npx prisma migrate dev  # Re-run migrations
```

### Key Dependencies & Versions

The following versions have known gotchas documented in the codebase; do not change without understanding the reason:

| Package | Version | Note |
|---------|---------|------|
| `@prisma/client` | `^7.8.0` | Prisma 7 requires explicit `@prisma/adapter-pg` and `PrismaPg({connectionString})` passed to `PrismaClient`. The client is generated to `apps/web/src/generated/prisma` (per `schema.prisma:4-6`). |
| `@next-auth/prisma-adapter` | `1.0.7` | **Not** `@auth/prisma-adapter` (v2+). That package pulls `@auth/core@0.41.2`, which conflicts with `next-auth@4`'s peer-dep `@auth/core@0.34.3`. Use the older `@next-auth/prisma-adapter@1.0.7` instead (peer-dep: `next-auth: ^4`). |
| `next-auth` | `4.24.14` | Lock to v4; v5 (upcoming) is a breaking rewrite. |
| `next-intl` | `^4.13.1` | Handles locale routing (`/[locale]/...`); does not control spec content localization (that's in JSONB `{vi,en,ja}` fields). |

If you update these, test locally with `pnpm dev` and `pnpm build` before committing.

### Running Tests & Linting

#### Unit & Integration Tests

```bash
pnpm test
pnpm lint
pnpm test
```

The `pnpm test` command runs the shared package tests and the export self-containment test (Playwright). This suite is DB-less and does not require Docker.

#### MCP Endpoint Tests

If you want to test the agent-access MCP endpoint (`/api/mcp`), additional prerequisites are required:

```bash
pnpm test:mcp
```

**Prerequisites for `pnpm test:mcp`:**

1. **Docker Compose running** (the same Postgres instance as dev):
   ```bash
   docker compose up -d
   ```

2. **Dedicated test database:** The test harness creates and uses a database named `canonspec_test` on your existing Postgres instance. It must exist beforehand. The harness will:
   - Run `prisma migrate deploy` to set up the schema
   - Seed it with test fixtures
   - Truncate tables before/after each test run

   To create the test database once:
   ```bash
   docker exec <postgres-container-name> psql -U canonspec -c "CREATE DATABASE canonspec_test;"
   ```
   
   (Find the container name with `docker compose ps` — typically `canonspec-postgres-1` or similar.)

3. **Run the tests:**
   ```bash
   pnpm test:mcp
   ```

   Tests run in serial (not parallel) and take ~5-10 seconds. The harness refuses to run against any database not named `*_test`, as a safety guard.

#### Core-Unit Tests (`lib/spec-write/`)

If you want to run the vitest suite covering `apps/web/src/lib/spec-write/*.ts` (the write-tool cores shared between the UI's Server Actions and the MCP write tools), a **separate** dedicated database is required — this is NOT the same database `pnpm test:mcp` uses:

```bash
pnpm test:unit
```

Test fixtures grant like the phase-1 migration did: `createTestUser` / `createTestProject` give every global editor/reviewer that role on every project, in whichever order the rows are created. Access tests opt out with `{ grantExisting: false }` and call `grantProject(userId, projectId, roles)` explicitly.

**Prerequisites for `pnpm test:unit`:**

1. **Docker Compose running** (same Postgres instance as dev and `test:mcp`):
   ```bash
   docker compose up -d
   ```

2. **A separate dedicated database**, `canonspec_unit_test` — this harness truncates tables between test cases, and sharing `canonspec_test` with the Playwright MCP harness would truncate rows out from under that suite's running server mid-request. It must exist before the first run:
   ```bash
   docker exec <postgres-container-name> psql -U canonspec -c "CREATE DATABASE canonspec_unit_test;"
   ```
   (Same container as above — find it with `docker compose ps`.)

3. **Run the tests:**
   ```bash
   pnpm test:unit
   ```

   The vitest `globalSetup` runs `prisma migrate deploy` against `canonspec_unit_test` automatically on first run. Like `test:mcp`, this harness refuses to run against any database not ending in `_unit_test`, as a safety guard — and it is NOT wired into root `pnpm test`, which stays database-less by design.

#### HTML Design Renderer and Render Tests

Designs made from an HTML file are rendered by Chromium in a separate container (`apps/renderer`); the app never runs Chromium itself. Start it once (rebuild after changing `apps/renderer`):

```bash
docker compose up -d --build renderer   # listens on 127.0.0.1:3100 (RENDERER_WS_URL)
```

Without it the rest of the app works; only HTML designs fail with "renderer unavailable". Keep its port on loopback: the endpoint is unauthenticated (see `apps/renderer/README.md`).

The render suite drives the real container and reuses the `canonspec_unit_test` database above. Some tests load Tailwind and Google Fonts from their CDNs, so it needs the Internet:

```bash
pnpm --filter web test:render
```

Renderer proxy tests (no Docker, fake browser): `pnpm --filter @canonspec/renderer test`.

### Next Steps

- **Agent Access (MCP):** To use the MCP endpoint for agent-based spec automation, see [`docs/agent-access.md`](./agent-access.md). You can create an API key at **Settings → API Keys** and connect Claude Code, Codex CLI, or OpenCode to fetch specs and design images programmatically — and, with a key whose owner holds the project roles for it, author spec content back (create items/sections/screens, anchor items to designs, comment, and submit for review). Creating a project needs an admin or a team lead.

- **Figma Import (Phase 3):** To use the Figma import feature, you'll need:
  - A Figma Personal Access Token (PAT) with file read access
  - The `FIGMA_TOKEN_ENCRYPTION_KEY` env var set (see above)
  - Then navigate to **Settings → Figma Token** to save your PAT, and use **Import** from a Screen to paste a Figma frame URL
- **Excel Import (Phase 2026-08-12 shipped):** Bulk-import spec items from an Excel sheet into a screen. On a screen with at least one design imported, click the **Import Excel** button in the curate board header. The flow guides you through: upload `.xlsx` → pick sheet → pick design (or "No design" for unanchored items) → preview auto-matched items → import. Auto-matched items require confirmation in the board's "Needs review" group before they appear in the viewer.
- **Auth (shipped 2026-08-14):** Every page, Server Action, and the background-image/export-download routes require a signed-in user. Sign in with GitHub; only users an admin has added on `/admin/users` (or bootstrap admins from `ADMIN_GITHUB_LOGINS`) are admitted. To work locally without an OAuth App, set `ALLOW_DEV_AUTH_FALLBACK="1"` (development only). See `docs/system-architecture.md` → Authentication & Authorization.
- **Roles / RBAC:** The global role is `admin` or `member` (default `member`). `admin` holds every role on every project, manages roles at `/admin/users` and creates teams. A member's abilities inside a project (`viewer`, `editor`, `reviewer`, `maintainer`) come from grants made in the project's **Settings → Access**, directly or through the teams they belong to. Creating a project needs an admin or the lead of at least one team. See `ADMIN_GITHUB_LOGINS` above for bootstrapping the first admin, and `docs/system-architecture.md` → Roles (RBAC) for the full picture.
- **Review Gate (shipped 2026-08-14):** Screens move `draft` → `review` → `approved` from the panel in the curate/view header. An `approved` screen is **locked** — every spec-content mutation is refused until a project maintainer reopens it. Per-node comment threads live in the spec item modal. See `docs/system-architecture.md` → Review Gate & Node Comments.
- **Version History (shipped 2026-08-17):** Every save of a spec item writes a full-state revision. Open a spec item → **History** tab to list revisions, diff any two, or restore one (restoring is just another save, so nothing is ever lost). See `docs/system-architecture.md` → Version History & Diff.
- **Development:** See [`codebase-summary.md`](./codebase-summary.md) for a file-level map, [`code-standards.md`](./code-standards.md) for the conventions to follow, [`system-architecture.md`](./system-architecture.md) for the data model and contracts, and [`project-roadmap.md`](./project-roadmap.md) for what is shipped vs. open.
