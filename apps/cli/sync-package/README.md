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
npx canonspec-sync agents-md [--dir <path>] [--check] [--remove]
```

Adds a short section for coding agents to `CLAUDE.md` and `AGENTS.md` at the repository root, between
`<!-- canonspec:start -->` and `<!-- canonspec:end -->` markers; text outside them is never touched.
`--check` exits 1 when the section is missing or outdated; `--remove` takes it out. Works in any git
repository, team or local. Same as `canonspec agents-md`.

```
npx canonspec-sync tools [<name>] [--json]
npx canonspec-sync call <name> [<json> | @<file> | -] [--out <file>] [--json]
npx canonspec-sync brief [--json] [--quiet]
npx canonspec-sync checklist inspect|import|export|update …
```

The same commands as `canonspec tools`, `call`, `brief` and `checklist` (see the canonspec README),
against the team server: list or run the server's operations, print the projects' state, and work with
the team's QA checklist file.

Repositories that use Canonspec in local mode run `canonspec sync` (and the other commands) instead.

Exit codes: `0` in sync (or written), `1` files differ (`--check`), `2` could not run (config,
network, key or server error).

Needs Node 22.12 or newer.
