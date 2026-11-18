# Workflow benchmark

Claude Code without plugins (`bare`), with superpowers (`sp`) and with superpowers + canonspec-kit (`kit`), on the same tasks. Spec: `docs/superpowers/specs/2026-11-19-workflow-benchmark-design.md`.

## Start states (`start.mjs`)

`makePrepareStart` is the lifecycle runner's `deps.prepareStart`. The start is the scenario's `start` field (or `scenarioStart` when given):

| start | `bare`, `sp` | `kit` |
|---|---|---|
| `empty` | the scenario's own files | the same, plus `.canonspec.json` (local mode, this run's project) |
| `fixture:clinic` | `fixture/clinic/app/` at the repository root; `fixture/clinic/spec-md/` in `docs/spec/`; the designs in `design/<CODE>.html`; README: "Spec: docs/spec/. Screen designs: design/." | the same app; `spec.json` loaded into the run's Canonspec project with the MCP tools (`loadFixtureSpec`; the project must write in `en` only); the designs pushed with each item's `data-spec-id`, every anchor confirmed as a person confirms it on the board (the UI's `bulkConfirmAnchors`), every screen approved; the same design files in `design/screens/<CODE>.html`; `.canonspec.json`; README: "Spec: Canonspec project Clinic Booking. Screen designs: design/screens/." |

`.canonspec.json` is written by the setup script's own `writeLocalRepoConfig` (what `config.mjs init-local` writes: `sync` unset, listed in `.git/info/exclude`, so the `start` commit leaves it out). The `spec-tool` entry is the runner's: a session started after the file exists gets it.

## Fixture spec Markdown (`fixture/build-md.mjs`)

`fixture/clinic/spec-md/` is generated, then committed: `spec.json` and the designs loaded into a scratch project exactly as the kit start does, anchors confirmed, screens approved, then exported with the renderer `canonspec sync` uses (`exportSpecMarkdown`: `collectFiles` against the local server), less the "generated, do not edit" notice at the top of each file. So both forms of the fixture say the same thing, screen statuses included. After changing `spec.json` or a design:

```sh
cd apps/canonspec-kit
node canonspec/evals/workflow/fixture/build-md.mjs [--canonspec-home <dir>]
```

It needs a server the lifecycle harness installed (default `~/.canonspec`, marked by `lifecycle-harness.json`), resets it to its empty baseline, and refuses any other home.
