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
| `screen-spec ui [--open]` | Print the link that opens the web UI signed in; `--open` opens it in a browser |
| `screen-spec logs` | Last 200 lines of `logs/server.log` and `logs/renderer.log` |
| `screen-spec project list [--json]` | List projects |
| `screen-spec project create <name> [--json]` | Create a project |
| `screen-spec upgrade` | Install the latest version when run from `~/.screen-spec/runtime`; otherwise prints the npm command |
| `screen-spec version` | Print the version |

With `--json`, a command prints one JSON object on stdout.

The server stops by itself after 30 minutes with no requests; the next MCP call or `start` brings it back.

## Where data lives

Everything is under `~/.screen-spec/`: the database (`pgdata`), uploads, logs, the Chromium download (`browsers`), the machine-wide install (`runtime`) and `server.json`, which holds the keys the app generated for this machine (mode 0600).

To remove Screen-spec completely, run `screen-spec stop`, then delete the directory:

```sh
rm -rf ~/.screen-spec
```

Set `SCREEN_SPEC_HOME` to use another directory instead.

## Licence

MIT, as the repository.
