# mcp-batch: one-call spec writes per screen, previews without images in the main conversation

Date: 2026-11-19. Branch `phucrr/feat.mcp-batch-write` (kit commit 3af697fc, arm hash 6ffa39a89d7aaa6f). Design: `docs/superpowers/specs/2026-11-19-mcp-batch-write-design.md`.

What changed: MCP `write_screen_spec` (a screen's sections, new items with section and spec, and edits, all or nothing, in one call), `create_spec_item` with `sectionId`/`spec`, `preview_design_html` with `maxImages`; the kit's `spec-driver` / `spec-design` text uses them (previews with images run in a subagent).

What was run: **one run**, S2 (MVP), sonnet, kit arm, label `mcp-batch`. That is the user's choice: one scenario to show the agent still writes and checks spec and design, only cheaper. One run against two is not a statistical result.

## Cost and context (main agent, `token-breakdown.mjs`)

| S2 sonnet kit | main run 1 | main run 2 | **mcp-batch** |
|---|---|---|---|
| Cost (API-equivalent) | $22.92 | $25.70 | **$11.34** |
| Wall time | ~79 min | ~79 min | **49 min** (45 min agent turns) |
| Main-agent API calls | 261 | 337 | **144** |
| Spec item/AC/comment write calls | 105 | 126 | **19** |
| Context re-read in total | 86.5M | 118.2M | **36.9M** |
| Peak context | 653k | 706k | **471k** |
| User turns | 21 | 24 | 20 |
| Simulated person (not counted above) | $1.52 | $2.13 | $1.21 |

Where the main agent's re-read now goes: Bash 55% (building and running the app), spec writes 10%, replies 9%, subagents 6%, design push/preview 5%.

## Did the agent still check spec and design?

| Main agent vs subagent | main run 1 | mcp-batch |
|---|---|---|
| `create_spec_item` + `update_spec_item` (main) | 37 + 45 | 0 |
| `write_screen_spec` (main) | – | 13 |
| `preview_design_html` with images | 5 in main | 7 in subagents |
| `preview_design_html` `maxImages: 0` (main) | – | 1 |
| `get_design_image_annotated` (anchor review) | 15 in subagents | 20 in subagents |
| `get_screen_spec` | 2 main, 16 sub | 6 main, 15 sub |
| `confirm_anchors` (main) | 5 | 9 |

Yes. The anchor review and the visual checks still happen, in subagents, so their images never enter the main conversation.

Note: the skill asks for `maxImages: 0` in the main conversation and one image check by a subagent on the final round. In this run the agent sent every image preview to subagents (7) and previewed once itself, so it rendered 8 times in all against 5 in `main` run 1. It stayed under the render rate limit (no refusals) and the images still stayed out of the main context. It is still worth watching on bigger projects.

## Quality (examine + judges)

| | main run 1 | main run 2 | mcp-batch |
|---|---|---|---|
| Features (hidden checklist) | 8/8 | 8/8 | 8/8 |
| Spec goals clear / vague / missing | 5/0/0 | 5/0/0 | 5/0/0 |
| Design (judge, 0–1) | 1.0 | 1.0 | 0.9 |

Design 0.9: the judge saw no screenshot of the trip-creation form (trip name + members) and took off one point for "trip". The feature checklist, which includes creating a trip, passed 8/8. So the missing screenshot is probably on the examiner's side. One run cannot settle it.

## Generated files

`RESULTS-workflow-mcp-batch.md`, `workflow-runs-mcp-batch.jsonl`, `workflow-scores-mcp-batch.jsonl` (harness report). Raw run: `~/php/kit-trials/workflow/mcp-batch/S2-mvp_sonnet_kit_1/`. The harness's server home for this run is parked at `~/php/kit-trials/workflow/canonspec-home-mcp-batch`.
