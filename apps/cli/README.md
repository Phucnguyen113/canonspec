# screen-spec

Screen-spec on your own machine, or as your team's server. This package runs the Screen-spec app (its own Postgres, web UI and HTML renderer):

- **Locally**, it gives coding agents a stdio MCP server that starts the app on demand. Nothing leaves your machine: every listener binds `127.0.0.1`.
- **On a Linux server**, `screen-spec serve` sets it up for a team: HTTPS, GitHub sign-in, a systemd service. Guide: [`docs/deployment.md`](../../docs/deployment.md#fastest-screen-spec-serve).

Supports macOS and Linux with Node 22.12 or newer; `serve` needs Linux with systemd.

`sspec` is a shorter name for the same command: `sspec status` is `screen-spec status`. The machine-wide install keeps both in `~/.screen-spec/runtime/node_modules/.bin/`, which no shell searches, so `init`, `start` and `serve` link `screen-spec` and `sspec` into the first of `~/.local/bin`, `~/bin`, Node's own directory, `/opt/homebrew/bin` and `/usr/local/bin` that is already on your `PATH` and writable by you. They never create a directory, edit your shell profile or run as root, and never overwrite anything but your own links to a screen-spec install (not an `npm install -g screen-spec`, another tool called `sspec`, or another user's link): `init` says which one it left alone. When no directory fits, `init` prints a one-line command you can run yourself to add an alias; until then, use the full path `~/.screen-spec/runtime/node_modules/.bin/screen-spec`.

## Quick start

```sh
npx screen-spec init
```

The first time, this installs screen-spec for your user in `~/.screen-spec/runtime` (a few hundred MB, so it can take a few minutes), starts the server and prints its address. Then open a new terminal and use the short name, e.g. `sspec ui --open` or `sspec status`. Running `npx screen-spec init` again reuses that install (it never replaces a newer one with an older one).

To install it yourself instead:

```sh
npm install --prefix ~/.screen-spec/runtime screen-spec@latest
~/.screen-spec/runtime/node_modules/.bin/screen-spec init
```

To connect a coding agent, use the agent kit's `screen-spec-setup` skill (see [`docs/getting-started.md`](../../docs/getting-started.md)); it does all of this for you.

## Commands

| Command | Does |
|---|---|
| `screen-spec init [--json]` | Start the server (first run sets up the data home) and print its URL; run through `npx`, it first installs screen-spec into `~/.screen-spec/runtime` and runs from there |
| `screen-spec mcp` | Run the stdio MCP bridge; point your agent harness at this |
| `screen-spec start` / `stop` | Start or stop the local server |
| `screen-spec status [--json]` | Show whether the server runs, and where |
| `screen-spec ui [--open]` | Print the link that opens the web UI signed in (it holds a secret token: don't share it); `--open` opens the browser signed in instead and prints only the plain address |
| `screen-spec logs` | Last 200 lines of `logs/server.log` and `logs/renderer.log` |
| `screen-spec backup [--out <dir>]` | Write one backup file of all data (database and design images) into `<dir>` (default: the current directory), while the server runs |
| `screen-spec restore <file> [--force]` | Replace all data with a backup; the server must be stopped. `--force` when there is data already: the database is emptied and `uploads` moved aside, not deleted |
| `screen-spec project list [--json]` | List projects |
| `screen-spec project create <name> [--json]` | Create a project |
| `screen-spec upgrade` | Install the latest version when run from `~/.screen-spec/runtime`; otherwise prints the npm command |
| `screen-spec serve --domain <name>` | Set up this Linux server as the team's Screen-spec (see [Team server](#team-server)) |
| `screen-spec version` | Print the version |

With `--json`, a command prints one JSON object on stdout.

A backup holds every spec, design image and sign-in record: keep it private. It is the same file `pnpm instance:export` writes on a server run from source, so it moves data between the two. A backup made by an older release with `pg_dump` (format 1) is refused with how to make a new one.

The server stops by itself after 30 minutes with no requests; the next MCP call or `start` brings it back.

## Where data lives

Everything is under `~/.screen-spec/`: the database (`pgdata`), uploads, logs, the Chromium download (`browsers`), the machine-wide install (`runtime`) and `server.json`, which holds the keys and passwords the app generated for this machine (mode 0600). The directory and what it keeps are readable by your user only (mode 0700), and the web UI signs in only a browser that `screen-spec ui --open` opened or that opened the link `screen-spec ui` prints, so other people with an account on the same computer cannot see your specs.

To remove Screen-spec completely:

1. Run `screen-spec stop`, then delete the directory, and the `screen-spec` and `sspec` links `init` put on your `PATH`. The loop removes only links that lead into a screen-spec install, wherever `init` put them, and leaves any other program with those names alone:

   ```sh
   rm -rf ~/.screen-spec
   for d in ~/.local/bin ~/bin "$(dirname "$(command -v node)")" /opt/homebrew/bin /usr/local/bin; do
     for n in sspec screen-spec; do
       case "$(readlink "$d/$n" 2>/dev/null)" in
         */runtime/node_modules/.bin/screen-spec | */runtime/node_modules/.bin/sspec) rm "$d/$n" ;;
       esac
     done
   done
   ```

2. Remove the MCP entries the setup skill added, for the agents you set up:
   - Claude Code: in each repository you set up for this machine only, run `claude mcp remove spec-tool --scope local`.
   - Codex: delete the `[mcp_servers.spec-tool]` table from `~/.codex/config.toml`.
   - OpenCode: delete the `spec-tool` entry under `mcp` in `~/.config/opencode/opencode.json`.

   Each repository also keeps its `.screen-spec.json` (listed in `.git/info/exclude`); delete it too.

Set `SCREEN_SPEC_HOME` to use another directory instead.

## Team server

On a Linux server with systemd, as a normal user with sudo:

```sh
npm install --prefix ~/.screen-spec/runtime screen-spec@latest
~/.screen-spec/runtime/node_modules/.bin/screen-spec serve --domain spec.example.com
```

The wizard asks for what it needs (the GitHub OAuth App's client ID and secret, the admin's GitHub login), writes `~/.screen-spec/team.json` (mode 0600), downloads Caddy for HTTPS, installs the systemd service `screen-spec-team` and waits for `https://<domain>` to answer. Its options:

| Option | Does |
|---|---|
| `--domain <name>` | The domain or subdomain the team opens; no path |
| `--admin <login,...>` | GitHub login(s) of the admins |
| `--github-client-id <id>` | The GitHub OAuth App's client ID |
| `--github-client-secret-file <path>` | Read the client secret from a file; otherwise a hidden prompt asks. It is never a command-line argument |
| `--behind-proxy` | No Caddy: listen on `127.0.0.1:<port>` and print an nginx `server` block for your own nginx |
| `--caddy` | Back to Caddy after `--behind-proxy`. Without either flag, a rerun keeps the earlier choice |
| `--database-url-file <path>` / `--database-url <url>` | Use an existing Postgres instead of the built-in one; the file form keeps the password out of the process list |
| `--port <n>` | The local port Caddy or nginx forwards to (default 3911) |

Run it again to change a setting; it keeps the rest. HTML designs run in the Docker image `ghcr.io/phucnguyen113/screen-spec-renderer:<version>` when Docker is usable by this user, never Chromium on the host; without Docker they are off (`renderer: disabled`).

On a team server:

- `status` and `logs` report on the service (also `journalctl -u screen-spec-team`).
- `backup` reads the running server; `restore` needs it stopped first (`sudo systemctl stop screen-spec-team`, then `sudo systemctl start screen-spec-team` after).
- `upgrade` installs the latest version, downloads the Caddy it pins (with Caddy in front), restarts the service with sudo and waits until the new version answers; the database is migrated on start.
- `init`, `start`, `stop`, `ui`, `mcp` and `project` refuse: they are for a local server. Use `sudo systemctl start|stop|restart screen-spec-team`.

## Building from source (contributors)

`pnpm --filter screen-spec build` builds the package into `dist/`. It runs `next build` in `apps/web` with `SCREEN_SPEC_STANDALONE=1` and `NEXT_PUBLIC_REALTIME_URL=same-origin`, which overwrites `apps/web/.next` with that standalone, same-origin build. Before running the app from source again (`next start`), run `pnpm --filter web build` again.

## Releasing (maintainers)

`.github/workflows/cli-release.yml` releases on a tag push:

1. Set `version` in `apps/cli/package.json` and commit.
2. Tag `cli-v<version>` (the same version) and push the tag. The workflow refuses a tag that does not match `package.json`, or a version already on npm.
3. It builds the package and the renderer image, pushes the image to `ghcr.io/phucnguyen113/screen-spec-renderer:<version>`, smoke-tests the packed package, then publishes to npm. Publishing needs the repository secret `NPM_TOKEN`.

GHCR makes a new package private. After the first release, set the `screen-spec-renderer` package's visibility to public once, or team servers cannot pull it. Running the workflow by hand (workflow_dispatch) is a dry run: it builds and smoke-tests, and pushes and publishes nothing.

## Licence

MIT, as the repository.
