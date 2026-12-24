# canonspec

Canonspec on your own machine, or as your team's server. This package runs the Canonspec app (its own Postgres, web UI and HTML renderer):

- **Locally**, it gives coding agents a stdio MCP server that starts the app on demand. Nothing leaves your machine: every listener binds `127.0.0.1`.
- **On a Linux server**, `canonspec serve` sets it up for a team: HTTPS, GitHub sign-in, a systemd service. Guide: [`docs/deployment.md`](../../docs/deployment.md#fastest-canonspec-serve).

Supports macOS (arm64, x64), Linux (x64, arm64) and Windows x64 with Node 22.12 or newer; `serve` needs Linux with systemd. On Windows the short commands are `canonspec.cmd` and `cspec.cmd` in `%APPDATA%\npm`, and local data lives in `%USERPROFILE%\.canonspec`. Windows ARM64 is team setup only.

`cspec` is a shorter name for the same command: `cspec status` is `canonspec status`. The machine-wide install keeps both in `~/.canonspec/runtime/node_modules/.bin/`, which no shell searches, so `init`, `start` and `serve` link `canonspec` and `cspec` into the first of `~/.local/bin`, `~/bin`, Node's own directory, `/opt/homebrew/bin` and `/usr/local/bin` that is already on your `PATH` and writable by you. They never create a directory, edit your shell profile or run as root, and never overwrite anything but your own links to a canonspec install (not an `npm install -g canonspec`, another tool called `cspec`, or another user's link): `init` says which one it left alone. When no directory fits, `init` prints a one-line command you can run yourself to add an alias; until then, use the full path `~/.canonspec/runtime/node_modules/.bin/canonspec`.

## Quick start

```sh
npx canonspec init
```

The first time, this installs canonspec for your user in `~/.canonspec/runtime` (a few hundred MB, so it can take a few minutes), starts the server and prints its address. Then open a new terminal and use the short name, e.g. `cspec ui --open` or `cspec status`. Running `npx canonspec init` again reuses that install (it never replaces a newer one with an older one).

To install it yourself instead:

```sh
npm install --prefix ~/.canonspec/runtime canonspec@latest
~/.canonspec/runtime/node_modules/.bin/canonspec init
```

To connect a coding agent, use the `setup` skill of the Canonspec skills (see [`docs/getting-started.md`](../../docs/getting-started.md)); it does all of this for you.

## Commands

| Command | Does |
|---|---|
| `canonspec init [--json]` | Start the server (first run sets up the data home) and print its URL; run through `npx`, it first installs canonspec into `~/.canonspec/runtime` and runs from there |
| `canonspec mcp` | Run the stdio MCP bridge; point your agent harness at this |
| `canonspec start` / `stop` | Start or stop the local server |
| `canonspec status [--json]` | Show whether the server runs, and where |
| `canonspec ui [--open] [--to <url>]` | Print the link that opens the web UI signed in (it holds a secret token: don't share it); `--open` opens the browser signed in instead and prints only the plain address; `--to` lands on that page (a path, or an app URL such as the `url` a design push returns: only its path is kept) |
| `canonspec logs` | Last 200 lines of `logs/server.log` and `logs/renderer.log` |
| `canonspec backup [--out <dir>]` | Write one backup file of all data (database and design images) into `<dir>` (default: the current directory), while the server runs |
| `canonspec restore <file> [--force]` | Replace all data with a backup; the server must be stopped. `--force` when there is data already: the database is emptied and `uploads` moved aside, not deleted |
| `canonspec project list [--json]` | List projects |
| `canonspec project create <name> [--json]` | Create a project |
| `canonspec sync [--check] [--json]` | Write a read-only copy of the project's spec into `.canonspec/spec/` of the repository (see [Spec copy in the repository](#spec-copy-in-the-repository)); on a local repository it starts the local server as `mcp` does |
| `canonspec tools [<name>] [--json]` | List the server's operations (`name — title`), or one operation's description and input schema (see [Operations for agents](#operations-for-agents)) |
| `canonspec call <name> [<json> \| @<file> \| -] [--out <file>] [--json]` | Run one operation with JSON arguments and print its text result |
| `canonspec brief [--json]` | The linked projects' state in a few lines: open questions, NG and pending tests, criteria to re-check, open change requests |
| `canonspec import <folder\|file> [--ref <git-ref>] [--project <id>] [--dry-run] [--json] [--force] [--yes]` | Load a spec folder written in the `ssot` Markdown format into a project (see [Importing a spec folder](#importing-a-spec-folder)) |
| `canonspec check [<screenId>] [--project <id>] [--json]` | Run the reading checks of a screen, or of the project parts (see [Checking the reading layer](#checking-the-reading-layer)) |
| `canonspec checklist inspect\|import\|export\|update …` | Read, record, write or fill the team's QA checklist (xlsx or csv) with a profile (see [QA checklist](#qa-checklist)) |
| `canonspec skills install\|remove --agent <opencode\|agents> [--global] [--dir <path>]` | Copy the Canonspec skills into an agent's skills folder, or remove them (see [Skills for OpenCode and other agents](#skills-for-opencode-and-other-agents)) |
| `canonspec upgrade` | Install the latest version when run from `~/.canonspec/runtime`; otherwise prints the npm command |
| `canonspec serve --domain <name>` | Set up this Linux server as the team's Canonspec (see [Team server](#team-server)) |
| `canonspec version` | Print the version |

With `--json`, a command prints one JSON object on stdout.

A backup holds every spec, design image and sign-in record: keep it private. It is the same file `pnpm instance:export` writes on a server run from source, so it moves data between the two. A backup made by an older release with `pg_dump` (format 1) is refused with how to make a new one.

The server stops by itself after 30 minutes with no requests; the next MCP call or `start` brings it back.

## Spec copy in the repository

`canonspec sync` writes the spec as Markdown files into the repository, so agents and reviewers can read it offline and see it change in a diff. The small package `canonspec-sync` does the same for team repositories without installing the whole app:

```sh
canonspec sync [--check] [--json]
npx -y canonspec-sync [--check] [--json]
```

The `npx` package works on team repositories only; on a local-mode repository it answers "use canonspec sync". Both look for `.canonspec.json` upward from the current directory and write `.canonspec/spec/` next to it, in the primary language only:

- `README.md`: the index (overview, actors, screens with their status, flows).
- `_shared.md`: the shared specs (CS-xx).
- `changes/CR-<n>.md`: one file per change request, in any status (title, reason, members); a screen, a flow (in `README.md`), the overview (`README.md`) or a shared spec (`_shared.md`) held by an open change request carries an "In CR-n" line.
- `<screen id>.md`: one file per screen.

When the repository links several projects, each project gets its own folder (named from the project name) and `.canonspec/spec/README.md` indexes them. Every file starts with a "Generated by canonspec sync" notice. Sync removes only files that carry that notice; any other file in the folder is reported as "left alone". A hand-written file whose name differs only in case from a generated one stops sync, so nothing is overwritten by accident. Files that differ only in CRLF line endings count as unchanged. Sync is all or nothing: if any project fails, nothing is written.

`--check` writes nothing and only compares. With `--json`, the result is one JSON object on stdout.

| Exit code | Meaning |
|---|---|
| 0 | The copy was written, or is already in sync |
| 1 | `--check` found differences (nothing written) |
| 2 | Could not sync or compare: no `.canonspec.json`, the key env var is not set, the server is unreachable, the key was refused, or a server error |

On a team server the API key comes from the env var named by `keyEnv` in `.canonspec.json` (default `SPEC_TOOL_KEY`).

### Checking the copy in CI

On pull requests only (not on tags or release branches), and with the API key of a dedicated account:

```yaml
on: pull_request
jobs:
  spec-copy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npx -y canonspec-sync --check
        env:
          SPEC_TOOL_KEY: ${{ secrets.CANONSPEC_KEY }}
```

The job fails (exit 1) when the committed copy differs from the server's spec; run `canonspec sync` and commit the result.

## Importing a spec folder

`canonspec import` loads a folder of Markdown specs (`spec_format: ssot` in each `*_SPEC.md`) into a project. It reads the files itself, with no AI step, so the same folder gives the same result every time and you can run it again whenever the folder changes. A folder with `specs/<screen>/<screen>_SPEC.md`, `_QA.md` and `assets/` per screen, plus `specs/_common/` and `docs/`, is what it expects. A single `_SPEC.md` imports that screen alone.

1. Update the folder (`git pull`, or however the files reach you).
2. Dry run, to see the report without writing anything:

   ```sh
   canonspec import path/to/folder --dry-run
   ```

3. Read the report. Per screen it shows how many items, anchors, rules, acceptance criteria and questions are in the file and how many were read. The "in file" numbers come from a second, separate scan of the raw text, so a line starting with `!` means the reader missed or invented something (or left a row without the part of the file it came from: `! pieces`): that screen is not written until it is fixed (or you pass `--force`). A mismatch in `anchors` is only a warning; those items are imported without their box on the screenshot. The report also lists unresolved references, deleted rows (gone from the file, or still in it but with every part of their source now held by rows edited in Canonspec), renamed sections, and design images that left the file but stay. On a first dry run the shared specs do not exist yet, so references to them are counted on a `shared-spec references` line instead of listed as unresolved.

   Every import also stores the file itself, cut into source pieces (the frontmatter, each table row, each `BR-n` / `UI-n` rule, each AC and question, each heading's block), and links every row it writes to the pieces it came from. The report's source lines say what that found:

   - `source`: how many pieces the files hold and which were added, changed, removed or restored since the last import.
   - `edited in Canonspec since the last import, now kept as rewritten`: rows someone changed in Canonspec. A rewritten row is never overwritten by an import again, whatever the file says. One exception: a question's status, answer and priority always follow the file, rewritten or not (only its wording is kept). For now there is no way back from rewritten to following the file except deleting the row in Canonspec: the next import creates it again from the file. A "back to the file" action comes with the reading layer (part 2).
   - `stale (source changed)` / `stale (source removed)`: rewritten rows whose pieces changed in the file, or left it, with the pieces concerned (`B1 ← item:B1`). The change in the file is shown, never applied: someone decides how the rewritten row should follow it.
   - `not shown anywhere` (uncovered): pieces no row comes from, such as the related-screens or history sections.
   - `unclaimed text` (yellow on a terminal): lines of the file no piece holds, with their line numbers, so nothing is dropped without you seeing it.

   None of these stop the import; they are for you to read. The first line of each screen gives the commit range since the last import (`abc1234..def5678`, or `at def5678` the first time, `(dirty)` when the folder had uncommitted changes).
4. Import for real, then open the link printed under each screen (`→ open:`, the screen board with its version history):

   ```sh
   canonspec import path/to/folder
   ```

   Later runs on the same folder find the project by the folder's name, or take `--project <id>`.

Shared specs and the overview go in first, then the screens; the run then closes its source sync on the server, which marks the pieces of screens no longer in the folder as removed (`screens no longer in the folder: …`). A screen that failed or was blocked keeps its pieces. The command exits 0 when everything was written (stale rows, uncovered pieces and unclaimed text are information), and 2 when a screen failed or was blocked by a mismatch, the project part failed, or the sync could not be closed. A dry run exits the same way, so it tells you whether the real run would be blocked; it never closes a sync. `--force` has one job: write the screens whose counts disagree. It does not touch rows edited in Canonspec; nothing does. An approved screen is refused: reopen it first.

Inside a git repository the import records the commit it read, whether the folder had uncommitted changes, and the GitHub address of the `origin` remote, and stores each piece with its path in the repository. `--ref <git-ref>` (a branch, a tag, a commit, `HEAD~1`) imports the folder as it is at that commit instead of as it is on disk: it is read from git into a temporary folder, which is removed when the run ends, and nothing is checked out. It does not fetch: run `git fetch` first for a ref from the remote.

```sh
canonspec import path/to/folder --ref origin/main --dry-run
```

The project is `--project <id>`, else the one project in `.canonspec.json`, else the project already named after the folder (for a single `_SPEC.md`, the spec folder that holds its `specs/`, so both ways land in the same project), else a new one with that name (Vietnamese primary, Japanese second; it asks first unless `--yes`). So a re-run finds the project by folder name, or you can pass `--project <id>`. `--json` prints the report as one JSON object.

## Checking the reading layer

An agent that rewrites a screen into readable text (`write_reading_screen`) gets the reading checks back with every write. `canonspec check` runs the same checks on what is stored, for one screen or, with no screen id, for the project parts (shared specs, overview, roles, flows):

```sh
canonspec check sc0101
canonspec check --project <id> --json
```

It prints the counts (cards, parts, ACs and how many can be tested now, spec issues, stale elements, pieces not shown or not rewritten yet, acknowledged source changes no person has reviewed yet), then the errors (red on a terminal) and the warnings (yellow), grouped by check, at most 10 per check and `… and n more`. Errors are `own-pieces` (a rewritten card not linked to its own piece, such as item `B1` to `item:B1`) and `issue-quote` (a spec issue's quote no longer in its piece); a write that would leave one is refused, so on stored data they show only after a source change. The rest are warnings: coverage, one target per AC, an AC or a gap per card, split AC numbering, Japanese with its meaning, bare screen references, duplicate sentences, item boxes, and ACs waiting on a question that is no longer open.

The project is `--project <id>`, else the one project in `.canonspec.json`. It connects as `call` does. `--json` prints the result as one JSON object. Exit codes: `0` no errors (warnings allowed), `1` usage error, `2` the checks found errors, or the server reported an error.

## Operations for agents

The server's operations are the MCP tools; these commands reach them from any harness with a shell. They connect as `sync` does: a team repository goes to its server with the key from the env var, a local one to this machine's server (started if needed). `tools` and `call` also work outside a linked repository, against the local server.

```sh
canonspec tools                       # one line per operation
canonspec tools get_screen            # its description and input: name: type, required — description
canonspec call get_screen '{"screenCode":"EXP_001"}'
canonspec call write_screen_spec @spec.json --out result.txt
echo '{"screenCode":"EXP_001"}' | canonspec call get_screen -
```

`call` takes its arguments as inline JSON, `@<file>`, or `-` for stdin (default `{}`). When the operation takes a `projectId`, none is given and `.canonspec.json` links one project, that project is used; with several linked, give `projectId`. It prints the text result; `--json` prints the structured result; `--out <file>` writes it to a file and prints one line `Wrote <path> (<bytes> bytes)`.

`brief` prints each linked project's state under a `Canonspec project <name> (<id>):` line.

Exit codes: `0` done, `1` usage error (bad arguments, a missing `projectId`, an operation name `tools` does not list), `2` the server or the operation reported an error (message on stderr).

## QA checklist

The team's checklist file (xlsx, or csv exported from Google Sheets) stays the test document; a **profile** (`.canonspec/qa/<name>.profile.json`, committed) says where its header, columns and results are. `--profile` takes a file path, or a name looked up there. The server reads and writes the workbooks; the files go up to 14 MB.

```sh
canonspec checklist inspect <file> [--profile <p>] [--sheet <regex>]
canonspec checklist import <file> --profile <p> [--dry-run]
canonspec checklist export --profile <p> (--rows <rows.json> | --from-ac [--screens A,B]) [--template <xlsx>] [--template-sheet <name>] [--into] --out <file.xlsx>
canonspec checklist update <file> --profile <p> --results <updates.json>
```

- `inspect` shows each sheet's header row, columns with sample values, result words and AC references; with a profile, what it reads.
- `import` records the result of each acceptance criterion from the rows that reference it; `--dry-run` only reports.
- `export` writes rows an agent wrote (`{ "rows": [ … ] }`), or rows from the acceptance criteria, into the team's template (`--into` keeps the template's other sheets). It refuses to write over the template.
- `update` fills results (`[{ "id", "result", "tester"?, "date"?, "note"?, "run"?, "sheet"? }]`) into the file. It copies the original to `<file>.bak` first; close the file in Excel, or saving from Excel overwrites the results.

Every one takes `--project <id>` when the repository links several projects, and `--json` for the structured result. Same exit codes as `call`.

## Skills for OpenCode and other agents

Claude Code and Codex install the Canonspec skills from the marketplace. For OpenCode, and any agent that reads skills from a folder, copy them in:

```sh
canonspec skills install --agent opencode              # .opencode/skills/ of this repository
canonspec skills install --agent agents                # .agents/skills/ (agents that don't use the Canonspec plugin)
canonspec skills install --agent opencode --global     # ~/.config/opencode/skills/ ($XDG_CONFIG_HOME if set)
canonspec skills install --agent agents --global       # ~/.agents/skills/
canonspec skills remove --agent opencode               # takes them out again
npx -y canonspec-sync skills install --agent agents    # the same, without the full CLI
```

Without `--global` the skills go into the git root of the current directory (or the current directory outside a repository); `--dir <path>` picks another project folder. Committing the copies or git-ignoring them is the team's choice. `.claude/skills` is never written, so a Claude Code user who has the plugin does not get every skill twice.

Each folder it writes holds a `.canonspec-skill` file with the package version. Running `install` again replaces those folders with this package's skills (a file the new version dropped does not stay behind, and a marked folder for a skill no longer shipped is removed). A folder with a skill's name and no marker is someone else's: it is left untouched and reported as `skipped`, the other skills are still written, and the exit code is 2. `remove` deletes only marked folders. A skills folder that is a symlink (or a file) is refused with exit code 2, by `install` and `remove` alike: Canonspec writes only into a plain folder, never through a link (for example into `.claude/skills`).

Exit codes: `0` done, `1` usage error, `2` a folder was skipped, or the skills folder is a symlink or a file.

## Where data lives

Everything is under `~/.canonspec/`: the database (`pgdata`), uploads, logs, the Chromium download (`browsers`), the machine-wide install (`runtime`) and `server.json`, which holds the keys and passwords the app generated for this machine (mode 0600). The directory and what it keeps are readable by your user only (mode 0700), and the web UI signs in only a browser that `canonspec ui --open` opened or that opened the link `canonspec ui` prints, so other people with an account on the same computer cannot see your specs.

To remove Canonspec completely:

1. Run `canonspec stop`, then delete the directory, and the `canonspec` and `cspec` links `init` put on your `PATH`. The loop removes only links that lead into a canonspec install, wherever `init` put them, and leaves any other program with those names alone:

   ```sh
   rm -rf ~/.canonspec
   for d in ~/.local/bin ~/bin "$(dirname "$(command -v node)")" /opt/homebrew/bin /usr/local/bin; do
     for n in cspec canonspec; do
       case "$(readlink "$d/$n" 2>/dev/null)" in
         */runtime/node_modules/.bin/canonspec | */runtime/node_modules/.bin/cspec) rm "$d/$n" ;;
       esac
     done
   done
   ```

2. Remove the MCP entries the setup skill added, for the agents you set up:
   - Claude Code: in each repository you set up for this machine only, run `claude mcp remove spec-tool --scope local`.
   - Codex: delete the `[mcp_servers.spec-tool]` table from `~/.codex/config.toml`.
   - OpenCode: delete the `spec-tool` entry under `mcp` in `~/.config/opencode/opencode.json`.

   Each repository also keeps its `.canonspec.json` (listed in `.git/info/exclude`); delete it too.

Set `CANONSPEC_HOME` to use another directory instead.

## Team server

On a Linux server with systemd, as a normal user with sudo:

```sh
npm install --prefix ~/.canonspec/runtime canonspec@latest
~/.canonspec/runtime/node_modules/.bin/canonspec serve --domain spec.example.com
```

The wizard asks for what it needs (the GitHub OAuth App's client ID and secret, the admin's GitHub login), writes `~/.canonspec/team.json` (mode 0600), downloads Caddy for HTTPS, installs the systemd service `canonspec-team` and waits for `https://<domain>` to answer. Its options:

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

Run it again to change a setting; it keeps the rest. HTML designs run in the Docker image `ghcr.io/phucnguyen113/canonspec-renderer:<version>` when Docker is usable by this user, never Chromium on the host; without Docker they are off (`renderer: disabled`).

On a team server:

- `status` and `logs` report on the service (also `journalctl -u canonspec-team`).
- `backup` reads the running server; `restore` needs it stopped first (`sudo systemctl stop canonspec-team`, then `sudo systemctl start canonspec-team` after).
- `upgrade` installs the latest version, downloads the Caddy it pins (with Caddy in front), restarts the service with sudo and waits until the new version answers; the database is migrated on start.
- `init`, `start`, `stop`, `ui`, `mcp` and `project` refuse: they are for a local server. Use `sudo systemctl start|stop|restart canonspec-team`.

## Building from source (contributors)

`pnpm --filter canonspec build` builds the package into `dist/`. It runs `next build` in `apps/web` with `CANONSPEC_STANDALONE=1` and `NEXT_PUBLIC_REALTIME_URL=same-origin`, which overwrites `apps/web/.next` with that standalone, same-origin build. Before running the app from source again (`next start`), run `pnpm --filter web build` again.

## Releasing (maintainers)

`.github/workflows/cli-release.yml` releases on a tag push:

1. Set `version` in `apps/cli/package.json` and commit.
2. Tag `cli-v<version>` (the same version) and push the tag. The workflow refuses a tag that does not match `package.json`, or a version already on npm.
3. It builds the package and the renderer image, pushes the image to `ghcr.io/phucnguyen113/canonspec-renderer:<version>`, smoke-tests the packed package, then publishes `canonspec` and `canonspec-sync` to npm, both from this tag and at the same version. Publishing needs the repository secret `NPM_TOKEN`, which must be allowed to publish both packages (a one-time setting for `canonspec-sync`). If `canonspec` publishes and `canonspec-sync` fails, bump the patch version and tag again.

GHCR makes a new package private. After the first release, set the `canonspec-renderer` package's visibility to public once, or team servers cannot pull it. Running the workflow by hand (workflow_dispatch) is a dry run: it builds and smoke-tests, and pushes and publishes nothing.

## Licence

MIT, as the repository.
