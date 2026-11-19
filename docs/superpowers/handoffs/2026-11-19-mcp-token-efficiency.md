# Handoff: make the Canonspec MCP tools cheaper for agents

Date: 2026-11-19. From: the workflow benchmark (branch `phucrr/feat.workflow-benchmark`, worktree `~/orca/workspaces/Screen-spec/feat.workflow-benchmark`). For: a separate worktree that changes the MCP server (`apps/web/src/lib/mcp/`).

## Why

The workflow benchmark ran 48 sessions: bare Claude Code, Claude Code + superpowers, and Claude Code + superpowers + canonspec-kit (`kit`). It covered three tasks: add a screen (S1), build a small MVP (S2), and change an approved screen (S3). Each task was run on opus and on sonnet. Design: `docs/superpowers/specs/2026-11-19-workflow-benchmark-design.md`. Report: `apps/canonspec-kit/canonspec/evals/workflow/RESULTS-workflow.md` (on that branch, not committed yet).

**Measured quality was the same for every arm**: the features worked, the specs were clear, and the spec and design kept up with the change. **The kit cost much more**:

| Median per run | bare | superpowers | kit |
|---|---|---|---|
| S1 add screen, opus | $1.77 · 4.9 min | $1.86 · 5.0 min | $9.58 · 19.4 min |
| S2 MVP, opus | $2.23 · 8.9 min | $8.10 · 29 min | $36.81 · 69 min |
| S2 MVP, sonnet | $0.96 · 6 min | $5.15 · 23 min | $24.31 · 79 min |

Until the kit's cost comes down, it is hard to justify on these measures. Most of that cost comes from how the agent has to use the MCP tools.

## Where the tokens go

Cost is roughly **(number of main-agent API calls) × (context re-read by each call)**. Each call re-reads the whole conversation, mostly from cache.

| S2 MVP, opus, run 1 | bare | superpowers | kit |
|---|---|---|---|
| Main-agent API calls | 35 | 81 | **309** |
| Peak context | 107k | 156k | **540k** tokens |
| Context re-read in total | 2.4M | 7.6M | **89.5M** tokens |

Main-agent API calls in that kit run, by the tool each call used:

| Activity | Calls | Share of context re-read |
|---|---|---|
| spec item / AC / comment writes | 115 | 25% |
| replies to the user | 55 | 22% |
| subagents and the task list | 39 | 18% |
| Bash | 29 | 13% |
| writing files | 25 | 10% |
| everything else | 46 | 12% |

Every kit run, main agent only:

| Run | Main calls | Peak context | Re-read | Spec writes | Previews | Cost | User turns |
|---|---|---|---|---|---|---|---|
| S1 opus kit 1 | 143 | 341k | 27.1M | 43 | 1 | $12.42 | 11 |
| S1 opus kit 2 | 122 | 296k | 20.6M | 35 | 2 | $9.52 | 6 |
| S1 opus kit 3 | 114 | 321k | 20.4M | 35 | 2 | $9.58 | 8 |
| S1 sonnet kit 1 | 75 | 198k | 8.6M | 30 | 0 | $2.37 | 5 |
| S1 sonnet kit 2 | 106 | 249k | 16.1M | 26 | 0 | $3.96 | 8 |
| S1 sonnet kit 3 | 71 | 205k | 8.7M | 31 | 1 | $2.42 | 6 |
| S2 opus kit 1 | 309 | 540k | 89.5M | 95 | 5 | $38.21 | 22 |
| S2 opus kit 2 | 309 | 586k | 89.2M | 127 | 5 | $35.42 | 19 |
| S2 sonnet kit 1 | 261 | 652k | 86.5M | 88 | 5 | $22.92 | 21 |
| S2 sonnet kit 2 | 337 | 705k | 118.2M | 108 | 4 | $25.70 | 24 |

"Spec writes" counts calls to `create_spec_item`, `update_spec_item`, `create_acceptance_criteria` and `update_acceptance_criterion`.

To reproduce these figures, run this on any run directory (no model call):

```sh
cd apps/canonspec-kit
node canonspec/evals/workflow/token-breakdown.mjs ~/php/kit-trials/workflow/main/S2-mvp_opus_kit_1
```

The run directories hold every turn's full stream-json under `turns/`, plus the server snapshot and the repository.

## Findings that concern the MCP tools

### F1. A spec item takes two calls: create, then update (biggest)

`create_spec_item` (`apps/web/src/lib/mcp/write-tools.ts`, `createSpecItemInputSchema` around line 247) takes only `itemName`, `itemType` and `specScope`. Its description says so: no `sectionId` ("assign one afterward via update_spec_item"), and no `spec`, which means no `logic` and no `required`. So the agent has to:

1. call `create_spec_item`;
2. call `update_spec_item` with `sectionId` and `spec.logic`, using the fingerprint returned by step 1.

In the S2 runs, that is 88–127 write calls per run for about 50 items. Every call is a full main-agent API round trip over a context of 300–700k tokens, and its arguments and result stay in the context afterwards. Acceptance criteria go the same way: one `create_acceptance_criteria` call per screen, then `update_acceptance_criterion` for fixes.

### F2. A preview puts several full-size images into the main context

`preview_design_html` (`apps/web/src/lib/mcp/design-tools.ts` around line 479) returns one image per section. Each image is downscaled to at most 1568 px on its long edge, and the total is capped by `PREVIEW_IMAGE_BUDGET`. In the S2 runs, each call added about 6–15k tokens to the context: one preview returned 4 images, of 75–128 KB base64 each. An S2 run makes 4–5 previews. That is about 50k tokens that every later call re-reads.

### F3. The fingerprint chain forces writes to be sequential

Every write needs `expectedFingerprint` and returns `newFingerprint`. So writes to one screen cannot be batched by the agent, and the next write cannot be sent before the previous one returns. This is correct for concurrency. Combined with F1, though, it means one round trip per small change.

### F4. Reads return more than the task needs (smaller)

In S2 opus, `get_screen_spec` was called about 8 times per run, about 45k characters per run. That is smaller than F1 and F2. It still adds up, because everything read stays in the main context.

## Proposed changes

These are proposals. The receiving worktree decides the exact API, following `RETRY_RULE` and the fingerprint rules already in `write-tools.ts`.

1. **Batch write per screen** (addresses F1 and F3). For example, a `write_screen_spec` tool, or let `create_spec_item` take an array. It would take one screen's fingerprint and a list of items, each with `itemName`, `itemType`, `specScope`, `sectionId` or a section to create by name, `spec` (logic, required, …) and optionally the AC that target it by item name. It would be all-or-nothing and return one `newFingerprint` plus the created ids keyed by item name. The goal is one call per screen instead of about 2 per item.
2. **At least, let `create_spec_item` take `sectionId` and `spec`**, which removes the create-then-update pair. It is small and backwards compatible.
3. **Batch AC writes:** create and update several acceptance criteria in one call, all-or-nothing.
4. **Lighter preview** (addresses F2):
   - a `mode` (`images` by default for compatibility, or `text`) where `text` returns the layout summary, overflow and missing-anchor warnings but no images;
   - a `maxImages` option, or a default of one image (the first or requested section);
   - mention in the description that visual checks are best done in a subagent, so the images never enter the main context.
5. **Compact reads** (addresses F4, optional): `get_screen_spec` with a `fields` or `compact` option, for example names, ids and status only, or one section.

Proposals 1 and 2 matter most: F1 alone is about a quarter of the re-read context in S2. The rest compounds, since a smaller main context also makes every later call cheaper.

## Not in scope here (kit-side, separate work)

These come from the same analysis but belong to the skills in `apps/canonspec-kit/skills/`, not the MCP server:

- Delegate spec authoring and the design push to a subagent, so the main agent's context stays around 150–200k instead of 540–700k. This is probably the largest single lever.
- Merge confirmation rounds: scope read-back, the design-first question and plan approval. In S2 the kit took 20–24 user turns, against 10–11 for superpowers.
- Once the MCP changes land, update `spec-authoring` and `spec-design` to use the batch tools and the light preview.

## How to verify (after the change)

Keep the user's rule: verify by experiment before adopting.

1. Unit and MCP tests in `apps/web` for the new tools: all-or-nothing behaviour, a fingerprint mismatch refusing the whole batch, language rules, and ids keyed by name.
2. Re-run only the **kit arm** on S1 and S2, with the same harness, scenarios, fixture and simulator, under a new label such as `mcp-batch`. Build a fresh CLI tarball from the branch with the change, and update the kit skills so they use the new tools. That is 3 S1 + 2 S2 runs per model, so 10 runs.

   ```sh
   cd apps/canonspec-kit
   node canonspec/evals/workflow/run.mjs plan --label mcp-batch --arms kit --scenarios S1,S2 --n S1=3,S2=2
   # ask the user before each batch
   node canonspec/evals/workflow/run-until-done.mjs --stage run -- --label mcp-batch --arms kit --scenarios S1,S2 --n S1=3,S2=2
   node canonspec/evals/workflow/run.mjs examine --label mcp-batch && node canonspec/evals/workflow/run.mjs judge --label mcp-batch && node canonspec/evals/workflow/run.mjs report --label mcp-batch
   ```

   The harness reuses `~/.canonspec` only when its marker says the harness installed it. The user's own `~/.canonspec` holds real data, so back it up and move it aside first, as `~/php/kit-trials/workflow/BUILD.md` describes.
3. Compare with the `main` label's kit rows: main-agent calls, peak context, re-read and cost (use `token-breakdown.mjs`), and check that the quality columns do not drop.
4. Success: S2 kit cost at least about halved, with quality unchanged. Report the actual numbers, whatever they are.

## Pointers

- MCP tools: `apps/web/src/lib/mcp/write-tools.ts` (create/update spec item, AC, anchors), `design-tools.ts` (preview, push, get design), `server-instructions.ts` (the server's instructions to agents).
- Kit skills that call them: `apps/canonspec-kit/skills/spec-authoring`, `spec-design`, `spec-driver`.
- Benchmark harness and its README: `apps/canonspec-kit/canonspec/evals/workflow/` (on `phucrr/feat.workflow-benchmark`).
- Raw runs: `~/php/kit-trials/workflow/main/<scenario>_<model>_<arm>_<rep>/`.
