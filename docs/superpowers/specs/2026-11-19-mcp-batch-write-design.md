# Design: one-call spec writes per screen, and a preview without images

Date: 2026-11-19. Branch `phucrr/feat.mcp-batch-write` (from local master 87106d3).
Source: the handoff `docs/superpowers/handoffs/2026-11-19-mcp-token-efficiency.md` on branch `phucrr/feat.workflow-benchmark`.

## Why

The workflow benchmark (bare Claude Code vs. + superpowers vs. + superpowers + canonspec-kit) found the same measured quality in every arm, but the kit cost 4–16× more (S2 "build a small MVP": $24–38 per run against $1–8). Cost is roughly *main-agent API calls × context each call re-reads*. In S2 opus kit run 1 the main agent made 309 calls; **105 of them were spec writes** (`create_spec_item` 44, `update_spec_item` 45, `create_section` 16) for 5 screens. Each is a round trip over 300–700k tokens of context, and its arguments and result stay in that context.

The reason: `create_spec_item` takes no section and no spec text, so every item costs create + update, plus a `create_section` per section, each chained by fingerprint.

`get_design_image_annotated` and most `get_screen_spec` calls already run inside subagents in those runs, so they do not grow the main context. `preview_design_html` (4–5 per S2 run, ~6–15k tokens of images each) runs in the main agent.

## Plan of record: two measured steps

The user chose to measure the changes in two steps, so each one's effect is known:

- **Step A (this design):** MCP changes + the kit skills updated to use them → re-run the kit arm → compare with the `main` label.
- **Step B (a later design):** the kit delegates spec authoring and the design push to a subagent → re-run → compare with step A.

## Goals

- One call writes a whole screen's new sections and items, with spec text and section assignment, and may also edit existing items: about 105 → about 5–10 main-agent calls per S2 run.
- `create_spec_item` accepts `sectionId` and `spec`, so even a one-item write is one call.
- A preview that returns no images (or only some), so the main agent can check render errors and anchoring without paying for pictures.
- The kit skills (via `spec-driver`'s operation table) and the MCP prompt use the new tools.
- Re-run one benchmark scenario (see Verification) and show the agent still writes and checks spec and design properly, at lower cost.

## Non-goals

- Subagent delegation, merging confirmation rounds (step B, kit side).
- Compact `get_screen_spec` reads (the main agent called it only ~8 times per run).
- Batch AC writes: `create_acceptance_criteria` already takes up to 50 per call; `update_acceptance_criterion` was called ~once per run.
- Deleting items, anchoring, or linking shared specs inside the batch. Deletion stays a separate, deliberate call; anchoring happens after the design push; `link_shared_spec` (≈5 per S2 run) stays as is.
- Changing the default behaviour of any existing tool.

## Anti-goals (would make this a failure even if it works)

- Any weakening of the write rules: the fingerprint check, the approved-screen lock, the language rules, the shared-spec "never edit" rule, `include=true`, revision history, change events.
- A partial write: a batch that fails must leave the screen exactly as it was.
- Quality columns in the benchmark dropping.

## Approaches considered

1. **New `write_screen_spec` tool: one screen, one fingerprint, sections + new items + item edits, all-or-nothing.** Chosen. ~105 → ~5–10 calls. Costs a refactor: the in-transaction bodies of `createSectionCore`, `createSpecItemCore` and `saveSpecDetailCore` are pulled out so one transaction can run many of them behind one fingerprint check.
2. Only let `create_spec_item` take `sectionId` + `spec`. Small and compatible, but still one call per item plus `create_section`: ~105 → ~60. Included anyway, since it reuses approach 1's refactor.
3. `create_spec_item` takes an array. Batches creation only; section creation and every later edit (S3, fixes) stay one call each.

## The design

### 1. Core refactor (`apps/web/src/lib/spec-write/`)

Today each core opens `prisma.$transaction`, takes the screen lock (`assertScreenEditable`), and runs its body inside `runFingerprintGatedMutation` (check fingerprint → mutate → recompute fingerprint before commit).

Split each of the three cores into:

- a validation part (outside the transaction, as today), and
- an in-transaction body taking `tx` (create the section / create the node + baseline revision + event / patch node + upsert spec + revision + event).

The existing cores keep their signatures and behaviour and call their own body. A new `writeScreenSpecCore(actor, screenId, batch, { expectedFingerprint })` opens **one** transaction, takes the lock once, runs `runFingerprintGatedMutation` once, and inside it runs the bodies in order: sections, then creates, then updates. Any thrown error rolls back everything. Existing unit/MCP tests for the three cores must still pass unchanged.

### 2. `write_screen_spec` tool (`apps/web/src/lib/mcp/write-tools.ts`)

Input:

```ts
{
  screenDbId: string,
  expectedFingerprint: string,
  sections?: [{ code, name: Loc }],                       // created, appended in order
  create?: [{
    itemName: Loc, itemType, specScope?: 'node' | 'screen',
    section?: { id } | { code },                           // code may name a section created in this call
    spec?: { required, logic: Loc, min?, max?, default?, formatPlaceholder? },  // required + logic together, as today's baseline rule
  }],
  update?: [{
    nodeId,
    itemName?: Loc, itemType?, status?,
    section?: { id } | { code } | null,                    // null clears
    spec?: <today's specPatchSchema>,
  }],
}
```

At least one of the three lists must be non-empty. Limits: up to 20 sections and 100 items (create + update) per call.

Rules, all enforced before or inside the single transaction:

- Authorize once for the screen (`editor`); every `update[].nodeId` must belong to this screen.
- Language rules exactly as today: `create` entries (sections, item names, new spec logic) in `create` mode; `update` entries in `patch` mode, except a first spec write on a node with no Spec row, which is `create` mode (same as `update_spec_item`).
- A section `code` must not already exist on the screen and must be unique within the call. `section: { code }` must match an existing section of this screen or one in `sections`.
- Same node twice in `update` → refused.
- An update that touches `spec.logic` on an item linked to a shared spec → refused (the kit's rule is never to edit those; there is no `unlinkSharedSpec` option here).
- `include=true` guard and the approved-screen lock as today.
- Any failure → nothing written, and the error names the entry (`create[3]: …`, `sections[1]: …`) so the agent can fix and resend.

Output:

```ts
{
  newFingerprint,
  sections: [{ code, sectionId }],                          // input order
  created: [{ nodeId, ruleCode? }],                        // input order; ruleCode for specScope "screen"
  updated: [{ nodeId }],
  brokenRefs?: [...],                                      // as update_spec_item, across all logic written
  warnings?: [...],                                        // plain BR-n codes, as update_spec_item; entry index included
}
```

History and events: each created item gets its baseline revision and, when it has a spec, the revision that write produces (same rows the create-then-update pair writes today); each update gets its revision. Change events: one per affected node/section as today is acceptable; collapsing them is the builder's call as long as the app's live view updates.

Description: states the all-or-nothing rule, the input-order outputs, `RETRY_RULE`, and says to prefer this tool over `create_section` + `create_spec_item` + `update_spec_item` when writing more than one item.

### 3. `create_spec_item` gains `sectionId` and `spec`

Optional, backwards compatible. Implemented as a one-entry `writeScreenSpecCore` call (or the shared bodies). The description drops "assign one afterward via update_spec_item".

### 4. `preview_design_html` gains `maxImages`

`maxImages?: number` (0–20). Omitted = today's behaviour. `0` = the JSON part only (render errors, candidate counts, anchoring, warnings, `imagesOmitted` listing every section). `n` = images for the first `n` sections that fit the budget. The description adds: to look at the rendered design, prefer doing it in a subagent so the images do not stay in the main conversation; in the main conversation use `maxImages: 0` to check errors and anchoring.

### 5. Agent-facing text

- `server-instructions.ts`: one line pointing to `write_screen_spec` for writing a screen's spec.
- `prompts.ts` step 5 of the write-spec prompt: use `write_screen_spec`.
- Kit `skills/spec-driver/SKILL.md`: `writeSpecItem` row lists `write_screen_spec` first ("one call per screen: new sections, new items with section and spec, edits"); `previewDesign` row mentions `maxImages: 0` in the main conversation and images in a subagent.
- Kit `skills/spec-design` (`SKILL.md` §preview and `references/html-design-rules.md`): same preview guidance.
- Kit evals' fake MCP (`apps/canonspec-kit/canonspec/evals/fake-mcp.mjs`): add `write_screen_spec` and `maxImages` if the kit evals exercise these paths.

### 6. Verification

1. Tests in `apps/web` (unit for `writeScreenSpecCore`, MCP for the tools): all-or-nothing (a bad entry in the middle leaves the screen unchanged and the fingerprint the same), stale fingerprint refuses the whole batch, section by code created in the same call, duplicate section code, node from another screen, same node twice, shared-spec-linked logic edit refused, language rules in create and patch modes, approved screen refused, revisions written, outputs in input order, `ruleCode` for screen rules; `create_spec_item` with section + spec; preview with `maxImages` 0 and 1. Existing suites: no new failures (known pre-existing ones are listed in the worktree setup notes).
2. The kit's fake MCP and eval checker understand `write_screen_spec` (a batch counts as its parts, so checks naming the single tools stay meaningful), proven by the kit's own unit tests. No model eval runs: the user chose one benchmark scenario as the only model run.
3. **One benchmark scenario re-run** (the user's decision: no A/B experiment, no full 10-run batch). The point is to show the agent still writes and checks the spec and design properly (anchors reviewed, design previewed, spec in sync), only cheaper.
   - Scenario: **S2 (MVP), sonnet, kit arm, 1 run**, label `mcp-batch`. S2 is where the spec writes pile up (~100 per run) and where the preview runs; sonnet is the cheapest S2 cell (~$23–26 today). *(My call; the user may pick another cell.)*
   - Code: once steps 1–5 are done, merge `phucrr/feat.workflow-benchmark` (harness and evals only, not on master yet) into this branch, so the harness builds the kit from the **new** skills and runs a CLI tarball from this branch. Add `write_screen_spec` to the spec-write tool list in `canonspec/evals/workflow/token-breakdown.mjs`. `~/.canonspec` backed up and moved aside first, as `~/php/kit-trials/workflow/BUILD.md` describes. **Ask the user before starting the run.**
   - Compare with the two `main` S2 sonnet kit runs, using `token-breakdown.mjs`: main-agent calls, spec-write calls, peak context, re-read, cost, plus the examine/judge quality columns (feature works, spec clear, spec and design in sync, anchors confirmed).
   - If a quality column comes out worse: read that run to see whether the new tools caused it, and tell the user. No extra runs without asking. Otherwise report the numbers as they are; step A has no pass/fail threshold.

## Left to the builder

- Exact zod shapes and error wording, within the rules above.
- Whether change events are collapsed per batch.
- How the refactored bodies are named and where they live.
- Whether `create_spec_item` routes through `writeScreenSpecCore` or the shared bodies directly.
