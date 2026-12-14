# Screen spec history, agent guidance in the repo, and spec updates that don't get skipped

Date: 2026-11-20. Status: design, for review.

## 1. Why

The product's promise is that the person driving the agent never loses track of what the app does: what each
screen shows, which rules apply, and how and why they changed. A multi-session benchmark on a real project
(7 sessions of change requests on one module, superpowers alone vs superpowers + canonspec-kit, sonnet,
2 runs each; results only, project not named) showed:

- **Code correctness was the same** with or without the kit (every hidden check passed in S1–S5, no regressions).
- **The kit's documents were more current** at the end (5.5 of 10 final rules stated correctly vs 3.5).
- **But the kit wrote the spec in only 6 of 12 sessions that changed code.** Two ways it was skipped:
  1. no kit skill fired at all in that session (the superpowers flow ran brainstorm → plan → build → finish and
     the kit's additions to those steps were ignored);
  2. `spec-drift-guard` ran but wrote nothing when the change added a rule the spec never mentioned (an order
     rule): "nothing in the spec contradicts this" was read as "no drift".
- **"How did this screen work before, and why did it change?" was answered worse with the kit** (8.5 of 12 facts vs
  10). The kit's agent never called Canonspec for those questions; it read git like the other arm. Canonspec keeps
  each spec item's history, but an agent cannot get a whole screen as it was at an earlier time, and no kit skill
  fires on a *question*.

This design closes those three gaps.

## 2. Goals, non-goals, anti-goals

Goals
- **G1.** An agent can get a screen's spec as it was at an earlier point, list how it changed over time, and see why.
- **G2.** Every agent session in a connected repository knows, without a skill having to fire, to read the spec for
  questions about the app and to update it after changing behaviour.
- **G3.** A Claude Code session that changed app code cannot end without either a spec write or a one-line reason
  why none is needed.
- **G4.** A change that adds behaviour the spec never mentioned is written into the spec.
- **G5.** Measure G1–G4 with an open-source scenario (no client code).

Non-goals
- A history timeline in the web UI (later; this round is MCP only).
- History from before this ships (each screen starts with one baseline version).
- Restoring a screen to an old version.
- Hooks for Codex or OpenCode (they get the repo guidance of G2 only).

Anti-goals (a failure even if it technically works)
- A version list so noisy (one row per field edit) that nobody, human or agent, can read it as a change log.
- A stop check that blocks every turn or loops; a check the user cannot turn off.
- Repo guidance that misleads a teammate who doesn't use Canonspec, or that the tool overwrites when the user edited
  around it.
- A large rise in the kit's per-change cost (it is already ~1.9× superpowers alone).

## 3. Approaches considered (picked with the user, 2026-11-20)

| Part | Picked | Rejected and why |
|---|---|---|
| A. Screen at a point in time | **A1: store a whole-screen version on every change**, grouped (§4.2) | A2: rebuild from per-item history — deleting an item deletes its history (cascade) and sections/order have none, so "before" answers would be wrong exactly where they matter |
| B. Agent guidance | **B1: a CLI command that writes a marked block into `CLAUDE.md` and `AGENTS.md`**, also called by the setup skill | B2: MCP server instructions at connect — no repo file, but client support varies and long text gets cut; may be added later |
| C. Spec updates not skipped | **C1: a Stop hook in the kit + a drift-guard fix** | C2: guidance text only — M2 showed text alone is skipped in half the sessions |

Order: B and C first (cheap, fix what M2 showed), then A, then the measurement (D).

## 4. Part A: screen versions

### 4.1 What a version is
A full copy of the screen's spec as an agent sees it (the input `buildAgentSpecInput` builds; the same content
`get_screen_spec` returns and `diff_screen_spec` compares, including sections, items, shared-spec links and design
references), plus: screen id, a per-screen version number (1, 2, 3 …), created-at, updated-at, actor (id + display
name; not a foreign key, like `DesignRevision`, so deleting a user never touches history), optional reason (≤ 500
characters), the content fingerprint, and the fingerprint the version started from.

Stored in a new table (not `ScreenSnapshot`, whose rows are a pruned cache keyed by fingerprint). Full copies, no
deltas: reading any version never replays history. Expected size 10–40 KB per version. No pruning.

### 4.2 When a version is written (grouping)
What counts is the screen's **spec content**: sections, items, their texts and fields, shared-spec links. The
content fingerprint used today also covers the screen's status, anchors, item positions on the design and the design
pool; those alone do **not** start or change a version (designs have their own history in `DesignRevision`; status is
recorded as an event, below). *(Builder-check call.)*

After every committed change to the spec content, from any write path (MCP writes including
`write_screen_spec`, the web editor, Excel import, shared-spec fan-out to each linked screen, section and design
changes that alter the agent view, approval and reopen):
- No change in fingerprint → nothing.
- Otherwise **merge into the latest version** when all hold: same actor, same source (web editor, MCP, Excel
  import, shared-spec fan-out — so in local mode, where there is one user, a person's web edits never merge into the
  agent's version and never inherit its reason), same reason (or no new reason), latest version updated less than
  10 minutes ago, and the screen's status did not change in between. Merging updates
  the latest version's content, fingerprint and updated-at; its "started from" fingerprint stays.
- Else **create a new version**. A status change (submit, approve, reopen, send back) is stored as an event on the
  current version (`approvedAt` etc.) and closes it: the next content change starts a new version.
- One `write_screen_spec` call is one version, however many items it changes.
- A screen with no versions yet (every screen when this ships): the first write first records a baseline version 1
  (reason "baseline") from the state before the change, then the change as version 2. Migrations here are SQL only,
  so baselines are created by code, lazily: on that first write, and `list_screen_versions` on a screen with none
  creates the baseline from the current state before answering. *(Builder-check call.)*

The version write happens in the same transaction as the change (a change never lands without its version).

### 4.3 Reasons
Every MCP write tool that changes a screen's spec takes an optional `reason` (string, ≤ 500). The kit passes the
user's reason ("QA: newest awards first"). The web editor sends none in this round. A reason that differs from the
latest version's starts a new version.

### 4.4 MCP
- **`list_screen_versions`** (screen ref as other tools: `screenDbId` or `screenCode`; optional `limit`, default 20,
  newest first): number, created/updated at, actor name, reason, and counts of what changed versus the previous
  version (items added / removed / changed, sections changed).
- **`get_screen_spec`** gains `version` (number) or `at` (ISO time; the latest version created at or before it):
  returns that version in the usual shape, marked as historical.
- **`diff_screen_spec`** gains `fromVersion` / `toVersion` (default `toVersion` = current), using the existing diff
  renderer.
- Read permission is the same as `get_screen_spec`. Works the same in local mode and on a team server.
- README MCP table: a History row update.

## 5. Part B: `canonspec agents-md`

### 5.1 Command
The full `canonspec` package is several hundred MB (app, Postgres, browsers), which team developers and CI don't
install. So the command and the **one copy of the block text** live in the small `canonspec-sync` package
(`npx -y canonspec-sync agents-md …`), which team CI already uses; the full CLI exposes the same thing as
`canonspec agents-md` by calling into it, and the setup skill runs the `npx` form. *(Builder-check call; the user
named the command `canonspec agents-md`.)*

`agents-md [--dir <repo root>] [--check] [--remove]`, no server needed.
- Writes the block into `CLAUDE.md` and `AGENTS.md` at the repository root, creating a file that is missing.
- The block sits between `<!-- canonspec:start -->` and `<!-- canonspec:end -->`. Running again replaces only what
  is between the markers; text around it is untouched. No markers yet → append at the end with one blank line before.
- If `CLAUDE.md` imports `AGENTS.md` (a line `@AGENTS.md`) or is a symlink to it, write the block only into `AGENTS.md`.
- `--check`: exit 1 if either file lacks the current block (for CI). `--remove`: delete the block and markers only.
- Refuses outside a git repository. Prints which files it changed.

### 5.2 The block's content (English, short, tool-level, harness-neutral)
Starts with a condition: these steps apply when the `spec-tool` MCP server (Canonspec) is connected; otherwise ignore
them. Then, in a few lines:
1. Questions about what a screen does, its rules, or how it worked before / why it changed: read the spec first
   (`get_screen_spec`, `list_screen_versions`, `diff_screen_spec`), then code and git only for what the spec lacks.
   Say which source each part of the answer came from.
2. Before changing behaviour on a screen: read its spec.
3. After changing behaviour: update the screen's spec in the same session, with a `reason` taken from the request.
   This includes behaviour the spec never mentioned. If no spec change is needed, say why in one line.
4. If the canonspec-kit skills are installed, they cover the details (spec-grounding, spec-drift-guard, spec-audit).

Kept under ~25 lines. The exact wording is the builder's, within this content.

### 5.3 Setup skill
`canonspec-setup` (local and team) asks once after writing the config: "Add Canonspec guidance for coding agents to
CLAUDE.md and AGENTS.md (committed with the repository)?" Default yes; the user decides. With yes it runs the command.

## 6. Part C: spec updates not skipped

### 6.1 Stop hook (Claude Code, shipped in the kit, registered like the kit's existing hooks)
Stop fires at the end of every turn, so the hook only looks at the **window since its last decision**: edits made
after the later of (the last spec write, the last time this hook blocked). It keeps that mark per session in a small
state file keyed by `session_id` under the system temp folder. So once the agent has written the spec or given its
"no spec change needed" reason, later turns (including question-only turns) are not blocked again until new code is
edited. It also holds off while the work is unfinished: if the session's latest `TodoWrite` list still has items not
completed, it allows the stop (mid-plan checkpoints). *(Builder-check calls.)*

On Stop:
- Skip unless the repo has `.canonspec.json`, `stop_hook_active` is false, and the repo config does not set
  `"specUpdateCheck": false`.
- From the session transcript: did the agent edit app files (Edit / Write / NotebookEdit / MultiEdit, or Bash that
  changed tracked files — the builder may use `git status` against the session's start instead) **and** is there no
  spec write tool call (`mcp__spec-tool__` write tools, or `add_node_comment`) after the last such edit?
- "App files" excludes tests, docs and other Markdown, `design/`, `.canonspec/`, lockfiles and dot folders.
- If so: block once with a reason telling the agent to update the spec of the screens it touched (with a reason), or
  to say in one line why no spec change is needed. Because of `stop_hook_active` it never blocks twice in a row.
- Fails open: any error → allow the stop.

### 6.2 spec-drift-guard
Today "the spec says nothing about it → go ahead" writes nothing. New: behaviour the spec does not mention is
**written, without the stop-and-ask gate** (it adds to the spec, it contradicts nothing): on a `draft` screen the
agent adds an item with the reason, plus the usual `[spec-drift]` comment so a reviewer sees it; on a locked screen
(`review` / `approved`) or with a viewer-only key, the existing rule applies: the `[spec-drift]` comment only, on the
closest related item, saying the new behaviour has no item yet. Contradictions keep the existing gate. *(Builder-check
call, following the user's "spec must be updated after every change".)* Covered by a kit eval case: a rule the screen's spec is silent on (e.g. a display order).

### 6.3 Verification
Kit behaviour changes are checked by experiment on opus and haiku before merge (the kit's eval practice), including:
the hook blocks once and only once; a session with no code change is not blocked; drift-guard adds an item for a
silent rule.

## 7. Part D: measurement

A new multi-session scenario on the open-source fixture (the M1 expense app), no client code: about 5 sessions with
rule changes, one rule the spec never mentioned, one rollback, then a question-only session asking how two screens
worked before and why they changed. Arms: kit before this work vs kit after (superpowers alone as a baseline if cheap).
Measures: share of code-changing sessions with a spec write, rules stated current at the end, before/why facts correct
and where the agent looked, cost per session. Ask the user before running.

## 8. Constraints
- Open source: nothing client-specific anywhere.
- Both local mode and team server; one Prisma migration; existing MCP tools stay backward compatible (new params optional).
- Plans: one per part (A server, B CLI + setup skill, C kit), D after.

## 9. Left to the builder
Table and field names; the exact block wording within §5.2; where in each write path the version call goes (one
shared helper is expected); the hook's language (shell like the existing hooks, or Node); the change-count summary
format in `list_screen_versions`.
