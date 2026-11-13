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

Otherwise warn once per session — "screen-spec not reachable — working without spec; plans will note 'not checked against spec'" — and continue. Never block work on the spec server. Never write a key value into any file.

## Feature detection (once per session)

Read the server's tool list once. A missing tool disables only the operation that needs it (no `create_design_from_html` → no `createDesign`, so no design creation); everything else runs. Do not check the server version.

## Operations

| Operation | MCP tools | Notes |
|---|---|---|
| `listScreens` | `list_screens`, `search_spec` | Call `list_screens` for every id in `projects`. Use `search_spec` to find a screen or rule by text. |
| `readScreenSpec` | `get_screen_spec`, `get_design_image_annotated`, `list_acceptance_criteria` | Read live every time. Keep `contentFingerprint` for writes. |
| `screenState` | `get_screen_spec` (`screen.status`) | `draft` = writable. `review` or `approved` = comment-only. |
| `writeSpecItem` | `create_section`, `create_spec_item`, `update_spec_item`, `create_screen` | Rules below. Chain `expectedFingerprint` → `newFingerprint`. |
| `noteDrift` | `add_node_comment` | Body starts with `[spec-drift]`. Comments attach to an item, not a screen: pick the item the drift is about. |
| `listDriftNotes` | `list_node_comments` | Keep comments that are unresolved (`resolvedAt` null) and whose body starts with `[spec-drift]`. |
| `createDesign` | `create_design_from_html` | Only after the developer approves the HTML, only on a `draft` screen. |
| `listDesignCandidates` | `list_design_candidates` | Gives each element's `bbox` and `figmaNodeId`. |
| `anchorItem` | `anchor_spec_item` | Pass the candidate's `bbox` and `figmaNodeId` (e.g. `html:0.3.1`). Agent anchors stay suggested until a person confirms. |

## Write rules

- Only `writeSpecItem` on a `draft` screen. On `review`/`approved`, use `noteDrift` instead.
- Never call `submit_screen_for_review`; submitting for review is the person's decision.
- An item linked to a shared spec (it has `sharedSpecId`) is never edited — editing would spread to every screen using that rule. Use `noteDrift` on it.
- New items do not go into existing sections: create a section if needed. A rule with no place on the design is business logic (`specScope: "screen"`). No screen yet → `create_screen`.
- Write in the project's own language. Do not translate existing spec text.
- Key with only the `viewer` role (writes fail with `forbidden:`) → `writeSpecItem` is unavailable; use `noteDrift`. This is normal, not an error to report.

## Designs

Designs have source `figma`, `html` or `image`; do not assume Figma. Read every design's image the same way. `verify_anchors` checks drift against Figma only — skip it for `html` and `image` designs.

## Snapshots

Do not save the spec to `suggestedSnapshotPath` unless the user asks for it.
