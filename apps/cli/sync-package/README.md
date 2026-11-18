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

Repositories that use Canonspec in local mode run `canonspec sync` instead.

Exit codes: `0` in sync (or written), `1` files differ (`--check`), `2` could not run (config,
network, key or server error).

Needs Node 22.12 or newer.
