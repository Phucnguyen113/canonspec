# screen-spec

Screen-spec on your own machine. This package runs the Screen-spec app locally (its own Postgres, web UI and HTML renderer) and gives coding agents a stdio MCP server that starts it on demand. Nothing leaves your machine: every listener binds `127.0.0.1`.

Supports macOS and Linux with Node 22.12 or newer.

## Commands

| Command | Does |
|---|---|
| `screen-spec init [--json]` | Start the server (first run sets up the data home) and print its URL |
| `screen-spec mcp` | Run the stdio MCP bridge; point your agent harness at this |
| `screen-spec start` / `stop` | Start or stop the local server |
| `screen-spec status [--json]` | Show whether the server runs, and where |
| `screen-spec ui [--open]` | Print the link that opens the web UI signed in (it holds a secret token: don't share it); `--open` opens the browser signed in instead and prints only the plain address |
| `screen-spec logs` | Last 200 lines of `logs/server.log` and `logs/renderer.log` |
| `screen-spec project list [--json]` | List projects |
| `screen-spec project create <name> [--json]` | Create a project |
| `screen-spec upgrade` | Install the latest version when run from `~/.screen-spec/runtime`; otherwise prints the npm command |
| `screen-spec version` | Print the version |

With `--json`, a command prints one JSON object on stdout.

The server stops by itself after 30 minutes with no requests; the next MCP call or `start` brings it back.

## Where data lives

Everything is under `~/.screen-spec/`: the database (`pgdata`), uploads, logs, the Chromium download (`browsers`), the machine-wide install (`runtime`) and `server.json`, which holds the keys and passwords the app generated for this machine (mode 0600). The directory and what it keeps are readable by your user only (mode 0700), and the web UI signs in only a browser that `screen-spec ui --open` opened or that opened the link `screen-spec ui` prints, so other people with an account on the same computer cannot see your specs.

To remove Screen-spec completely:

1. Run `screen-spec stop`, then delete the directory:

   ```sh
   rm -rf ~/.screen-spec
   ```

2. Remove the MCP entries the setup skill added, for the agents you set up:
   - Claude Code: in each repository you set up for this machine only, run `claude mcp remove spec-tool --scope local`.
   - Codex: delete the `[mcp_servers.spec-tool]` table from `~/.codex/config.toml`.
   - OpenCode: delete the `spec-tool` entry under `mcp` in `~/.config/opencode/opencode.json`.

   Each repository also keeps its `.screen-spec.json` (listed in `.git/info/exclude`); delete it too.

Set `SCREEN_SPEC_HOME` to use another directory instead.

## Building from source (contributors)

`pnpm --filter screen-spec build` builds the package into `dist/`. It runs `next build` in `apps/web` with `SCREEN_SPEC_STANDALONE=1` and `NEXT_PUBLIC_REALTIME_URL=same-origin`, which overwrites `apps/web/.next` with that standalone, same-origin build. Before running the app from source again (`next start`), run `pnpm --filter web build` again.

## Licence

MIT, as the repository.
