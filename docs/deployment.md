# Deployment: a team server

> Just using Screen-spec on your own computer? You need no server: see the Quick Start in the [README](../README.md#quick-start).

A team server is one Screen-spec that the whole team opens in the browser and connects their agents to. There are two ways to run one:

- **[Fastest: `screen-spec serve`](#fastest-screen-spec-serve)**: one command on a Linux server. It sets up HTTPS, GitHub sign-in, the database, and a service that starts again after a reboot. Start here.
- **[Advanced: run from source](#advanced-run-from-source)**: build the app from this repository and set up Postgres, systemd and nginx yourself. Use it for what `serve` does not do: Screen-spec under a path of a domain that another app already uses (`example.com/screen-spec`), a server without systemd, or a modified app.

## Fastest: `screen-spec serve`

> This needs the npm release of `screen-spec` 0.2.0 or newer. Until it is out, use [Advanced: run from source](#advanced-run-from-source).

**Your agent can walk you through it.** With the agent kit installed (`npx github:Phucnguyen113/screen-spec-agent`), ask your agent to set up a Screen-spec team server on your Linux server. It runs the `screen-spec-server` skill: it checks the server over SSH, tells you which DNS record and GitHub OAuth App to create, and gives you the command to run. It shows every command before it runs it, and it never asks for your GitHub client secret. The steps below are the same thing by hand.

### What you need

- A Linux server with systemd (Ubuntu or Debian), that you reach over SSH as a normal user who can use `sudo`. Not root: `serve` refuses to run as root.
- [Node.js](https://nodejs.org) 22.12 or newer on that server (check with `node -v`).
- A domain or subdomain, like `spec.example.com`, whose DNS points at the server (an `A` record with its public address). A path under a domain (`example.com/screen-spec`) is not supported; for that, [run from source](#advanced-run-from-source).
- Ports 80 and 443 open to the internet (in your cloud's firewall or security group).
- Optional: Docker, for HTML designs (see [HTML designs need Docker](#html-designs-need-docker)).

### 1. Create a GitHub OAuth App

Team members sign in with GitHub. Create an OAuth App at <https://github.com/settings/applications/new> (for an organization: the org's Settings → Developer settings → OAuth Apps) with:

- Homepage URL: `https://<domain>`
- Authorization callback URL: `https://<domain>/api/auth/callback/github`

Then click **Generate a new client secret**. Keep the client ID and the secret at hand. The secret is a password: don't paste it into a chat or onto a command line.

### 2. Run the wizard

On the server, as your normal user:

```bash
npm install --prefix ~/.screen-spec/runtime screen-spec@latest
~/.screen-spec/runtime/node_modules/.bin/screen-spec serve --domain spec.example.com --admin <your-github-login> --github-client-id <client-id>
```

(`npx screen-spec serve ...` works too: it first installs itself into `~/.screen-spec/runtime`, so the service never runs from npm's cache.)

Once the service is installed, the wizard also puts the commands on your `PATH` as `screen-spec` and the short `sspec`, in the first of `~/.local/bin`, `~/bin`, Node's directory, `/opt/homebrew/bin` or `/usr/local/bin` that is on your `PATH` and writable by you (it never overwrites another program). The commands below use `sspec`; where it is not found, use the full path `~/.screen-spec/runtime/node_modules/.bin/screen-spec`.

The wizard asks for the client secret at a hidden prompt, and for anything you left out. Then it:

1. checks the machine: Linux with systemd, not root, ports 80 and 443 free;
2. saves its settings in `~/.screen-spec/team.json` (readable by you only);
3. downloads [Caddy](https://caddyserver.com), which gets the HTTPS certificate and renews it;
4. installs and starts the systemd service `screen-spec-team` (sudo asks for your password here; it refuses to replace a `screen-spec-team` service it did not install, and never touches the `screen-spec` service of a from-source deploy);
5. waits up to 3 minutes for `https://<domain>` to answer.

When it prints `Screen-spec <version> is running at https://<domain>`, open that address, sign in with GitHub as the admin, and add your team in **Admin → Users**. To check from any computer, `curl https://<domain>/__screen-spec/health` prints the version.

Other options:

| Option | Does |
|---|---|
| `--admin alice,bob` | More than one admin |
| `--github-client-secret-file <path>` | Read the client secret from a file instead of the prompt (for scripts). The secret is never accepted as a command-line argument, because other users of the machine can see those. The wizard tells you when you can delete the file. |
| `--behind-proxy` | Keep your own nginx in front (see below) |
| `--caddy` | Go back to Caddy after `--behind-proxy` |
| `--database-url-file <path>` | Use a Postgres you already have (RDS, say) instead of the built-in one. The file holds the `postgres://` URL. `--database-url <url>` also works, but shows the password to other users of the machine while the wizard runs. |
| `--port <n>` | The local port Caddy or nginx forwards to (default 3911) |

**To change a setting later,** run `serve` again with the new value. It keeps everything else from last time (press Enter at the secret prompt to keep the secret), and the same HTTPS setup unless you pass `--caddy` or `--behind-proxy`.

**If it stops,** it says what to fix in one sentence (ports in use, run as root, not Linux with systemd). Fix that and run the same command again. If it says the server did not answer within 3 minutes, the service stays installed and keeps trying; look at the logs (see [Upgrade, status, logs](#upgrade-status-logs)). The usual causes are DNS that does not point at the server yet, or ports 80/443 closed in the firewall. If it says Screen-spec is running but `https://<domain>` did not answer from the server itself, open the address from your own computer: some networks don't let a server reach its own public address.

### Already running nginx: `--behind-proxy`

If ports 80 and 443 are taken, usually by nginx serving other sites, `serve` stops and says so. You can stop that web server (only if it serves nothing you need), or keep it in front with `--behind-proxy`:

```bash
~/.screen-spec/runtime/node_modules/.bin/screen-spec serve --domain spec.example.com --behind-proxy
```

Screen-spec then listens on `127.0.0.1:3911` only, and the wizard prints an nginx `server` block for your domain:

```nginx
# Screen-spec at https://spec.example.com. TLS is yours: after adding this block, run
# sudo certbot --nginx -d spec.example.com   (it adds the certificate and the 443 listener)
server {
    listen 80;
    server_name spec.example.com;

    location / {
        proxy_pass http://127.0.0.1:3911;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_buffering off;
        proxy_read_timeout 3600s;
        client_max_body_size 30m;
    }
}
```

Put it in a file of its own (for example `/etc/nginx/sites-available/spec.example.com`, linked into `sites-enabled`), then:

```bash
sudo nginx -t
sudo systemctl reload nginx
sudo certbot --nginx -d spec.example.com
```

`certbot` adds the HTTPS certificate. Your other sites keep running.

### HTML designs need Docker

HTML designs are drawn by a browser that runs in an isolated container; a team server never runs that browser directly on the machine. When Docker is installed and the server's user can use it, the service downloads the image `ghcr.io/phucnguyen113/screen-spec-renderer:<version>` the first time (only when it is missing) and runs it on `127.0.0.1`. Without Docker, HTML designs are off on that server and `screen-spec status` shows `renderer: disabled`; everything else works.

To add Docker later: install it, add the user to the `docker` group (`sudo usermod -aG docker $USER`; note that members of that group can get root on the machine), then `sudo systemctl restart screen-spec-team`.

### 3. Your team connects

Each member signs in at `https://<domain>` and creates an API key in **Settings → API Keys**. Then, with the agent kit installed, they open their repository in their agent, ask "Set up Screen-spec for this repo", answer **your team's server**, and give `https://<domain>`. Details: [agent-access.md](./agent-access.md).

### Back up

```bash
sspec backup --out ~/screen-spec-backups
```

This writes one file (`screenspec-backup-<date>-<time>.tar.gz`) with every spec, design image and sign-in record, while the server keeps running. Keep it private. The wizard printed a `crontab` line for a nightly backup at 03:00; add it with `crontab -e`. Copy backups off the server now and then.

### Restore

Restoring replaces all data on this server with the backup's:

```bash
sudo systemctl stop screen-spec-team
sspec restore ~/screen-spec-backups/screenspec-backup-<date>-<time>.tar.gz --force
sudo systemctl start screen-spec-team
```

`--force` is needed on a server that has run before, since its database is not empty. The current design images are moved aside, not deleted (the restore prints where). Afterwards, people sign in again, and anyone who connected Figma on another server connects it again.

The backup file is the same kind that `pnpm instance:export` writes on a server run from source, so it also moves a team from a from-source server to `serve`: on the old server, run `pnpm instance:export --out ~/backups` (see [Migrating to a new server](#migrating-to-a-new-server)), copy the file over, and restore it as above. If the domain changes, update the GitHub OAuth App's URLs too. A backup made by an older release (before backups stopped using `pg_dump`) cannot be restored by `screen-spec restore`; it says so and how to make a new one.

### Upgrade, status, logs

```bash
sspec upgrade                               # install the latest version and restart the service (sudo)
sspec status                                # the version it serves, and the renderer state
sspec logs                                  # the end of the server and renderer logs
sudo journalctl -u screen-spec-team -n 50   # the service's own log
```

Back up before you upgrade. `upgrade` waits until the new version answers; the database is migrated when the new version starts. Start, stop or restart the server with `sudo systemctl start|stop|restart screen-spec-team`. The commands for a local server (`init`, `start`, `stop`, `ui`, `mcp`, `project`) refuse to run on a team server.

## Advanced: run from source

You build the app from this repository and run Postgres, systemd and nginx yourself. It is more
work than `serve`, and it is the path for a deployment under a subpath of a shared domain.

This is the verified, working procedure for deploying this app onto an EC2 instance that
already runs a different, unrelated app on the same domain — reachable at
`https://<domain>/<subpath>` (this deployment uses `/screen-spec`) via nginx path routing,
with **no new subdomain and no DNS change**. Every step below reflects what actually worked,
including fixes for problems only discovered during a real deploy — read the "Why" callouts,
they exist because the naive version of that step failed in production.

For local development, see [getting-started.md](./getting-started.md) instead — this doc is
production-only.

### Architecture

```
Internet ──HTTPS (443)──▶ nginx (existing, shared)
                             │
                             ├─ /                → other app (unchanged)
                             ├─ /screen-spec      → 301 → /screen-spec/en
                             ├─ /screen-spec/realtime → 127.0.0.1:<REALTIME_PORT> (WebSocket, systemd)
                             └─ /screen-spec/...  → 127.0.0.1:<PORT> (this app, systemd)
                                                       │
                                                       ▼
                                              Postgres (docker, 127.0.0.1 only)
```

- The Next.js app runs as a **systemd service**, bound to `127.0.0.1:<PORT>` only — never
  exposed directly to the internet. nginx is the only public-facing entry point, shared with
  the other app's existing config.
- The app's own Postgres runs in a **dedicated Docker container**, bound to `127.0.0.1` only,
  completely separate from whatever the other app uses.
- The app is compiled once with `NEXT_PUBLIC_BASE_PATH=/screen-spec` baked in at build time
  (Next.js `basePath`), so all its routes, assets, and cookies live under that prefix.

### Prerequisites

- SSH access to the EC2 instance, with a user in the `docker` group (so `docker compose`
  works without `sudo`).
- The existing nginx config for the target domain, and permission to edit it.
- A GitHub OAuth App you can create (Settings → Developer settings → OAuth Apps).
- This repo cloned/pulled on the EC2 instance.

### 1. Database

```bash
cd ~/<checkout-path>
pnpm install --frozen-lockfile
```

> **Why install here first:** `prisma migrate deploy` later needs the `prisma` CLI and the
> generated client (`postinstall` runs `prisma generate`) — doing this after creating the DB
> container just wastes a round trip when it fails.

Copy `docker-compose.yml` to a prod-specific file (do **not** run the original unmodified —
it binds Postgres to every network interface and ships a throwaway default password):

```bash
cp docker-compose.yml docker-compose.prod.yml
```

Edit `docker-compose.prod.yml`:
- `ports: - '127.0.0.1:5432:5432'` — **bind to `127.0.0.1` explicitly**, not `5432:5432`
  alone (Docker defaults that to `0.0.0.0`, reachable from the whole internet on a box that
  already serves live traffic). If `5432` is already taken by something else on the host
  (check with `ss -tlnp` first), use `127.0.0.1:5433:5432` instead and adjust `DATABASE_URL`
  accordingly later.
- `POSTGRES_PASSWORD:` — replace with a **hex** secret (see next section for why), not the
  file's default.
- **Delete the `pgadmin` service entirely** — it's dev-only tooling with public default
  credentials (`admin@screenspec.dev` / `admin`); don't ship it.

```bash
docker compose -f docker-compose.prod.yml up -d postgres
```

#### Generating secrets — use `hex`, not `base64`, for anything that goes in a URL

```bash
openssl rand -hex 24   # POSTGRES_PASSWORD
openssl rand -base64 32   # NEXTAUTH_SECRET (fine — never embedded in a URL)
openssl rand -base64 32   # FIGMA_TOKEN_ENCRYPTION_KEY (same)
```

> **Why hex for the DB password:** `openssl rand -base64` commonly outputs `/`, `+`, and `=`.
> Embedded directly in a `postgresql://user:PASSWORD@host:port/db` connection string, these
> characters break URL parsing — Prisma fails with `P1013: invalid port number in database
> URL` even though the password itself is fine. `hex` output only ever contains `0-9a-f`, so
> it's always URL-safe with zero encoding. (If you must use base64 for a password already in
> a URL, percent-encode `/`→`%2F`, `+`→`%2B`, `=`→`%3D` — but hex avoids the whole class of
> bug.)

> **If you ever change `POSTGRES_PASSWORD` after the container already started once:**
> Postgres only applies `POSTGRES_PASSWORD` on the *first* initialization of its data volume.
> Editing the compose file and re-running `up -d` does **not** change the password on an
> existing volume — you'll get `P1000: Authentication failed` even though the password in
> your files is correct. Either `ALTER USER screenspec WITH PASSWORD '...'` inside the
> running container, or (fine on a fresh deploy with no real data yet)
> `docker compose -f docker-compose.prod.yml down -v` to drop the volume and recreate clean.

#### Register the GitHub OAuth App

Callback URL: `https://<domain>/screen-spec/api/auth/callback/github`

#### Create `apps/web/.env`

Copy `apps/web/.env.example` to `apps/web/.env` and fill in:

```bash
DATABASE_URL="postgresql://screenspec:<hex-password>@localhost:5432/screenspec?schema=public"
NEXTAUTH_URL="https://<domain>/screen-spec/api/auth"
NEXTAUTH_SECRET="<generated>"
FIGMA_TOKEN_ENCRYPTION_KEY="<generated>"
GITHUB_CLIENT_ID="<from OAuth App>"
GITHUB_CLIENT_SECRET="<from OAuth App>"
ADMIN_GITHUB_LOGINS="<real usernames>"
ALLOW_DEV_AUTH_FALLBACK=
MCP_ALLOWED_HOSTS="<domain>"
NEXT_PUBLIC_BASE_PATH="/screen-spec"
MCP_TRUST_PROXY_HTTPS_HEADER=      # leave empty for now — set in step 3, after nginx works
```

> **`MCP_ALLOWED_HOSTS` must be the bare hostname** — `spec.example.com`, not
> `https://spec.example.com` and not with a trailing path. Get this wrong (or
> leave it empty) and every MCP request from outside the box fails with
> `"Invalid Host: <domain>"` (HTTP 403) before it even reaches the API-key check — this is
> the single most common way the MCP endpoint fails after an otherwise-successful deploy.
> Like `MCP_TRUST_PROXY_HTTPS_HEADER`, editing this in `.env` needs `sudo systemctl restart
> screen-spec` to actually take effect.

> **Why `NEXTAUTH_URL` needs `/api/auth`, not just the subpath:** `next-auth` (v4, the
> version this app uses — not Auth.js v5) parses `NEXTAUTH_URL`'s path as its own literal API
> mount point, rather than appending `/api/auth` to whatever you give it. Setting it to just
> `https://<domain>/screen-spec` makes `next-auth` send GitHub a `redirect_uri` of
> `.../screen-spec/callback/github` — which doesn't exist, since the route handler actually
> lives at `.../screen-spec/api/auth/callback/github` (Next's `basePath` + the route file's
> own path). Verified by inspecting the real `redirect_uri` GitHub receives during a sign-in
> attempt; see `node_modules/next-auth/utils/parse-url.js` if you want the exact logic.

Lock down the file — it's on a box shared with another team's process:

```bash
chmod 600 apps/web/.env
```

#### Migrate

```bash
pnpm --filter web exec prisma migrate deploy
```

The first sign-in by a login in `ADMIN_GITHUB_LOGINS` creates that user as `admin`. Everyone else is added by an admin on `/admin/users`. A login an admin adds there that is also in `ADMIN_GITHUB_LOGINS` is promoted to `admin` on its first sign-in too, unless an admin has set its role in the meantime, so keep the variable to the people who should be admins.

### 2. Build and run the app

```bash
rm -rf apps/web/.next
pnpm build
```

> **Why `rm -rf .next` first:** `NEXT_PUBLIC_BASE_PATH` (and Next's `basePath` config) are
> baked into the build at compile time. If a `.next` directory exists from an earlier build
> that ran before `.env` had `NEXT_PUBLIC_BASE_PATH` set (or before it existed at all), Next
> may reuse stale build output that doesn't actually have the subpath configured — the app
> then runs but silently believes it's still at the domain root. Confirm what actually got
> baked in with:
> ```bash
> grep -o '"basePath":"[^"]*"' apps/web/.next/routes-manifest.json
> ```
> It must read `"basePath":"/screen-spec"`, not empty.

Find a free internal port (never exposed publicly — nginx proxies to it):

```bash
ss -tlnp   # confirm your chosen port, e.g. 3001, is free
```

Find the real paths to `pnpm` and `node` **as the user the service will run as** — systemd
does not read `.bashrc`/`nvm` shell init, so `/usr/bin/pnpm` is very likely wrong if you use
`nvm` or a per-user pnpm install:

```bash
which pnpm
which node
echo $PATH
```

Create `/etc/systemd/system/screen-spec.service` — **replace every path/user below with your
actual values from the commands above**, no placeholders left over:

```ini
[Unit]
Description=Screen-Spec Next.js app
After=network.target docker.service

[Service]
Type=simple
User=deploy
WorkingDirectory=/home/deploy/<checkout-path>/apps/web
EnvironmentFile=/home/deploy/<checkout-path>/apps/web/.env
Environment=PORT=3001
Environment=PATH=/home/deploy/.local/share/pnpm/bin:/home/deploy/.nvm/versions/node/vXX.X.X/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ExecStart=/home/deploy/.local/share/pnpm/bin/pnpm start
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

> **Why the explicit `Environment=PATH=...` line:** even after pointing `ExecStart` at
> pnpm's real absolute path, pnpm's own shebang (`#!/usr/bin/env node`) needs `node` to be
> resolvable — and systemd's default `PATH` is a minimal `/usr/bin:/bin`, which won't include
> an nvm-installed Node. Without this, the service fails with `code=exited, status=203/EXEC`.

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now screen-spec.service
systemctl status screen-spec        # must show "active (running)"
curl -s http://127.0.0.1:3001/screen-spec/ | head    # must return HTML, not a connection error
```

If it doesn't come up, `sudo journalctl -u screen-spec -n 50 --no-pager` shows the real
error — `status=217/USER` means the `User=` value is wrong/unresolvable, `status=203/EXEC`
means the `ExecStart` binary path (or its own runtime dependency, like `node`) can't be found.

#### Realtime service (presence and live refresh)

A second, small process (`apps/web/realtime/server.ts`, run through `tsx`, which is a
dependency) serves WebSockets and listens to Postgres `NOTIFY screen_events`. It holds
presence in memory only. Pick a free internal port (e.g. 3401), add to `apps/web/.env`:

```
REALTIME_PORT=3401
NEXT_PUBLIC_REALTIME_URL="wss://<domain>"
```

`NEXT_PUBLIC_REALTIME_URL` is the WebSocket origin only, no path (the browser appends
`/screen-spec/realtime`), and it is baked in at build time, so set it **before** `pnpm build`
(or rebuild after adding it). Leave it empty to run without realtime. The process reads the same
`.env` plus `NEXTAUTH_URL`, `NEXT_PUBLIC_BASE_PATH` and `DATABASE_URL`, and accepts only
connections whose `Origin` matches `NEXTAUTH_URL`.

Create `/etc/systemd/system/screen-spec-realtime.service` (same user, paths and `PATH` as the
app service above):

```ini
[Unit]
Description=Screen-Spec realtime (presence)
After=network.target docker.service screen-spec.service

[Service]
Type=simple
User=deploy
WorkingDirectory=/home/deploy/<checkout-path>/apps/web
EnvironmentFile=/home/deploy/<checkout-path>/apps/web/.env
Environment=PATH=/home/deploy/.local/share/pnpm/bin:/home/deploy/.nvm/versions/node/vXX.X.X/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ExecStart=/home/deploy/.local/share/pnpm/bin/pnpm --filter web realtime
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now screen-spec-realtime.service
systemctl status screen-spec-realtime   # must show "active (running)"
curl -s -i http://127.0.0.1:3401/screen-spec/realtime/healthz | head -1   # 200 when listening to Postgres, 503 when not
```

Stopping the service (`systemctl stop`) closes sockets with code 1001; browsers reconnect with
backoff, and the app itself keeps working without realtime meanwhile.

### 3. nginx

Locate the existing config for the domain and **back it up before touching it**:

```bash
sudo nginx -T | grep -B2 -A2 "server_name <domain>"
sudo cp <file> <file>.bak-$(date +%s)
```

Insert these blocks inside the domain's existing `server { listen 443 ssl; ... }` block,
**above** any catch-all `location /`:

```nginx
# Bare basePath root has no real page of its own (all content lives under a locale prefix,
# e.g. /screen-spec/en) -- send it straight to the default locale instead of a bare 301 to
# a trailing-slash form (see the warning below for why that specific alternative loops).
location = /screen-spec {
    return 301 /screen-spec/en;
}

# WebSocket for realtime presence -- must come BEFORE `location /screen-spec/`.
location /screen-spec/realtime {
    proxy_pass http://127.0.0.1:3401;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_read_timeout 3600s;
}

location /screen-spec/ {
    proxy_pass http://127.0.0.1:3001;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Real-IP $remote_addr;
}
```

> **Why `proxy_read_timeout 3600s`:** nginx closes a proxied connection after 60 s without data
> by default. Clients ping every ~15 s, but a long timeout keeps idle tabs connected instead of
> reconnecting every minute. The `Upgrade`/`Connection` headers are what let the WebSocket
> handshake through; without them the browser gets a 400 and realtime stays off.

> **Do NOT write `location = /screen-spec { return 301 /screen-spec/; }`** (redirecting the
> bare path to the same path with a trailing slash added). This causes an infinite redirect
> loop in production: Next.js's own default `trailingSlash: false` behavior does the exact
> *opposite* normalization internally (redirecting `/screen-spec/` → `/screen-spec`,
> stripping the slash) — the two redirects fight forever
> (`ERR_TOO_MANY_REDIRECTS`/`net::ERR_TOO_MANY_REDIRECTS`). Redirecting straight to a real
> localized path (`/screen-spec/en`) sidesteps this instead of trying to make nginx and
> Next.js agree on trailing-slash conventions.
>
> This does mean the bare `/screen-spec` link always lands on the `en` locale (the app's
> fallback) rather than auto-detecting the visitor's browser language — direct links to
> `/screen-spec/vi` or `/screen-spec/ja` are unaffected, and the language switcher remembers a pick. Acceptable for an internal tool; revisit if that ever
> matters.

`proxy_pass` deliberately has **no path** after the port — that forwards the full incoming
URI unchanged, which is what Next's `basePath` handling expects on the receiving end. Adding
a path here would strip the prefix and break routing.

#### Figma plugin uploads

The Figma plugin uploads a frame's PNG (scale 2) and its layer tree in one request: 5-15 MB for
a long page, capped at 25 MB by the app (requests over 30 MB are refused with 413 before the body
is read). nginx's default `client_max_body_size` is 1 MB, so add a more specific location
**above** `location /screen-spec/`:

```nginx
location /screen-spec/api/plugin/ {
    client_max_body_size 30m;
    proxy_pass http://127.0.0.1:3001;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Real-IP $remote_addr;
}
```

> **Why a separate location:** raising the limit for the whole app would let any route accept
> 30 MB bodies; only the plugin needs it. Without this block the plugin's uploads fail with
> `413 Request Entity Too Large` from nginx before the app ever sees them.

Build the plugin against the production URL (base path included):

```bash
FIGMA_PLUGIN_SERVER_URL=https://<domain>/screen-spec pnpm --filter @screen-spec/figma-plugin build
```

and distribute `apps/figma-plugin/dist/` (see `apps/figma-plugin/README.md`).

```bash
sudo nginx -t          # must pass clean before reloading
sudo systemctl reload nginx    # reload, not restart -- doesn't drop the other app's connections
```

Test **through nginx**, not the `curl 127.0.0.1:3001` shortcut above:

```bash
curl -I https://<domain>/                 # other app: must be unaffected
curl -I https://<domain>/screen-spec      # must 301 -> /screen-spec/en
curl -I https://<domain>/screen-spec/en   # must load the app
curl -i https://<domain>/screen-spec/realtime/healthz   # must be 200 (503 = realtime lost its Postgres LISTEN)
```

Once this confirms nginx correctly sets `X-Forwarded-Proto` (the app receives HTTPS-scoped
requests correctly), turn on the MCP endpoint's HTTPS trust flag and restart (**restart**, not
reload — a new env var needs the process to re-read its environment; this doesn't touch the
other app):

```bash
# in apps/web/.env: MCP_TRUST_PROXY_HTTPS_HEADER=1
sudo systemctl restart screen-spec
```

Without this step the MCP endpoint (`/api/mcp`) 403s every real (non-loopback) request by
design — it refuses to trust a forwarded-HTTPS claim until this is explicitly confirmed safe.

#### Rate limits

`/api/mcp` and `/api/plugin/*` are limited per user in the app (`apps/web/src/lib/rate-limit.ts`):
MCP 60 calls/min (writes 30/min and 500/hour, image tools 10/min), plugin 90/min (uploads 20/min,
at most 2 at once), and an address that sends 20 bad API keys within 5 minutes is locked out for
15 minutes. The limiter reads the caller's address from the `X-Real-IP` header the nginx blocks
above set, and keeps its state in memory -- fine for this single systemd process, not for two.

`RATE_LIMIT_MODE` starts unset, which means **log only**: nothing is refused, and each would-be
refusal is logged at most once a minute per user and limit. Run it like that for a week, then:

```bash
journalctl -u screen-spec --since "7 days ago" | grep "\[rate-limit\]"
```

No lines means no real user came near a limit: set `RATE_LIMIT_MODE=enforce` in
`apps/web/.env` and restart. Lines from real use mean that limit is too tight: raise it with
`RATE_LIMIT_<NAME>="limit/windowSec[/burst]"` (e.g. `RATE_LIMIT_PLUGIN_UPLOAD="30/60"`) first.
A changed limit only needs a restart, not a rebuild.

### 4. Verify

From an external browser (not the EC2 box), in a private/incognito window (to avoid a stale
cached redirect from earlier testing):

1. `https://<domain>/screen-spec` → redirects once to `/screen-spec/en`, loads cleanly.
2. Sign in with GitHub. Confirm in devtools the session cookie's `Path` is `/screen-spec`,
   not `/` — it must **not** be sent to the other app sharing this domain.
3. Open a project → screen → curate board; confirm a design's background image renders (no
   404s on `_next/static/*` or `/screen-spec/api/*` in the network tab).
4. Test the MCP endpoint with a real API key — see [agent-access.md](./agent-access.md):
   ```bash
   curl -s https://<domain>/screen-spec/api/mcp -X POST \
     -H "Authorization: Bearer <api-key>" -H "Content-Type: application/json" \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
   ```
   A JSON-RPC error response tells you exactly which check to fix, in the order the route
   checks them: `"Invalid Host: <domain>"` → fix `MCP_ALLOWED_HOSTS` (bare hostname, no
   scheme/path); `"Non-loopback host requires HTTPS"` → set
   `MCP_TRUST_PROXY_HTTPS_HEADER=1`; `"Unauthorized"` → the API key itself is wrong/revoked.
   **Both of the first two env vars need `sudo systemctl restart screen-spec` to take
   effect** — editing `.env` alone does nothing until the process restarts.
5. Open the same screen in two browsers as different users: each should see the other's avatar,
   and a change saved in one should refresh in the other. Nothing appears? Check devtools
   → Network → WS for `/screen-spec/realtime` (101 = fine; 400 = nginx `Upgrade` headers;
   403/1008 = `Origin` does not match `NEXTAUTH_URL`) and that `NEXT_PUBLIC_REALTIME_URL` was set at build.
6. Re-check `https://<domain>/` — the other app must be exactly as it was before any of this.

### Updating an existing deployment

```bash
cd ~/<checkout-path>
git pull
pnpm install --frozen-lockfile
pnpm --filter web exec prisma migrate deploy   # if new migrations exist
```

**After the new build is running** (and again after any rollback and roll-forward), give a business-rule code to every rule that has none:

```bash
(cd apps/web && pnpm exec tsx scripts/backfill-rule-numbers.ts)
```

A rule created by the previous build while the deploy was rolling out, or by an older build after a rollback, is stored without a `BR-n` number and shows as `BR-?` in the app (`BL-<badge>` in the viewer) until it gets one. The script numbers only those rows (continuing after each screen's highest number, in badge order) and never changes an existing number. It is idempotent and safe to run while the app is up; a second run prints `Numbered 0`.

**Once, when upgrading to the org-membership release (phase 3)**, while `ALLOWED_GITHUB_LOGINS` is still in `apps/web/.env`, first run the dry run (the app can keep running for this; it changes nothing):

```bash
(cd apps/web && pnpm exec tsx scripts/import-allowed-logins.ts)
```

It prints three lists. Check all of them before continuing:

- **Create**: logins in `ALLOWED_GITHUB_LOGINS` that have never signed in. Each gets a `member` row an admin could have pre-added. If such a login is also in `ADMIN_GITHUB_LOGINS`, the bootstrap still applies: that person becomes `admin` on their first sign-in (see below).
- **Deactivate**: everyone named here loses access (sessions, grants, team memberships and API keys are removed).
- **Will be able to sign in as admin via ADMIN_GITHUB_LOGINS but are NOT on ALLOWED_GITHUB_LOGINS**: until now `ALLOWED_GITHUB_LOGINS` kept these logins out even though they were in `ADMIN_GITHUB_LOGINS`. From this release on they can sign in, as `admin`. The script does not change them. Before starting the new build, trim `ADMIN_GITHUB_LOGINS` in `apps/web/.env` to the people who should still be able to bootstrap as admins.

How `ADMIN_GITHUB_LOGINS` behaves from this release on: it (a) lets a login with no `User` row at all sign in (the fresh-database bootstrap), and (b) promotes to `admin`, on that person's **first** sign-in, any row whose role no admin has set yet (`roleSetBy` is null). That includes rows an admin pre-added on `/admin/users` and rows this import creates. Once someone has signed in, or an admin has changed their role, the variable no longer affects them.

When the lists are right, stop the app so nobody signs in through the old build between the import and the restart, then apply:

```bash
sudo systemctl stop screen-spec
(cd apps/web && pnpm exec tsx scripts/import-allowed-logins.ts --apply)
```

Then delete `ALLOWED_GITHUB_LOGINS` from `apps/web/.env` (and trim `ADMIN_GITHUB_LOGINS` if the third list called for it), build, and start the new build:

```bash
rm -rf apps/web/.next && pnpm build
sudo systemctl start screen-spec
```

If `ALLOWED_GITHUB_LOGINS` is still set when the new build starts, the app logs a warning once (it no longer reads the variable).

Restart the realtime service together with the app (`sudo systemctl restart screen-spec screen-spec-realtime`): it runs the checked-out code directly, so it needs no build but does need a restart after `git pull`. Upgrading from a release without realtime: do the "Realtime service" part of section 2 and the `/screen-spec/realtime` nginx block first.

nginx config doesn't need touching for an app-only update. Only redo the nginx section if the
subpath itself changes.

### Migrating to a new server

Moves the whole instance (database and design images) to another server. Both commands are run from the repo root and need no Postgres client tools (`pg_dump`, `pg_restore`): the export reads every table itself, in one database snapshot. Only an archive made by an older release (backup format 1, written with `pg_dump`) still needs `pg_restore` to import: add `--docker-container <name>` to the import to use the one inside the database container (find the name with `docker ps`; with the prod compose file it is typically `<dir>-postgres-1`). The same archive also restores into a server set up with `screen-spec serve`, and a `screen-spec backup` file imports here (see [Restore](#restore)). Relative paths (`--out`, the archive argument) resolve from the directory you ran `pnpm` in, which is the repo root when you use these root commands.

> **The archive is sensitive.** It holds the whole database, including users' login sessions and their GitHub/Figma access tokens. It is created readable only by its owner (mode `600`); keep it that way, never commit it (`screenspec-backup-*.tar.gz` is git-ignored), and delete every copy once the new server is verified.

**Disk space.** Export and import each need free space of about 3× the size of `apps/web/uploads` plus the database data: a staging copy in the system temp directory, the archive itself, and on import the extracted copy plus the new `uploads` directory (and, for a format 1 archive, a temporary copy of the dump in the Postgres container's `/tmp`). If the root disk is small, put the staging directory elsewhere with `TMPDIR=/bigdisk/tmp pnpm instance:export …` (same for the import) and point `--out` at a disk with room.

1. **Old server:** the checkout must include these commands. Update the code and dependencies (no rebuild is needed to export), stop the app so nobody saves a change on the old server after the export, then export:

   ```bash
   cd ~/<checkout-path>
   git pull
   pnpm install --frozen-lockfile
   sudo systemctl stop screen-spec
   pnpm instance:export --out ~/backups
   ```

   It prints the archive path (`screenspec-backup-YYYYMMDD-HHmmss.tar.gz`), size, image count and any warnings. (An older checkout told you to pass `--docker-container`; the export now ignores it.)

   If the old server has to stay in service after the export, `pnpm install` has changed the dependencies under its running build, so finish the update as in [Updating an existing deployment](#updating-an-existing-deployment) (migrations, `pnpm build`) before `sudo systemctl start screen-spec`.

2. **Copy** the archive to the new server: `scp ~/backups/screenspec-backup-*.tar.gz new-server:~/`.

3. **New server:** do [section 1](#1-database) up to and including [Create `apps/web/.env`](#create-appswebenv), and **skip** its `### Migrate` step. Use the **same** `FIGMA_TOKEN_ENCRYPTION_KEY` as the old server (saved Figma tokens cannot be decrypted otherwise) and, preferably, the same `NEXTAUTH_SECRET` (otherwise everyone is signed out). At this point only the database container is running.

4. **Instead of** `prisma migrate deploy`, restore the archive. The target must be empty (fresh database, no `apps/web/uploads`); newer migrations in this checkout are applied at the end. Run it as the user the app runs as (the `User=` of the systemd unit in section 2, e.g. `deploy`), **not** with `sudo` or as root, so the app can write to the restored `apps/web/uploads`:

   ```bash
   cd ~/<checkout-path>
   pnpm instance:import ~/screenspec-backup-*.tar.gz
   ```

   An archive made by an older release (format 1) needs `pg_restore`: add `--docker-container <name>` at the end to use the one in the database container.

   If the target is not empty (for example a re-run after a failure), add `--force`: it resets the database schema and moves the existing `uploads/` aside to `apps/web/uploads.bak-<timestamp>` (renamed, not deleted; the new name is printed).

5. Continue with [sections 2](#2-build-and-run-the-app), [3](#3-nginx) and [4](#4-verify) exactly as for a fresh install: build, create and start the systemd unit, configure nginx, and verify.

6. If the domain changed: update the nginx server name and certificate, the GitHub OAuth App callback URL, `NEXTAUTH_URL`, `MCP_ALLOWED_HOSTS`, and rebuild the Figma plugin with the new `FIGMA_PLUGIN_SERVER_URL`. The import prints this checklist when it finishes.

7. **Clean up** once the new server is verified: delete any `apps/web/uploads.bak-*` directories left by `--force`, and the archive on both servers (`~/backups/screenspec-backup-*.tar.gz` on the old one, `~/screenspec-backup-*.tar.gz` on the new one).

### Rollback

- **App misbehaving:** `sudo systemctl stop screen-spec` — the other app and nginx are
  unaffected; `/screen-spec` will 502/504 until restarted.
- **nginx change was wrong:** restore the `.bak` file from step 3, then
  `sudo nginx -t && sudo systemctl reload nginx`.
- **Database:** `docker compose -f docker-compose.prod.yml down` (add `-v` only if you also
  want to drop the data) — isolated from the other app's own database, if any.

### Reference

Full planning history, red-team review, and the original phase-by-phase breakdown:
[`plans/2026-08-28-deploy-ec2-shared-domain/`](../plans/2026-08-28-deploy-ec2-shared-domain/).
