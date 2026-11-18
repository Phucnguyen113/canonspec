# Browser setup for qa-run

qa-run needs one tool that drives a browser. Set it up once; the harness keeps it.

Run a command below only after the person said yes, and only the one for the harness you are running in. Each was checked against that CLI's `--help` (Claude Code 2.1.327, Codex 0.167.1, OpenCode 2.3.2). The CLI refuses it (an older version) → run `<cli> mcp add --help` and adapt it to what that prints; never guess flags.

## Playwright MCP (recommended)

It runs with Node, which Canonspec already needs, and opens its own browser window with its own profile, so it never touches the person's Chrome profile or its logins. The version is pinned so every machine runs the same one: `@playwright/mcp@0.0.84`.

**Claude Code**, for this project (private to this person, not committed):

```
claude mcp add playwright --scope local -- npx @playwright/mcp@0.0.84
```

For every project on this machine, use `--scope user` instead of `--scope local`. On Windows (not WSL), `npx` needs a wrapper: `claude mcp add playwright --scope local -- cmd /c npx @playwright/mcp@0.0.84`.

**Codex** (writes `~/.codex/config.toml`, for every project):

```
codex mcp add playwright -- npx @playwright/mcp@0.0.84
```

**OpenCode** (`--global` writes the user config, `~/.config/opencode/opencode.json`, for every project; without it, the project's `opencode.json`, which is committed):

```
opencode mcp add playwright --global -- npx @playwright/mcp@0.0.84
```

An OpenCode without `opencode mcp add` (check with `opencode mcp --help`) → add this entry under `mcp` in `~/.config/opencode/opencode.json`, keeping what is there (the same shape canonspec-setup writes for `spec-tool`):

```json
{
  "mcp": {
    "playwright": { "type": "local", "command": ["npx", "@playwright/mcp@0.0.84"], "enabled": true }
  }
}
```

**Then:** tell the person to restart the harness (in Claude Code, a restart or `/mcp`), and to ask again in the new session ("continue the test run"). The first start downloads the package, which takes a moment. It reports that a browser is missing → follow the command its message gives, after a yes.

## Other browser tools

- **Chrome DevTools MCP**: drives the person's own Chrome. The person adds it themselves from its README (`chrome-devtools-mcp` on npm), with the same `mcp add` command of their harness.
- **Claude in Chrome / computer use**: already available when the harness lists them among your tools; nothing to install here. They act in the person's own browser, signed in as them, so tell the person before the first row.
