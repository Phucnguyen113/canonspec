---
name: spec-driver
description: Use when a screen-spec skill needs to read or write spec data, or before calling any Screen-spec MCP tool
---

# Spec Driver

## Overview

Screen-spec skills (spec-grounding, spec-drift-guard, spec-audit, spec-design, screen-spec-setup) talk about **operations**, never raw tools. This skill is the one place that maps each operation to the backend. v1 has one driver: the Screen-spec MCP server (entry `spec-tool`), configured by `.screen-spec.json` at the repository root:

```json
{ "version": 1, "server": "<url>", "keyEnv": "SPEC_TOOL_KEY", "projects": ["<id>", "..."] }
```

No `.screen-spec.json` → none of this applies; work exactly as plain superpowers.

## Connection check (once per session)

Connected = `.screen-spec.json` is readable **and** the env var named by `keyEnv` is set **and** the first MCP call succeeds.

Otherwise warn once per session — "screen-spec not reachable — working without spec; plans will note 'not checked against spec'" — then skip every spec operation for the rest of the session (no retries). Never block work on the spec server. Never write a key value into any file.

## Feature detection (once per session)

Read the server's tool list once. A missing tool disables only the operation that needs it (no `create_design_from_html` → no `createDesign`, so no design creation); everything else runs. Do not check the server version.

## Operations

| Operation | MCP tools | Notes |
|---|---|---|
| `listProjects` | `list_projects` | Projects the key's user can access, with each project's `id` and languages. |
| `listScreens` | `list_screens`, `search_spec` | Call `list_screens` for every id in `projects`. Use `search_spec` to find a screen or rule by text. |
| `readScreenSpec` | `get_screen_spec`, `get_design_image_annotated`, `list_acceptance_criteria` | Read live every time. Keep `contentFingerprint` for writes. |
| `readFlows` | `get_flow`, `list_flows` | The flows a screen belongs to: `flows[].flowId` on `get_screen_spec`, then `get_flow({ flowId })` for the steps around it. `list_flows({ projectId })` lists a project's flows. |
| `readSharedSpec` | `list_shared_specs`, `get_shared_spec` | `get_shared_spec({ sharedSpecId })` for an item's `sharedSpecId`; `list_shared_specs({ projectId })` lists a project's shared specs. Read-only here; shared specs are never edited (write rules). |
| `screenState` | `get_screen_spec` (`screen.status`) | `draft` = writable. `review` or `approved` = comment-only. |
| `writeSpecItem` | `create_section`, `create_spec_item`, `update_spec_item`, `create_screen` | Rules below. Chain `expectedFingerprint` → `newFingerprint`. |
| `noteDrift` | `add_node_comment` | Body starts with `[spec-drift]`. Comments attach to an item, not a screen: pick the item the drift is about. No such item (e.g. a new rule on a locked screen) → comment on the closest related item and state the new behavior in the comment. |
| `listDriftNotes` | `list_node_comments` | Keep comments that are unresolved (`resolvedAt` null) and whose body starts with `[spec-drift]`. |
| `createDesign` | `create_design_from_html` | Only after the developer approves the HTML, only on a `draft` screen. |
| `listDesignCandidates` | `list_design_candidates` | Gives each element's `bbox` and `figmaNodeId`. |
| `anchorItem` | `anchor_spec_item` | Pass `designDbId`, the candidate's `bbox` and `figmaNodeId` (e.g. `html:0.3.1`), and the `poolVersion` returned by `list_design_candidates`. Agent anchors stay suggested until a person confirms. |

## Write rules

- Only `writeSpecItem` on a `draft` screen. On `review`/`approved`, use `noteDrift` instead.
- Never call `submit_screen_for_review`; submitting for review is the person's decision.
- An item linked to a shared spec (it has `sharedSpecId`) is never edited — editing would spread to every screen using that rule. Use `noteDrift` on it.
- New items are created unanchored. Put each into an existing section that fits; create a section only when none fits. A rule with no place on the design is business logic (`specScope: "screen"`). No screen yet → `create_screen`.
- Fill every language the project is configured for, as the write tools require (check the tool schema / project). Never rewrite or re-translate text that already exists.
- Key with only the `viewer` role (writes fail with `forbidden:`) → `writeSpecItem` is unavailable; use `noteDrift`. This is normal, not an error to report.

## Designs

Designs have source `figma`, `html` or `image`; do not assume Figma. Read every design's image the same way. The `verify_anchors` prompt checks drift against Figma only — skip it for `html` and `image` designs.

## Snapshots

Do not save the spec to `suggestedSnapshotPath` unless the user asks for it.
