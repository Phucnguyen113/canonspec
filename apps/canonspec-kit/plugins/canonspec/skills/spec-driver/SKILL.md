---
name: spec-driver
description: Only in a repository whose root has a .canonspec.json file, or during canonspec-setup; otherwise, do not load this skill or bring up Canonspec yourself. Use when a canonspec skill needs to read or write spec data, or before calling any Canonspec MCP tool
---

# Spec Driver

## Overview

Canonspec skills (spec-grounding, spec-drift-guard and spec-audit exist when canonspec-dev is installed; spec-authoring, spec-design, spec-adopt, qa-checklist, qa-run, canonspec-setup) talk about **operations**, never raw tools. This skill is the one place that maps each operation to the backend. v1 has one driver: the Canonspec MCP server (entry `spec-tool`), configured by `.canonspec.json` at the repository root:

```json
{ "version": 1, "server": "<url>", "keyEnv": "SPEC_TOOL_KEY", "projects": ["<id>", "..."] }
```

On a developer's own machine (local mode) the file reads:

```json
{ "version": 1, "mode": "local", "projects": ["<id>", "..."] }
```

`"mode": "local"` means `spec-tool` is the `canonspec` command on this machine (`canonspec mcp`, over stdio), which starts the local Canonspec server on demand. There is no server URL, no key and no key env var. The file is not committed; it is listed in `.git/info/exclude`.

An optional `designDir` (a path relative to the repository root) is where spec-design keeps the screens' HTML designs; without it, `design/screens`.

Optional `qaDir` (a path relative to the repository root): where qa-checklist keeps the CL files (`<qaDir>/<screen code>/checklist.csv`); without it, `qa`. Optional `qa`: `environments` and `accounts` for qa-run, where an account holds the login and, optionally, `passwordEnv`, the name of an environment variable, never the password itself. `config.mjs set-qa-env` and `set-qa-account` write it.

An optional `"sync"` (`true` or `false`) says whether the agent keeps the repository copy of the spec up to date itself ("Repository copy" below); without it, `false`.

No `.canonspec.json` → no automatic spec steps: no grounding, drift gate or audit; work as if Canonspec were not installed. If the user asks directly to use the spec tools anyway (and `spec-tool` is connected), do what they ask under the write rules below.

## Connection check (once per session)

Connected = `.canonspec.json` is readable **and** the `spec-tool` tools are present **and** the first MCP call succeeds. That is enough; you do not need to look at the env var. In local mode there is none, and the first call may take a few seconds while the server starts.

If you do check the env var named by `keyEnv`, check only whether it is set, never its value: `[ -n "${SPEC_TOOL_KEY:-}" ] && echo set || echo unset` (with the configured name). Never echo, print or log the key, and never dump the environment (`env`, `printenv`, `set`, `export -p`) where it would show.

Otherwise, with no repository copy of the spec (next paragraph), warn once per session — "canonspec not reachable — working without spec; plans will note 'not checked against spec'" — then skip every spec operation for the rest of the session (no retries). Never block work on the spec server. Never write a key value into any file.

Not connected, but `.canonspec/spec/README.md` exists (the repository copy that `canonspec sync` writes, see "Repository copy" below) → read the spec from those files instead of skipping the reads. Warn once per session — "canonspec not reachable — reading the repository copy of the spec in `.canonspec/spec/`, which may be behind the server; plans will note 'checked against the repository copy of the spec'". `README.md` lists the screens with their status and the flows (with several projects, it lists one folder per project, each with its own `README.md`); each screen has its own file; `_shared.md` holds the shared specs (CS-xx). Use them for `listScreens`, `readScreenSpec`, `screenState`, `readFlows`, `readSharedSpec` and `readOverview`. The copy has designs by name only (no image), no anchors and no comments. Every other operation (writes, drift notes, designs) is skipped as above, and the copy is never edited to stand in for one. Plans say "checked against the repository copy of the spec".

In local mode, the fix to suggest is `canonspec status` and `canonspec logs` (full path `~/.canonspec/runtime/node_modules/.bin/canonspec`), which show whether the server runs and why it did not start. Do not suggest checking a URL or a key; local mode has neither.

Exception: content the developer already confirmed is waiting to be written (they approved a read-back, in this session or an earlier one) → do not just skip it. Say the server is not reachable and what is waiting, then follow "Failures mid-session" steps 3 and 4.

Once connected, call `listProjects` once and keep for the session: `localMode` (true on a local install), and for each project its `myRoles` (this key's roles on that project: `viewer`, `editor`, `reviewer`, `maintainer`), `allowAgentReopen` (whether the project lets agents reopen approved screens; always true on a local install) and `settingsUrl` (the page where a maintainer turns that on, in the app; only present when the key has `maintainer`; give it to the person only where canonspec:spec-authoring's "Changing an approved screen" or canonspec-setup says to, which is only for a key with both `maintainer` and `editor`). A field the server leaves out → treat `localMode` as false, `myRoles` as empty and `allowAgentReopen` as false (true when `localMode` is true); no `settingsUrl` → no link to give. The developer says they turned agent reopen on, or got a new role, since that call → call `listProjects` again before deciding anything on it.

## Failures mid-session

The connection check passed but a later call fails (internal error, timeout, transport failure):

1. A write that fails may still have landed. Re-read (`readScreenSpec` or `listScreens`) before calling again; never retry a write blindly.
2. Retry a read or a re-checked write once. Still failing → stop the spec work and tell the developer which operations fail and what is waiting to be written (screen and items, not the content).
3. Offer three choices, labelled (a), (b), (c) exactly as here, and wait: (a) wait while they fix the server, then retry; (b) carry on with the content they already confirmed kept in a local pending file, to write to Canonspec once it is back; (c) stop. Never pick (b) yourself: the spec must not quietly move into a local file.
4. On (b): name the file (outside committed docs unless they ask), treat it as unwritten spec, retry the writes when the server responds, and list every pending write in each handoff until it lands. Code built from pending content is "not checked against spec".

## Feature detection (once per session)

Read the server's tool list once. A missing tool disables only the operation that needs it (no `create_design_from_html` → no `createDesign`, so no design creation; no `replace_design_html` → no `replaceDesign`); everything else runs. Do not check the server version.

## Operations

| Operation | MCP tools | Notes |
|---|---|---|
| `listProjects` | `list_projects` | Projects the key's user can access, with each project's `id`, languages, `myRoles`, `allowAgentReopen` and `settingsUrl`; plus `localMode` for the whole server. |
| `listScreens` | `list_screens`, `search_spec` | Call `list_screens` for every id in `projects`. Use `search_spec` to find a screen or rule by text. |
| `readScreenSpec` | `get_screen_spec`, `list_acceptance_criteria` | Read live every time. Keep `contentFingerprint` for writes. In the main conversation it does not read images: `get_design_image` and `get_design_image_annotated` run only inside a subagent (see "Subagents"), or inline when there is none. |
| `readScreenHistory` | `list_screen_versions`, `get_screen_spec` (`version` or `at`), `diff_screen_spec` (`fromVersion`, `toVersion`) | How a screen worked before and why it changed. `list_screen_versions` gives each version's number, who, when, `reason` and how much changed, newest first. `get_screen_spec` with `version` (a number from the list) or `at` (a time) shows the screen as it was; `diff_screen_spec` with `fromVersion` (and `toVersion`, default the current spec) shows only what changed. Read-only; no fingerprint to keep from a past version. Server without them → no history, say so. |
| `readOverview` | `get_project_overview` | What the product is for, its actors and its flows. Read before writing a project's spec. |
| `writeOverview` | `update_project_overview`, `upsert_actor` | The overview text and the actors (the product's user types, not project members). Fill every configured language. |
| `writeFlow` | `create_flow`, `update_flow`, `set_flow_steps` | Flows and their ordered steps. Never call `submit_flow_for_review`. |
| `writeAC` | `create_acceptance_criteria`, `update_acceptance_criterion`, `set_screen_fixture` | Acceptance criteria for a screen's rules and items, and the screen's test fixture. They land suggested; a person confirms them. Writable at any screen status, `approved` included: the review lock covers spec items, not AC or the fixture. After a spec change, `readScreenSpec` names the criteria written before it ("Spec changed after these criteria were written"; `specChangedAt` in `list_acceptance_criteria`): read them back with the item change and update the ones that no longer match, in the same task. |
| `readFlows` | `get_flow`, `list_flows` | The flows a screen belongs to: `flows[].flowId` on `get_screen_spec`, then `get_flow({ flowId })` for the steps around it. `list_flows({ projectId })` lists a project's flows. |
| `readSharedSpec` | `list_shared_specs`, `get_shared_spec` | `get_shared_spec({ sharedSpecId })` for an item's `sharedSpecId`; `list_shared_specs({ projectId })` lists a project's shared specs. Shared specs are never edited (write rules). |
| `writeSharedSpec` | `create_shared_spec`, `link_shared_spec` | `create_shared_spec({ projectId, name, logic })` returns `sharedSpecId` and `code`; `link_shared_spec({ nodeId, sharedSpecId })` copies the rule's text onto the item. Call `readSharedSpec` (`list_shared_specs`) first and reuse a matching rule. `link_shared_spec` makes the screen's fingerprint stale without returning a new one: re-read with `readScreenSpec` before the next write on that screen. Never `update_shared_spec`: it changes every screen using the rule. |
| `screenState` | `get_screen_spec` (`screen.status`) | `draft` = writable. `review` or `approved` = comment-only for spec items, except an `approved` screen reopened through canonspec:spec-authoring's "Changing an approved screen", which needs both `maintainer` and `editor` in `myRoles` and the project's `allowAgentReopen` true. AC and the screen's fixture (`writeAC`) can be written at any status. |
| `writeSpecItem` | `write_screen_spec`, `create_section`, `create_spec_item`, `update_spec_item`, `create_screen` | Rules below. Chain `expectedFingerprint` → `newFingerprint`. `write_screen_spec` first: one call per screen for new sections, new items with their section and spec, and edits; all or nothing; ids come back in input order. Single tools only for a one-off change. Pass `reason` (the developer's reason, ≤ 500 characters) when the tool's input schema lists it; servers before screen versions do not, and an unknown argument may be refused. Server without `write_screen_spec` → write with the single tools (`create_section`, `create_spec_item`, `update_spec_item`), chaining fingerprints; `writeSpecItem` still works. |
| `noteDrift` | `add_node_comment` | Body starts with `[spec-drift]`, or `[not-in-code]` for an item written from a spec file that the code does not implement yet (spec-adopt writes it; spec-audit, when canonspec-dev is installed, counts it instead of reporting drift). Comments attach to an item, not a screen: pick the item the drift is about. No such item (e.g. a new rule on a locked screen) → comment on the closest related item and state the new behavior in the comment. The screen has no item at all → no comment is possible: tell the developer what drifted and record it as a risk in the plan or handoff. |
| `listDriftNotes` | `list_node_comments` | Keep comments that are unresolved (`resolvedAt` null) and whose body starts with `[spec-drift]` or `[not-in-code]`. |
| `reopenScreen` | `reopen_screen` | `approved` → `draft`. Only after the person answered yes to the reopen block of canonspec:spec-authoring's "Changing an approved screen". Needs both `maintainer` and `editor` in the project's `myRoles`, and the project's `allowAgentReopen` true; refused when it is false. Only a person turns it on, in the app at `settingsUrl`: no tool turns it on, so never try. Pass `note` = the block's reason; chain `newFingerprint`. |
| `approveScreen` | `approve_screen` | Local only (`localMode` true). Submits and approves in one call. Needs `reviewer` and `editor` (a local install's user holds every role). Pass `expectedFingerprint` = the last `newFingerprint` from the reopen flow's writes. Only after `reopenScreen` on this screen in the same task and the person's yes to the re-approval question of canonspec:spec-authoring's "Changing an approved screen". `acknowledgeIncomplete: true` only when that question's `Still open:` line listed something. |
| `resolveDriftNote` | `resolve_node_comment` | `resolved: true` with the `commentId` that `noteDrift` returned. Only for the `[spec-drift]` comments written on changed or added items in the same reopen (canonspec:spec-authoring's "Changing an approved screen", with `[spec-drift]` notes), after `approveScreen` succeeded; never a comment on a shared-spec item. Every other drift note is resolved by a reviewer. |
| `createDesign` | `create_design_from_html` | Only after the developer approves the HTML, only on a `draft` screen. |
| `readDesignHtml` | `get_design_html` | The HTML an `html` design was made from, its `sourceHash`, and the other designs made from the same file. Other designs are refused. |
| `previewDesign` | `preview_design_html` | Renders as `createDesign` (`mode: "create"`) or `replaceDesign` (`mode: "replace"`) would, returns images and the planned anchors, and writes nothing. Every call is one render against the render limit, `maxImages: 0` too. Every round you preview in the main conversation, pass `maxImages: 0` (errors, anchoring). Images are looked at in a subagent: see "Subagents" below. |
| `replaceDesign` | `replace_design_html` | Only after the developer approves this exact version, only on a `draft` screen; pass `expectedSourceHash`. Replaces in place, keeps the anchors it can, and reports them in `reconcile`. |
| `listDesignRevisions` | `list_design_revisions` | The saved versions of a design, newest first: `number`, `kind`, `note`, `via`, `createdAt`. |
| `diffDesignRevisions` | `diff_design_revisions` | What changed between two versions of a design, element by element; with no `from` / `to`, the approved version against the newest. |
| `listDesignCandidates` | `list_design_candidates` | Gives each element's `bbox` and `figmaNodeId`. |
| `anchorItem` | `anchor_spec_item`, `unanchor_spec_item` | Pass `designDbId`, the candidate's `bbox` and `figmaNodeId` (e.g. `html:0.3.1`), and the `poolVersion` returned by `list_design_candidates`. Anchors land `suggested`. Calling it on an anchored item moves the anchor; `unanchor_spec_item({ nodeId })` removes it. |
| `confirmAnchors` | `confirm_anchors` | Moves `suggested` anchors to confirmed, recorded as confirmed by an agent. Only through the review procedure in canonspec:spec-design §7, never on your own judgment. |
| `readQuestions` | `list_questions` | The project's questions to the client (Q&A, Q-n): `open` = waiting for the client, `answered` = answered and not acted on yet, `closed` = done. `readScreenSpec` also lists a screen's open questions at the end ("Open questions to the client"): those points are not decided; never write or build them as if they were. Below them, "Answered by the client, not yet applied" (question → answer): the spec may still say the old thing there; apply the answer (spec-authoring's "Questions for the client") before building on it. |
| `askQuestions` | `create_questions` | Up to 50 per call, all or nothing. One point per question, answerable on its own, in every project language (the client's first); attach `nodeId` (the item) or `screenDbId`; `priority: "high"` when it blocks the work. Only after the person agreed to ask (canonspec:spec-authoring's "Questions for the client"). |
| `recordAnswer` | `answer_question`, `set_question_status` | `answer_question` records an answer the person pasted (and your translation into the other project languages, merged per language). `set_question_status` closes a question once the spec says what the answer decided: `resolution` (required to close) = what changed (item and AC), or "no spec change: confirms …"; `changeRequestId` when it went through one; or reopens it. |
| `exportDeliverables` | `export_excel` through the CLI | The Excel files the client and QA receive: `spec` (画面設計書: screen list, numbered design images, item tables, business rules, change history), `test` (テスト仕様書 from the AC, with result columns) and `qa` (the Q&A sheet with yellow answer cells). Never call `export_excel` with `includeFile`: run the command in "Excel deliverables" below. |
| `importTestResults` | `import_test_results` through the CLI | The test specification QA filled in: `canonspec test-import <file>` stores each criterion's latest result (OK / NG / on hold / N/A, date, tester, bug id, note); a row tested on an earlier day than the result already stored is kept out and listed as older. After it, `readScreenSpec` lists the NG criteria under the AC line and `list_acceptance_criteria` gives each one's `lastResult`: an NG criterion is a bug reported against the spec. Never call the tool with a file you encoded yourself. |
| `importAnswers` | `import_question_answers` through the CLI | The Q&A sheet the client sent back: `canonspec qa-import <file>` records every answer in it. Never call the tool with a file you encoded yourself. |

## Write rules

- Only `writeSpecItem` on a `draft` screen. On `review`/`approved`, use `noteDrift` instead.
- Never call `submit_screen_for_review` or `submit_flow_for_review`; submitting for review is the person's decision.
- The one exception: `approveScreen` on a local install, exactly as its row above says (the re-approval question of canonspec:spec-authoring's "Changing an approved screen"). Never call `approveScreen` in any other case.
- An item linked to a shared spec (it has `sharedSpecId`) is never edited — editing would spread to every screen using that rule. Use `noteDrift` on it.
- New items are created unanchored. Put each into an existing section that fits; create a section only when none fits. A rule with no place on the design is business logic (`specScope: "screen"`). No screen yet → `create_screen`.
- Fill every language the project is configured for, as the write tools require (check the tool schema / project). Never rewrite or re-translate text that already exists, except the same-meaning wording fix in canonspec:spec-design §7.
- Key with only the `viewer` role (writes fail with `forbidden:`) → `writeSpecItem` is unavailable; use `noteDrift`. This is normal, not an error to report.

## Resolve the screens

- Screen named → find it with `listScreens`.
- Not named → infer it from the code being changed, the route, the component, or UI text, and match against `listScreens`. Ask the developer only if inference fails.
- Search every project listed in `.canonspec.json`, not just the first.
- No match by code → also search by text with `listScreens` (its text search) before concluding anything. Still nothing → ask the developer whether this is a new screen, one you missed, or a screen already built but not yet in Canonspec. Treat it as a new screen only after they confirm it is new or built but not yet in Canonspec; a built one is drafted from its code, not interviewed from nothing (spec-grounding step 4's bullet for a repository that already has code, when canonspec-dev is installed; otherwise `canonspec:spec-adopt`).

## Subagents

Looking at an image (a design preview with images, a design image, a screenshot of the running app or of any page): dispatch a fresh subagent that looks and reports in words what it saw against what you asked it to check. Do not read images in the main conversation. No subagent available → look yourself, once, at the smallest set you need. spec-design, qa-run and spec-audit (when canonspec-dev is installed) say which checks this covers.

A subagent you dispatch does not receive this kit's session context. Its brief names the skills it loads first (canonspec:spec-driver before any Canonspec tool, and the skill whose steps it follows), what it must not do when that is your job (ask the developer, push a design, write spec items, confirm anchors), and the exact return format. Subagents that use the server's HTML renders run one after another, with the render budget and rate-limit handling spec-design gives.

## Designs

Designs have source `figma`, `html` or `image`; do not assume Figma. Read every design's image the same way: in a subagent, per "Subagents". The `verify_anchors` prompt checks drift against Figma only — skip it for `html` and `image` designs.

## Opening a Canonspec page for the developer

When a hand-off asks the developer to look at something on Canonspec (a design you pushed, items you wrote, anchors left for a person to confirm), open that page for them instead of telling them to find it. Why: the developer approved the design in a browser tab they did not have to find; after a later change, a link at the end of a long hand-off gets lost, and they end up searching the app for the screen. So run the command: a link in the message alone is not opening it.

- **Which link.** Only a link a result gave you. `createDesign` / `replaceDesign` return a `url` per design (the compare page, old version against new, for a replaced design; the screen's board on the design for a created one) and `screenUrl` (the screen's board, where a person confirms anchors). `readScreenSpec` returns `screenUrl` too; in its markdown it is the `Screen link:` line under the screen header. Never build a link yourself. Several designs in one push → open `screenUrl` and list the other links in your message.
- **When.** At the hand-off, after the write. Never before the developer approved a push (the preview is the repository file), never for read-only questions or work that touches no screen, and at most one page per hand-off.
- **How.** Local mode (`"mode": "local"`) → `canonspec ui --open --to "<link>"` (full path `~/.canonspec/runtime/node_modules/.bin/canonspec` when `canonspec` is not on PATH; on Windows, the Node form from canonspec-setup's `windows.md`, step 4, with `ui --open --to "<link>"` as its arguments); it opens the page signed in, which a plain opener cannot do in local mode. Team server → `open "<link>"` on macOS, `xdg-open "<link>"` on Linux, `explorer.exe "<link>"` on Windows.
- Always write the link in your message too, and say what to look at there. The command failed, or the result has no link (an older server) → give the link, or the screen's name and code, in the message only.

## Repository copy (canonspec sync)

`canonspec sync` writes a read-only copy of the linked projects' spec to `.canonspec/spec/`, committed with the code, so a pull request shows the spec next to the code and the spec can be read without the server. The agent runs it only when `.canonspec.json` has `"sync": true`.

- **When.** At the hand-off after this task's spec writes (items, AC, flows, a pushed design, a reopen or approval), the same moment as "Opening a Canonspec page for the developer", once per hand-off; and when the finishing-a-development-branch section says so. Never for read-only work or work that wrote nothing to the spec.
- **How.** Local mode (`"mode": "local"`) → `canonspec sync` (full path `~/.canonspec/runtime/node_modules/.bin/canonspec` when `canonspec` is not on PATH; on Windows, the Node form from canonspec-setup's `windows.md`, step 4, with `sync` as its argument). Team server → `npx -y canonspec-sync@<cliVersion>`, with `cliVersion` from the `canonspec` plugin's `kit.config.json` (two levels above this skill's directory). Run it from the repository root. Then stage the changed files under `.canonspec/spec/` with the work they belong to, so they are committed together. Never edit those files by hand: a change there never reaches Canonspec, and the next sync overwrites it.
- **Failure.** Exit 0 = written or already in sync. Exit 2 = it could not sync, and its output says why (server not reachable, key not set or refused). A local `canonspec` older than sync prints its usage instead (canonspec-setup step 1 upgrades it). Any failure → tell the developer in one line that sync failed and why, and carry on with the hand-off. Run it once; never retry it in a loop.
- **No `"sync"` field** (a repository set up before sync existed) → counts as `false`. At most once per session, in a hand-off after a spec write, mention in one line that `canonspec sync` can keep a read-only copy of the spec in the repository and that canonspec-setup turns it on. `"sync": false` → say nothing about it.

## Excel deliverables

Offshore teams hand the client and QA Excel files, not links. When the person asks for the screen spec (画面設計書, "spec file for the client"), the test spec (テスト仕様書, test cases for QA) or the Q&A sheet (質問管理表), produce the file instead of describing how to download it.

- **How.** Local mode → `canonspec excel --kind <spec|test|qa|all> --out <folder>` (add `--open-only` for a Q&A sheet to send the client: only the questions waiting for them; without it the sheet is the full log; `--lang ja` keeps only those question columns, for a client who should not get the team's language) (full path and Windows form as in "Repository copy"). Team server → `npx -y canonspec-sync@<cliVersion> excel --kind … --out <folder>`. Run it from the repository root. It prints one `Wrote <path> (…)` line per file.
- **Where.** The folder the person names; none named → ask once, suggesting `deliverables/`, and say whether it is ignored by git (client documents usually stay out of the code repository: offer to add it to `.git/info/exclude`).
- **QA's results.** A filled-in test specification came back → `canonspec test-import <file>` (team: `npx -y canonspec-sync@<cliVersion> test-import <file>`); report the totals and the NG criteria with their bug ids. Fixing an NG criterion → read its `lastResult` note and the items it targets; the spec says what is right, the code is what changes.
- **The client's answers.** A Q&A sheet came back → `canonspec qa-import <file>` (team: `npx -y canonspec-sync@<cliVersion> qa-import <file>`), then canonspec:spec-authoring's "Questions for the client" for what to do with the answers. A `Reopened` line names closed questions whose answer the client changed: check what was done for the old answer.
- **Cases to run again.** In a new test specification, a case whose criterion or spec changed after its last run is marked 要再テスト (retest): its result cells are empty and the old result is in the note. Say how many when you hand the file over.
- **Before sending.** The spec file lists every item of the spec, drafts included, and never shows shared-spec codes; the design images number only the anchored items. Say in one line when the screens are still `draft`, so the person knows they send a working version.
- **Failure.** Exit 2 → one line saying why, then carry on. An older CLI prints its usage instead: canonspec-setup step 1 upgrades it.

## Snapshots

Do not save the spec to `suggestedSnapshotPath` unless the user asks for it.
