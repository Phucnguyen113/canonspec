# canonspec sync: a read-only copy of the spec in the repository

Date: 2026-11-18. Size: project (new server tool + new CLI command + kit changes).

## Intent

Today the spec lives only in Canonspec's database (Postgres on the team server, or the local database on the machine). Reading it means opening the web app or calling MCP. The code repository holds no spec at all, which causes four problems:

1. A pull request shows the code change but not the spec change. A reviewer sees `MAX_QTY = 10` and cannot tell whether 10 is right.
2. Cursor, Copilot, Windsurf and other tools without MCP cannot read the spec.
3. Checking out an old release gives the old code but only the newest spec, which no longer matches that code.
4. When the server is down or the network is gone, the agent has no spec.

`canonspec sync` writes the spec of each screen to Markdown files in the repository, and those files are committed with the code.

The files are a **one-way copy**, not a place to edit the spec. Authors (BrSE) still write in the web app and approve screen by screen. Every sync regenerates the files. There is one source of truth, so nobody edits the file one way and the web app another way.

## Goals

- `canonspec sync` writes a snapshot of every linked project's spec under `.canonspec/spec/` in the repository root.
- The same spec always produces the same bytes. A sync with no spec change produces no git diff.
- The snapshot is read in one go on the server, so it is consistent (never half old, half new).
- Works in local mode and team mode.
- The agent kit runs sync itself at the points where the spec just changed and when a branch is finished.
- `canonspec sync --check` lets a team fail CI when the files are behind the server. Off unless the team adds it to CI.
- When MCP is unavailable, the kit's grounding reads the synced files instead.

## Non-goals

- Editing the spec through the files, or importing files back into Canonspec. Sync is one-way.
- Per-branch spec. The server keeps one current spec; every sync writes the whole project.
- Design images. The first version lists each screen's designs by name only (images would make the repository heavy and their diffs unreadable).
- Translations. Only the project's primary language is written.
- Comments, review history, revision history.
- Backward compatibility with older servers: no Canonspec server or app release exists yet.

## Anti-goals

- A sync with no spec change that still changes files (timestamps, ports, fingerprints, order that depends on the database).
- Links to `127.0.0.1:<port>` in committed files (useless to anyone else).
- Sync deleting or rewriting anything outside `.canonspec/spec/`.
- People editing the files believing the edit reaches Canonspec.
- A secret (API key, local UI token) written to a file.

## Decisions from the conversation

- **Who runs it:** the kit runs it automatically (b), and teams may add `canonspec sync --check` to CI (c). People without the kit run it by hand.
- **Scope of one sync:** the whole project, not filtered by branch. A PR on branch A may include spec changes to screen B made by someone else; a conflict in the spec files is resolved by running sync again.
- **Which screens:** every screen, its current content, with its status (draft / in review / approved) shown at the top of its file and in the README. Agents without MCP need the screens being worked on; PR diffs will show draft churn, accepted.
- **How it is built:** approach B below.
- **Where the command lives:** a zero-dependency sync module in `apps/cli`, exposed as `canonspec sync` and also published as a tiny separate package `canonspec-sync` (bin `canonspec-sync`) for team members and CI, who do not have the full CLI (embedded Postgres, Playwright, sharp; several hundred MB; refused on Windows ARM64).
- **`--check` and drafts:** any difference fails, drafts included. The docs say to run it on pull requests only, not on tags or release branches (re-running CI on an old release would otherwise fail once the spec moved on). Its failure message names the command that fixes it.
- **Kit auto-sync is a per-repository choice:** setup asks once and stores `"sync": true | false` in `.canonspec.json`. Team setup defaults to yes; local setup asks, because a solo owner's repository may be public and the spec would become public with it.

## Approaches

- **A. CLI calls the existing MCP tools and assembles files** (`list_screens`, `get_screen_spec` per screen, `list_shared_specs` / `get_shared_spec`, `list_flows` / `get_flow`, `get_project_overview`). Rejected: one call per screen, calls are not one consistent read, `get_screen_spec` would still need changes to drop links and fingerprints, and file-building logic would live in the CLI apart from the renderer.
- **B. A new read-only server tool returns every file of a project in one call; the CLI only writes files** (chosen). One consistent read; the renderer lives next to `render-agent-spec.ts` and shares its tests; `--check` is a byte comparison; the CLI already calls tools over `/api/mcp` (`callTool` in `apps/cli/lib/commands.mjs`), so team mode only changes the address and key; an agent with MCP can call the tool too.
- **C. Server returns JSON, CLI renders Markdown with a renderer bundled in the CLI.** Rejected: two people on two CLI versions would sync different bytes from the same spec, which is the false diff this feature must avoid.

## Design

### Output layout

One linked project (the common case):

```
.canonspec/
└── spec/
    ├── README.md        index: project overview, actors, screens with status, flows
    ├── _shared.md       shared specs CS-01, CS-02…
    ├── CART-01.md       one file per screen
    └── AUTH-02.md
```

Several projects in `.canonspec.json` → one subfolder per project under `.canonspec/spec/`, each with the layout above, plus a top-level `README.md` listing the projects and their folders. The subfolder name is the project name through the same slug rule (collisions get `-2`, …); renaming a project moves its folder, which shows in the diff as a rename. (Builder's call: project ids are internal and differ per machine in local mode.)

- Screen file name: `Screen.screenId` through `toScreenSlug` / `assignScreenSlugs` (`apps/web/src/lib/export/screen-slug.ts`), already safe for paths. Collisions must also be checked case-insensitively (macOS and Windows file systems).
- Every file starts with a generated-file notice, e.g. `<!-- Generated by canonspec sync. Do not edit: change the spec in Canonspec and run canonspec sync. -->`, followed by a visible one-line note saying the same.

### File content

- **Screen file:** screen id, name, status, description; designs by label; sections and items as `get_screen_spec` renders them in Markdown (item code, type, name, logic, business rules BR-n, shared-spec link CS-xx), the flows the screen is a step of, the screen's shared test data and its acceptance criteria (AC-n, Given/When/Then). Primary language only.
- **`_shared.md`:** every shared spec, by code (CS-xx), name and logic.
- **`README.md`:** project name and overview, actors, a table of screens (id, name, status, link to the file), flows (FL-xx, purpose, ordered steps linking to screen files).
- References inside logic (`[@label](spec:<kind>/<id>)`) become relative links to the target's file (and heading anchor where one exists) or plain labels when the target is outside the snapshot.
- Left out: app URLs, content fingerprints, anchor bbox numbers, anchor confidence, internal database ids, timestamps.
- Order is fixed and documented: screens by `screenId`, items by section order then badge number, shared specs and flows by code.

### Server: `export_spec_files` tool

- New read-only MCP tool, input `{ projectId }`, output `{ files: [{ path, content }] }` with paths relative to the project's folder (`README.md`, `_shared.md`, `<slug>.md`).
- Reads the project in one database transaction (repeatable read or equivalent) so the snapshot is consistent.
- Same authorization as the other read tools (`mcpAuthorize` on the project).
- Pure renderer in `packages/shared` (a sibling of `render-agent-spec.ts`), reusing its item rendering; the database read in `apps/web`, next to `buildAgentSpecInput`.

### Packaging

- One source: `apps/cli/lib/sync.mjs` (plus whatever it needs) imports only Node built-ins. It must not import the server stack (`launcher.mjs`, Postgres, Playwright, sharp).
- `canonspec sync` in the full CLI calls it, adding the local-mode part (start the local server, read its port and key).
- `canonspec-sync` is a second npm package built from that module (team mode only: it cannot start a local server; in a local-mode repository it says to use `canonspec sync`). Node 22.12+, any OS Node runs on.
- Released by the existing `.github/workflows/cli-release.yml` from the same `cli-v*` tag, same version, same `NPM_TOKEN`; the version check and smoke test cover both packages. No extra routine step for the maintainer. One-time: the name `canonspec-sync` was free on npm on 2026-11-18; if `NPM_TOKEN` is a granular token limited to named packages, `canonspec-sync` must be added to it.

### CLI: `canonspec sync [--check] [--json]` / `canonspec-sync [--check] [--json]`

- Run from the repository root (or a subdirectory; it walks up to `.canonspec.json`).
- Reads `.canonspec.json`. Local mode: ensures the local server is running, as `mcp` does. Team mode: server URL from the file, API key from the env var it names (default `SPEC_TOOL_KEY`); a missing env var is a clear error naming the variable, never a prompt for the key.
- Calls `export_spec_files` once per linked project, builds the full set of files under `.canonspec/spec/`.
- Write mode: writes files whose bytes differ, removes files under `.canonspec/spec/` that are not in the new set, and prints what was added, changed and removed (`--json` for machine output). Line endings are always `\n`.
- `--check`: writes nothing; exits 0 when the files match, 1 when they differ (listing each file), and a different non-zero code when the server cannot be reached or refuses the key, so CI can tell "behind" from "broken".
- Works for local and team repositories. It stays out of `LOCAL_ONLY` (that set refuses commands on a machine hosting the team server, which is unrelated). `callTool` is hardcoded to `127.0.0.1` today; it must take a base URL and key so it can reach a team server.
- All or nothing: if any linked project fails (unreachable, key refused, unknown project), sync writes and removes nothing and says which project failed. A refused project must never turn into a deleted folder in the next commit.

### Kit

- Every automatic sync below happens only when `.canonspec.json` has `"sync": true`.
- The kit runs `canonspec sync` in local mode and `npx -y canonspec-sync@<cliVersion>` in team mode (version pinned from `kit.config.json`).
- After the agent's spec writes in a session are done (a screen pushed, submitted for review or approved through the kit's flows), the agent runs `canonspec sync` and includes the changed files in its commit.
- `finishing-a-development-branch` (kit section) runs sync before the branch is finished, so the PR carries the spec as of that moment.
- `spec-grounding`: when the MCP server is unavailable, read `.canonspec/spec/` instead and tell the developer the spec may be behind the server.
- `canonspec-setup` asks the sync question (team default yes, local asks, explaining the spec becomes part of the repository), writes `"sync"` through `config.mjs` (validated), and mentions the optional CI line.
- A missing `"sync"` field (repositories set up before this change) counts as `false`; the kit mentions once that sync exists.
- Docs: `apps/cli/README.md` (both commands), kit README, and a short CI note: `npx -y canonspec-sync --check` on pull requests, with the key as a CI secret.

### CI credential

CI uses an ordinary API key (Settings → API Keys) stored as a CI secret under the env var named in `.canonspec.json`. Keys are per user today; the docs suggest a dedicated account with read access to the project. Read-only or project-scoped keys are out of scope. (Builder's call.)

## Left to the builder

- Exact Markdown layout of each file within the content rules above.
- Exact exit codes, CLI messages and `--json` shape.
- Exactly which kit skill steps trigger sync, within the rule "after spec writes, and at branch finish".
- How the transaction isolation is expressed in Prisma.
