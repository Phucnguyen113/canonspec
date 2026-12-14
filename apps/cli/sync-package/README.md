# canonspec-sync

Writes a read-only Markdown copy of your Canonspec spec into `.canonspec/spec/`, next to the
`.canonspec.json` of your repository, so it can be committed with the code.

```
npx canonspec-sync [--check] [--json]
```

- `--check` only compares; it writes nothing and exits 1 when the files are behind.
- `--json` prints the result as JSON.

This package is for repositories that use a Canonspec **team server**. Set the environment
variable named by `keyEnv` in `.canonspec.json` (default `SPEC_TOOL_KEY`) to an API key from
Settings → API Keys.

```
npx canonspec-sync tools [<name>] [--json]
npx canonspec-sync call <name> [<json> | @<file> | -] [--out <file>] [--json]
npx canonspec-sync brief [--json]
npx canonspec-sync checklist inspect|import|export|update …
```

The same commands as `canonspec tools`, `call`, `brief` and `checklist` (see the canonspec README),
against the team server: list or run the server's operations, print the projects' state, and work with
the team's QA checklist file.

```
npx -y canonspec-sync skills install|remove --agent <opencode|agents> [--global] [--dir <path>]
```

Copies the Canonspec skills this package ships into an agent's skills folder (OpenCode's
`.opencode/skills`, or `.agents/skills` for Codex and other agents; `--global` for the user-level
folder), or removes them. The same command as `canonspec skills` (see the canonspec README): it
replaces or removes only folders it wrote, and leaves a folder of the same name it did not write
alone (exit code 2). Works without `.canonspec.json` or a server.

Repositories that use Canonspec in local mode run `canonspec sync` (and the other commands) instead.

Exit codes (sync): `0` in sync (or written), `1` files differ (`--check`), `2` could not run (config,
network, key or server error).

Needs Node 22.12 or newer.
