# Canonspec skills

The `canonspec` plugin: eight skills that let an agent work on screen specs through the `canonspec` CLI. The plugin is used as it is in `plugin/` (no build step).

| Skill | What it does |
|---|---|
| `spec` | Write and change screen specs, HTML designs and anchors; adopt an existing design document. |
| `spec-rewrite` | Rewrite an imported BrSE spec folder into readable Vietnamese cards linked to their source, and keep them in step after each import. |
| `change-request` | Reopen approved screens and change them as one reviewed group. |
| `client-qa` | Ask the client questions and apply their answers. |
| `test-cases` | Write test cases in the team's own checklist template. |
| `test-run` | Run test cases in a browser and record a result per row. |
| `test-results` | Import results QA sent back. |
| `setup` | Connect a repository to Canonspec (local or team server). |

## Install

- Claude Code: `/plugin marketplace add Phucnguyen113/canonspec`, then `/plugin install canonspec@canonspec`.
- Codex: `codex plugin marketplace add Phucnguyen113/canonspec`, then `codex plugin add canonspec@canonspec`.
- OpenCode, and agents that don't use the plugin but read skill folders: `canonspec skills install --agent <opencode|agents>`.

## Releasing

Publish the CLI (and `canonspec-sync`) to npm first, then merge any skill change that needs a new CLI command or raises `cliVersion` in `plugin/skills/setup/config.json`. Marketplace users get skills straight from master.

## Tests and evals

```
pnpm --filter @canonspec/skills test
```

runs the text checks on the skills, the setup script, the checklist script and the fake MCP server. The scenario evals (`evals/`, see `evals/README.md`) run a real agent: they cost model tokens and need a logged-in `claude` CLI, so they are not part of `test`.
